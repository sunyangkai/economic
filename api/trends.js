/**
 * 指数（大盘）分时走势 / 成交量接口（腾讯行情）
 *
 * 端点：GET https://web.ifzq.gtimg.cn/appstock/app/day/query?code=sh000001
 *   响应头带 `access-control-allow-origin: *`（2026-12-01 实测），浏览器可直连，无需代理。
 *
 * 返回结构：
 *   data.<code>.data = [ { date: '20261201', data: ['0930 3644.20 5617829 9939871819.10', ...] }, ... ]
 *   · 最近 **5 个交易日**，按「新 → 旧」排列
 *   · 每行 = "HHMM 价格 累计成交量(手) 累计成交额(元)"
 *   data.<code>.qt.<code> = 实时快照数组，字段索引与 api/kline.js 的 parseQuoteLine 一致：
 *   [1] 名称、[3] 最新价、[4] 昨收、[5] 今开、[31] 涨跌、[32] 涨跌幅(%)、[33] 高、[34] 低
 *
 * ⚠ 三条关键口径（2026-12-01 实测，切换数据源时必须知道）：
 *  1. **每行是当日累计值，不是每分钟量**。因此在 parseDay() 里做相邻差分，
 *     还原成「该分钟量 / 额」，让下游 points[].volume / amount 的语义保持
 *     「这一分钟的量」，与 tools/volumeCompare.js 的假设一致。
 *  2. 完整交易日 **242 行**：09:30—11:30 共 121 行 + 13:00—15:00 共 121 行。
 *     注意 13:00 这一行**是存在的**（旧的东财口径没有 13:00、只有 13:01，共 241 行）。
 *  3. 当日未收盘时，当日只返回已走出的分钟（例如 11:03 时是 94 行），其余 4 日为完整 242 行。
 *
 * 为什么换源：东财 push2his 在 2026-12-01 出现大量「连接层直接断开」（成功请求 250—800ms、
 * 失败 60—120ms 返回 Empty reply），实测成功率低至 1/9~4/18；腾讯同条件 54/54 全成功。
 * 数据正确性已用同一指数同一日核对：沪深300 2026-11-30 全天成交量 273,424,267 手，两源完全一致。
 */

const DAY_URL = 'https://web.ifzq.gtimg.cn/appstock/app/day/query';

/**
 * 可选指数：code 为腾讯行情代码（沪市 sh、深市 sz、北交所 bj 前缀）。
 * aggregate 表示需要多指数逐分钟求和（沪深两市合计）。
 */
export const INDEX_OPTIONS = [
  { key: 'sh', label: '上证指数', code: 'sh000001', aggregate: false },
  { key: 'sz', label: '深证成指', code: 'sz399001', aggregate: false },
  { key: 'szzz', label: '深证综指', code: 'sz399106', aggregate: false },
  { key: 'sz50', label: '上证50', code: 'sh000016', aggregate: false },
  { key: 'cyb', label: '创业板指', code: 'sz399006', aggregate: false },
  { key: 'hs300', label: '沪深300', code: 'sh000300', aggregate: false },
  { key: 'zz1000', label: '中证1000', code: 'sh000852', aggregate: false },
  { key: 'kc50', label: '科创50', code: 'sh000688', aggregate: false },
  // 科创综指覆盖科创板全部上市公司，比科创50（仅 50 只）宽得多，用于观察板块整体量能
  { key: 'kczz', label: '科创综指', code: 'sh000680', aggregate: false },
  { key: 'bj50', label: '北证50', code: 'bj899050', aggregate: false },
  {
    key: 'all',
    label: '沪深两市',
    name: '沪深两市合计',
    code: null,
    aggregate: true,
    // 上证指数 = 沪市全部、深证综指 = 深市全部（成交额与深证成指一致），逐分钟求和即两市合计
    parts: [
      { code: 'sh000001', label: '沪市' },
      { code: 'sz399106', label: '深市' },
    ],
  },
];

export const getIndexOption = (key) => INDEX_OPTIONS.find((o) => o.key === key) || INDEX_OPTIONS[0];

/** 面板用的默认指数清单：9 个单指数 + 末尾「沪深两市」合计行 */
export const PANEL_INDEX_KEYS = [
  'sh', 'sz', 'szzz', 'hs300', 'sz50', 'cyb', 'kc50', 'kczz', 'zz1000', 'bj50', 'all',
];

/** '20261201' → '2026-12-01' */
const fmtDate = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

/**
 * 解析单个交易日 → { date, points: [{ time, price, volume, amount }] }
 *
 * 接口给的是**累计量 / 累计额**，这里用相邻差分还原成每分钟量。
 * 首行（09:30）的累计值就是它自己的量，故上一分钟基数为 0；
 * 用 Math.max(0, …) 兜底，防止个别不规范数据把差分算成负数。
 *
 * ⚠ 北证50（bj899050）的行只有 **3 个字段**（`"0930 881.85 105706"`，没有成交额），
 *   其余指数是 4 个字段。故这里按「至少 3 段」解析，缺额字段时 amount 记为 0，
 *   不能像最初那样用 `p.length < 4` 直接丢弃——否则北证50 整日数据会被全部跳过（2026-12-01 实测踩坑）。
 */
function parseDay(rawDay) {
  const rows = Array.isArray(rawDay?.data) ? rawDay.data : [];
  let prevVolume = 0;
  let prevAmount = 0;
  const points = [];

  for (const line of rows) {
    const p = String(line).split(' ');
    if (p.length < 3) continue;
    const cumVolume = Number(p[2]);
    if (!Number.isFinite(cumVolume)) continue;
    // 无成交额字段时视为 0，amount 全为 0，下游会自然显示为「—」
    const cumAmount = Number.isFinite(Number(p[3])) ? Number(p[3]) : 0;

    points.push({
      time: `${p[0].slice(0, 2)}:${p[0].slice(2, 4)}`,
      price: Number(p[1]) || 0,
      volume: Math.max(0, cumVolume - prevVolume),
      amount: Math.max(0, cumAmount - prevAmount),
    });
    prevVolume = cumVolume;
    prevAmount = cumAmount;
  }

  return { date: fmtDate(String(rawDay.date)), points };
}

/** 拉取单个腾讯代码的 day/query 原始节点 */
async function fetchDayNodeOnce(code) {
  const res = await fetch(`${DAY_URL}?code=${code}`);
  if (!res.ok) throw new Error(`分时接口请求失败：HTTP ${res.status}`);
  const json = await res.json();
  if (json.code !== 0) throw new Error(`分时接口返回错误：${json.msg || json.code}`);
  const node = json.data && json.data[code];
  if (!node || !Array.isArray(node.data)) {
    throw new Error(`分时接口无数据：${code}（该指数可能不支持分时）`);
  }
  return node;
}

/** 拉取单个腾讯代码（失败重试一次；腾讯实测很稳，一次重试只是兜底） */
async function fetchDayNode(code) {
  try {
    return await fetchDayNodeOnce(code);
  } catch (err) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return fetchDayNodeOnce(code);
  }
}

/** 原始节点 → 按日期升序的 days（截取最近 ndays 个交易日） */
function toDays(node, ndays) {
  const list = (node.data || [])
    .map(parseDay)
    .filter((d) => d.points.length > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return list.length > ndays ? list.slice(list.length - ndays) : list;
}

/**
 * 多个指数逐分钟求和（沪深两市合计）
 * 以时间字符串为键对齐；某分钟在任一分项缺失时按已有分项求和（缺失即 0）。
 */
function mergeDays(dayLists) {
  const byDate = new Map();
  dayLists.forEach((days) => {
    days.forEach(({ date, points }) => {
      if (!byDate.has(date)) byDate.set(date, new Map());
      const slot = byDate.get(date);
      points.forEach((p) => {
        const acc = slot.get(p.time) || { time: p.time, price: null, volume: 0, amount: 0 };
        acc.volume += p.volume;
        acc.amount += p.amount;
        slot.set(p.time, acc);
      });
    });
  });
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, slot]) => ({
      date,
      points: [...slot.values()].sort((a, b) => (a.time < b.time ? -1 : 1)),
    }));
}

/** 从快照数组取展示名（qt 字段索引与 api/kline.js 一致：[1] 名称） */
const quoteName = (node) => {
  const qt = node?.qt && Object.values(node.qt)[0];
  return Array.isArray(qt) ? qt[1] : null;
};

/**
 * 从快照里取昨收（qt[4]）与最新价（qt[3]），供分时图的基准线与涨跌着色使用。
 * @returns {{ prevClose: number|null, price: number|null }}
 */
const quoteBase = (node) => {
  const qt = node?.qt && Object.values(node.qt)[0];
  if (!Array.isArray(qt)) return { prevClose: null, price: null };
  const num = (v) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : null);
  return { prevClose: num(qt[4]), price: num(qt[3]) };
};

/**
 * 拉取**任意证券**（个股 / 指数）的当日分时 —— K 线页右侧的分时图用。
 *
 * 与 getIndexTrends 的差别：那个面向「大盘指数面板」，这个面向单只标的，
 * 只需当日逐分钟走势，并额外回传昨收（分时图的价格基准线要用）。
 *
 * @param {string} code 腾讯行情代码，如 'sh600887' / 'sh000001'
 * @returns {Promise<{code:string, name:string, date:string,
 *   points:Array<{time:string, price:number, volume:number, amount:number}>,
 *   prevClose:number|null, price:number|null}>}
 */
export async function getIntradayTrend(code) {
  const node = await fetchDayNode(code);
  const days = toDays(node, 5);
  const today = days[days.length - 1] || { date: null, points: [] };
  const base = quoteBase(node);
  const points = today.points;

  /**
   * 盘中统计（最高 / 最低 / 当前涨跌幅）一律**从分时点自身算**，不取快照的 qt[33] / qt[34]。
   * 原因：快照是「此刻」的全天极值，而分时序列可能略滞后或被截断，
   * 两者混用会出现「图上没到过这个高点、却标着它是最高」的矛盾。
   */
  let high = null;
  let low = null;
  let highTime = null;
  let lowTime = null;
  for (const p of points) {
    if (!Number.isFinite(p.price)) continue;
    if (high == null || p.price > high) { high = p.price; highTime = p.time; }
    if (low == null || p.price < low) { low = p.price; lowTime = p.time; }
  }
  const price = points.length ? points[points.length - 1].price : base.price;
  const changePct = base.prevClose && price != null
    ? ((price - base.prevClose) / base.prevClose) * 100
    : null;

  return {
    code,
    name: quoteName(node) || code,
    date: today.date,
    points,
    /**
     * 多日序列（升序），供「虚拟成交量」按昨日同刻占全天比例外推。
     * 与 points 同源，不额外发请求。
     */
    days,
    prevClose: base.prevClose,
    price,
    /** 当日最高价与其出现时点 */
    high,
    highTime,
    /** 当日最低价与其出现时点 */
    low,
    lowTime,
    /** 当前相对昨收的涨跌幅（%） */
    changePct,
  };
}

/**
 * 拉取某个大盘指数的多日分时（含成交量 / 成交额）
 * @param {string} key INDEX_OPTIONS 的 key
 * @param {object} [options]
 * @param {number} [options.ndays=3] 需要的交易日数（腾讯固定给 5 日，此处截取末尾 N 日）
 * @returns {Promise<{key:string, name:string, days:Array<{date:string, points:Array}>}>}
 *   days 按日期升序，每项 points 为该日逐分钟 { time, price, volume, amount }
 *   （volume / amount 已由累计值差分还原为「该分钟」口径）
 */
export async function getIndexTrends(key, options = {}) {
  const { ndays = 3 } = options;
  const option = getIndexOption(key);

  if (option.aggregate) {
    const nodes = await Promise.all(option.parts.map((p) => fetchDayNode(p.code)));
    return {
      key: option.key,
      name: option.name,
      days: mergeDays(nodes.map((n) => toDays(n, ndays))),
    };
  }

  const node = await fetchDayNode(option.code);
  return {
    key: option.key,
    name: quoteName(node) || option.label,
    days: toDays(node, ndays),
  };
}

/** 批量取数时的并发上限（腾讯实测 4 路并发下 9 个指数约 1 秒完成） */
const BATCH_CONCURRENCY = 4;

/** 简单的并发闸门：按 concurrency 逐个跑 task，保持结果顺序 */
async function mapWithLimit(items, concurrency, task) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 批量拉取多个指数的多日分时（面板表格用）
 *
 * 与逐个调用 getIndexTrends() 的区别：
 *  1. 全局并发上限 BATCH_CONCURRENCY，避免一次性打出全部请求；
 *  2. 单个指数失败只让它自己返回 { error }，不拖垮整张表；
 *  3. 「沪深两市」合计需要的两个分项若其中一个失败，按「已取到的分项求和」降级，
 *     并在返回里标出 partial，页面据此提示口径不完整。
 *
 * @param {string[]} keys INDEX_OPTIONS 的 key 列表
 * @param {object} [options]
 * @param {number} [options.ndays=3]
 * @returns {Promise<Array<{key:string,label:string,name:string,aggregate:boolean,
 *   days:Array|null, error:string|null, partial?:boolean}>>} 顺序同入参
 */
export async function getIndexTrendsBatch(keys, options = {}) {
  const { ndays = 3 } = options;
  const list = (Array.isArray(keys) ? keys : []).map(getIndexOption);

  // 先把每个 key 拆成「需要请求的 code」清单，去重后统一抓一次（沪/深两市合计复用沪市、深市）
  const codes = new Set();
  list.forEach((option) => {
    if (option.aggregate) option.parts.forEach((p) => codes.add(p.code));
    else codes.add(option.code);
  });

  const payloads = new Map();
  await mapWithLimit([...codes], BATCH_CONCURRENCY, async (code) => {
    try {
      payloads.set(code, { node: await fetchDayNode(code), error: null });
    } catch (err) {
      payloads.set(code, { node: null, error: err?.message || '请求失败' });
    }
  });

  return list.map((option) => {
    if (option.aggregate) {
      const parts = option.parts || [];
      const ok = parts.map((p) => payloads.get(p.code)).filter((p) => p && p.node);
      if (!ok.length) {
        const firstErr = parts.map((p) => payloads.get(p.code)?.error).find(Boolean);
        return {
          key: option.key,
          label: option.label,
          name: option.name || option.label,
          aggregate: true,
          days: null,
          error: firstErr || '合计指数无数据',
        };
      }
      return {
        key: option.key,
        label: option.label,
        name: option.name || option.label,
        aggregate: true,
        days: mergeDays(ok.map((p) => toDays(p.node, ndays))),
        error: null,
        partial: ok.length < parts.length,
      };
    }

    const payload = payloads.get(option.code);
    if (!payload || !payload.node) {
      return {
        key: option.key,
        label: option.label,
        name: option.label,
        aggregate: false,
        days: null,
        error: payload?.error || '请求失败',
      };
    }
    return {
      key: option.key,
      label: option.label,
      name: quoteName(payload.node) || option.label,
      aggregate: false,
      days: toDays(payload.node, ndays),
      error: null,
    };
  });
}

export default {
  getIndexTrends,
  getIndexTrendsBatch,
  getIntradayTrend,
  INDEX_OPTIONS,
  PANEL_INDEX_KEYS,
  getIndexOption,
};
