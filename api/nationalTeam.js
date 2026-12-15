/**
 * 「国家队」ETF 持仓跟踪 —— 数据层（取数）
 *
 * 页面：`#/etf`（src/pages/EtfHoldingPage.jsx）
 * 纯计算：`tools/nationalTeam.js`（本文件不写业务判定，只负责把外部数据取回来）
 *
 * ── 跟踪什么 ──────────────────────────────────────────────────────
 * 固定样本 = 2025Q4 中央汇金相关主体合计持有比例 >50% 的 14 只 ETF（`NATIONAL_TEAM_HOLDINGS`）。
 * 每只 ETF 取两样东西：
 *   1. **披露持仓**（2025-12-31，NIFD 表 12）：中央汇金投资 / 中央汇金资管各自持有份额与占比；
 *   2. **份额历史**（各报告期）：期末总份额、期间申购 / 赎回、期末净资产 —— 用来观察披露期之后
 *      的资金进出。2026-05 起 ETF 中报年报不再强制披露前十大持有人，份额变化成为主抓指标。
 *
 * ── 数据来源 ──────────────────────────────────────────────────────
 * - 持仓快照：国家金融与发展实验室（NIFD）季报表 12「中央汇金相关主体 ETF 持仓情况」，
 *   原数据由 iFinD 汇总基金定期报告；已固化在下方常量里（静态，不是实时接口）。
 * - 份额历史：天天基金（东方财富）基金档案「规模变动」接口
 *     GET https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=gmbd&mode=0&code=<code>
 *     响应：var gmbd_apidata={ content:"<table…>", data:[{FSRQ, QJSG, QJSH, QMZFE, QMJZC, …}] };
 *       FSRQ 报告期 / QJSG 期间申购(份) / QJSH 期间赎回(份) / QMZFE 期末总份额(份) / QMJZC 期末净资产(元)
 *
 * ⚠ 该接口**无 CORS 头**，浏览器不能直连；且**缺 Referer 会返回 404**。
 *   因此统一走 webpack devServer 的 `/em-fund` 代理（见 webpack.config.js：代理转发时补 Referer），
 *   dev 与 `npm run preview` 都生效。Node 侧调用请传 proxyPrefix 为东财源站并自行带 Referer。
 */

import { getQuote } from './quote.js';

/** 深市 ETF 代码段（159xxx）；其余按沪市处理（51/52/56/58 开头） */
const isShenzhen = (code) => /^159/.test(code);

/**
 * 跟踪样本：2025Q4 中央汇金相关主体合计持有比例 >50% 的 14 只 ETF。
 *
 * 字段（份额单位亿份，比例单位 %，均取 2025Q4 定期报告披露值）：
 * - `holdAsset` / `ratioAsset`：中央汇金**资产管理**有限责任公司持有的份额 / 占上市总份额比例
 * - `holdInvest` / `ratioInvest`：中央汇金**投资**有限责任公司持有的份额 / 占比
 * - `ratioTotal`：两只主体合计占比（NIFD 原表直接给出）
 * - `tier`：`core` 宽基核心（沪深300 / 上证50 / 中证500 / 中证1000 / 创业板）；
 *           `satellite` 非主力宽基或行业（上证180 / 180金融）
 */
export const NATIONAL_TEAM_HOLDINGS = [
  { code: '510180', name: '华安上证180ETF', index: '上证180', holdAsset: null, ratioAsset: null, holdInvest: 52.32, ratioInvest: 91.93, ratioTotal: 91.93, tier: 'satellite' },
  { code: '560010', name: '广发中证1000ETF', index: '中证1000', holdAsset: 67.5, ratioAsset: 58.77, holdInvest: 38.0, ratioInvest: 33.09, ratioTotal: 91.86, tier: 'core' },
  { code: '510330', name: '华夏沪深300ETF', index: '沪深300', holdAsset: 210.91, ratioAsset: 44.47, holdInvest: 209.37, ratioInvest: 44.15, ratioTotal: 88.62, tier: 'core' },
  { code: '159919', name: '嘉实沪深300ETF', index: '沪深300', holdAsset: 159.55, ratioAsset: 39.09, holdInvest: 195.44, ratioInvest: 47.88, ratioTotal: 86.97, tier: 'core' },
  { code: '512100', name: '南方中证1000ETF', index: '中证1000', holdAsset: 132.12, ratioAsset: 51.51, holdInvest: 89.57, ratioInvest: 34.92, ratioTotal: 86.43, tier: 'core' },
  { code: '159845', name: '华夏中证1000ETF', index: '中证1000', holdAsset: 89.28, ratioAsset: 56.04, holdInvest: 47.98, ratioInvest: 30.11, ratioTotal: 86.15, tier: 'core' },
  { code: '510050', name: '华夏上证50ETF', index: '上证50', holdAsset: 199.68, ratioAsset: 35.24, holdInvest: 287.92, ratioInvest: 50.81, ratioTotal: 86.05, tier: 'core' },
  { code: '159629', name: '富国中证1000ETF', index: '中证1000', holdAsset: 23.21, ratioAsset: 54.52, holdInvest: 13.13, ratioInvest: 30.84, ratioTotal: 85.36, tier: 'core' },
  // 510310 / 510500 / 512500 三行：表 12 的分主体披露有留空，分列相加会小于合计，
  // 故合计份额与占比以表 13「25Q4 汇金持有」为准；分列值仅作拆分展示，不再相加
  { code: '510310', name: '易方达沪深300ETF', index: '沪深300', holdAsset: 285.39, ratioAsset: 43.34, holdInvest: 276.09, ratioInvest: 41.82, ratioTotal: 85.16, tier: 'core' },
  { code: '510300', name: '华泰柏瑞沪深300ETF', index: '沪深300', holdAsset: 378.58, ratioAsset: 42.62, holdInvest: 356.55, ratioInvest: 40.14, ratioTotal: 82.76, tier: 'core' },
  { code: '510230', name: '国泰上证180金融ETF', index: '180金融', holdAsset: null, ratioAsset: null, holdInvest: 25.64, ratioInvest: 77.59, ratioTotal: 77.59, tier: 'satellite' },
  // 表 12 分列为 59.82 / 82.35（合计 142.17），表 13 合计口径为 144.07，此处按表 13 调整投资端
  { code: '510500', name: '南方中证500ETF', index: '中证500', holdAsset: 59.82, ratioAsset: 31.38, holdInvest: 84.25, ratioInvest: 44.19, ratioTotal: 75.57, tier: 'core' },
  // 表 12 只列了投资端 20.51（资管端留空），表 13 合计 28.54 → 资管端补 8.03
  { code: '512500', name: '华夏中证500ETF', index: '中证500', holdAsset: 8.03, ratioAsset: 18.5, holdInvest: 20.51, ratioInvest: 47.26, ratioTotal: 65.76, tier: 'core' },
  { code: '159915', name: '易方达创业板ETF', index: '创业板指', holdAsset: 56.57, ratioAsset: 17.96, holdInvest: 113.63, ratioInvest: 36.07, ratioTotal: 54.03, tier: 'core' },
];

/** 披露持仓的报告期（NIFD 原表口径）：2025 年第四季度 */
export const HOLDING_ASOF = '2025-12-31';

/** 归一化成腾讯行情的 secid（sh510300 / sz159915） */
export const etfSecid = (code) => `${isShenzhen(code) ? 'sz' : 'sh'}${code}`;

/**
 * 解析天天基金「规模变动」接口返回的 JS 文本。
 *
 * 响应形如 `var gmbd_apidata={ content:"<table…>", data:[{…}] }`。优先解析 `data` 数组而不是
 * `content` 里的 HTML：JSON 里是**原始单位**（份 / 元）且无千分位，比抠表格稳。
 *
 * @param {string} text 接口原始文本
 * @returns {Array<{date:string, share:number, netAsset:number, purchase:number|null, redeem:number|null}>}
 *   报告期**倒序**（最新在前）；share 单位亿份、netAsset 单位亿元
 */
export function parseShareHistory(text) {
  if (typeof text !== 'string') return [];
  const dataKey = text.indexOf('"data"');
  if (dataKey === -1) return [];
  const arrStart = text.indexOf('[', dataKey);
  if (arrStart === -1) return [];

  // 从 "[" 起做括号配对（跳过字符串内的括号），避免被 content 里的 HTML 干扰
  let depth = 0;
  let inString = false;
  let escaped = false;
  let arrEnd = -1;
  for (let i = arrStart; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        arrEnd = i;
        break;
      }
    }
  }
  if (arrEnd === -1) return [];

  let records;
  try {
    records = JSON.parse(text.slice(arrStart, arrEnd + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(records)) return [];

  const toYi = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v) / 1e8);

  return records
    .map((r) => ({
      date: r.FSRQ || '',
      share: toYi(r.QMZFE), // 份 → 亿份
      netAsset: toYi(r.QMJZC), // 元 → 亿元
      purchase: toYi(r.QJSG),
      redeem: toYi(r.QJSH),
    }))
    .filter((r) => r.date && Number.isFinite(r.share))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * 单只 ETF 的份额历史。
 *
 * @param {string} code ETF 代码
 * @param {{ proxyPrefix?: string, signal?: AbortSignal }} [options]
 *   proxyPrefix 默认 `/em-fund`（webpack devServer 代理 → fundf10.eastmoney.com）
 * @returns {Promise<Array>} parseShareHistory 的结果
 */
export async function getEtfShareHistory(code, options = {}) {
  const { proxyPrefix = '/em-fund', signal } = options;
  const url = `${proxyPrefix}/FundArchivesDatas.aspx?type=gmbd&mode=0&code=${encodeURIComponent(code)}&rt=${Date.now()}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`份额接口 HTTP ${res.status}`);
  const rows = parseShareHistory(await res.text());
  if (rows.length === 0) throw new Error('份额接口无有效数据');
  return rows;
}

/**
 * 拉 14 只样本的**当前总份额 + 最新报告期份额**（亿份），数据源：新浪财经 `_i` 基金信息。
 *
 * 接口：GET https://hq.sinajs.cn/list=sh510300_i,sz159919_i,…（一次批量，14 个代码一次请求）
 * 返回：var hq_str_sh510300_i="E,,,,,,70608.8932,2411958.769,5944728.77,5944728.77,…";
 *   字段（逗号分隔，0 基）：
 *     [6] 份额折算后…（万元口径的规模，不用）
 *     [7] **最新报告期总份额**（万份）  → 实测 2411958.769 万份 = 241.20 亿份 = 2026Q3 报告期
 *     [8] **当前总份额**（万份）        → 实测 5944728.77 万份 = 594.47 亿份，与上交所披露一致
 *     [9] 与 [8] 相同（场内总份额）
 *     [22] 基金简称
 *   注意：接口返回 GB18030 编码；**没有 CORS 头**，且缺 Referer 直接 403 —— 浏览器要经 devServer
 *   的 `/sina-fund` 代理（代理补 Referer），Node 侧直接用本函数即可。
 *
 * 为什么用它而不是天天基金：一次请求拿全 14 只、不触发限流，且 [8] 是真正的「现在」份额。
 * 天天基金的份额历史是报告期口径（季度才更新），用来算季度环比，两者分工不同。
 *
 * @param {Array<{code:string}>} [items]
 * @returns {Promise<Object<string, {currentShare:number|null, reportShare:number|null, name:string}>>}
 */
export async function getEtfLiveShares(items = NATIONAL_TEAM_HOLDINGS, options = {}) {
  const { proxyPrefix = '/sina-fund', headers = {} } = options;
  const out = {};
  // 每个代码各自加 _i 后缀（拼成 sh510300_i,sz159919_i,…）
  const list = items.map((it) => `${etfSecid(it.code)}_i`).join(',');
  // 新浪要求带 Referer（缺失直接 403）；浏览器侧 Referer 由 devServer 代理补，Node 侧在这里补
  const res = await fetch(`${proxyPrefix}/list=${list}`, {
    headers: { Referer: 'https://finance.sina.com.cn', ...headers },
  });
  if (!res.ok) throw new Error(`新浪基金接口 HTTP ${res.status}`);
  const text = new TextDecoder('gb18030').decode(await res.arrayBuffer());

  for (const line of text.split('\n')) {
    const m = line.match(/hq_str_([a-z]{2}\d{6})_i="(.*)";?/);
    if (!m) continue;
    const secid = m[1];
    const f = m[2].split(',');
    const toYi = (v) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) / 1e4 : null); // 万份 → 亿份
    out[secid.slice(2)] = {
      currentShare: toYi(f[8]),   // 当前总份额
      reportShare: toYi(f[7]),    // 最新报告期总份额
      name: f[22] || '',
    };
  }
  return out;
}

/**
 * 依次拉取样本的份额历史（并发 2；单只最多重试 2 次，带指数退避）。
 *
 * ⚠ 东财对同一 IP 的密集请求会限流（表现：空响应 / 404 / 连接重置）。14 只一次全拉，
 * 实测约有 3 只失败。因此页面上「历史份额」是**按需加载**的（用户点开份额透视 / 走势才拉），
 * 而不是首屏就拉满。单只失败只标记该只，不影响整批。
 *
 * @param {Array<{code:string}>} [items]
 * @param {{ proxyPrefix?: string, concurrency?: number, signal?: AbortSignal, onProgress?: Function }} [options]
 * @returns {Promise<Object<string, {rows?: Array, error?: string}>>}
 */
export async function getEtfShareHistories(items = NATIONAL_TEAM_HOLDINGS, options = {}) {
  const { proxyPrefix, concurrency = 2, signal, onProgress } = options;
  const out = {};
  const queue = [...items];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const fetchOne = async (code) => {
    // 东财对同一 IP 的连续请求会限流（表现为空响应 / 404 / 连接重置），
    // 因此串行度压低 + 指数退避重试两次；仍失败才标记该只。
    let lastError = '取数失败';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return { rows: await getEtfShareHistory(code, { proxyPrefix, signal }) };
      } catch (err) {
        // 任何单只失败都只是「这一只没数据」，不能中断整批（AbortError 除外）
        if (err?.name === 'AbortError') throw err;
        lastError = err.message || '取数失败';
        if (attempt < 2) await sleep(600 * 2 ** attempt); // 600ms → 1200ms
      }
    }
    return { error: lastError };
  };

  const worker = async () => {
    while (queue.length) {
      const item = queue.shift();
      out[item.code] = await fetchOne(item.code);
      // 逐只回调，页面可以边到边渲染（也便于显示「已取 8/14」）
      if (typeof onProgress === 'function') onProgress(out[item.code], item.code);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}


/* ── 9/30 以来的份额变化（逐日，沪市走上交所官方快照） ───────────── */

/** 沪市 ETF（5xxxxx / 56xxxx / 58xxxx / 51xxxx）；深市 159xxx 不在上交所接口里 */
const isShanghai = (code) => /^(5|6)/.test(code);

/**
 * 上交所「ETF 规模」按日快照：一次拿**全部**沪市 ETF 在某个交易日的总份额。
 *
 * 接口：http://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L
 *       &pageHelp.pageSize=1000&STAT_DATE=YYYY-MM-DD
 * 字段：SEC_CODE 代码 / SEC_NAME 简称 / TOT_VOL 总份额（万份）/ STAT_DATE 日期
 *
 * ⚠ 无 CORS 头，浏览器必须走 devServer 的 `/sse-query` 代理；
 *   非交易日返回 result: []（不是报错），调用方按空处理。
 *
 * @param {string} date YYYY-MM-DD
 * @param {{ proxyPrefix?: string }} [options]
 * @returns {Promise<Object<string, number>>} 代码 → 总份额（亿份）
 */
export async function getSseEtfShares(date, options = {}) {
  const { proxyPrefix = '/sse-query' } = options;
  const url = `${proxyPrefix}/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L`
    + `&pageHelp.pageSize=1000&STAT_DATE=${encodeURIComponent(date)}`;
  const res = await fetch(url, { headers: { Referer: 'http://www.sse.com.cn/' } });
  if (!res.ok) throw new Error(`上交所接口 HTTP ${res.status}`);
  const json = await res.json();
  const out = {};
  for (const row of json.result || []) {
    const v = Number(row.TOT_VOL);
    if (row.SEC_CODE && Number.isFinite(v)) out[row.SEC_CODE] = v / 1e4; // 万份 → 亿份
  }
  return out;
}

/**
 * 拉「某个起点日至今」的逐日总份额序列。
 *
 * 沪市：逐日调上交所快照（每个交易日一次，覆盖全部沪市样本，14 只里 10 只走这条）；
 * 深市：159xxx 不在上交所接口，用新浪 `_i` 的两期值（起点日那份 = 最新报告期份额，
 *      终点 = 当前份额）只能给两个点，不做逐日，页面按「起 / 止」两点展示。
 *
 * @param {Array<{code:string}>} items
 * @param {string[]} tradingDays 交易日（升序，含起点与终点）
 * @param {{ proxyPrefix?: string, onProgress?: Function, signal?: AbortSignal }} [options]
 * @returns {Promise<{series: Object<string, Array<{date:string, share:number}>>, missing: string[]}>}
 */
export async function getShareSeriesSince(items, tradingDays, options = {}) {
  const { proxyPrefix, onProgress, signal } = options;
  const shCodes = items.filter((it) => isShanghai(it.code)).map((it) => it.code);
  const series = {};
  for (const code of shCodes) series[code] = [];

  let done = 0;
  for (const date of tradingDays) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    try {
      const snap = await getSseEtfShares(date, { proxyPrefix });
      for (const code of shCodes) {
        const v = snap[code];
        if (Number.isFinite(v)) series[code].push({ date, share: v });
      }
    } catch {
      // 单日失败只是缺一个点，不影响整条曲线
    }
    done += 1;
    if (typeof onProgress === 'function') onProgress(done, tradingDays.length);
    await new Promise((r) => setTimeout(r, 180)); // 上交所也怕连续请求
  }

  // 深市：只有两个点（起点用最新报告期份额，终点用新浪当前份额），由页面另行标注
  const missing = items.filter((it) => !isShanghai(it.code)).map((it) => it.code);
  return { series, missing };
}
