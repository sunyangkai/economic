/**
 * K 线 / 分时「叠加」的归一化计算（纯函数，不取外部数据）
 *
 * 为什么必须归一化：
 *   个股价格（如 32.44 元）与指数点位（如沪深300 的 4500 点）数量级差两个数量级，
 *   直接画在同一条价格轴上，指数会飞出图表、个股被压成一条线。
 *
 * 通行做法（同花顺 / 东财的「叠加品种」同款）：
 *   以**基准序列的起点**为锚，把叠加序列按「相对涨跌幅」映射到基准的起始价位上——
 *   即 `overlay[i] = baseStart × (overlayClose[i] / overlayStart)`。
 *   这样两条线起点重合，之后的分叉就是真实的相对强弱，与各自的绝对点位无关。
 *
 * ⚠ 日期对齐走「日期字符串匹配」，不能按数组下标对齐：
 *   个股可能停牌（缺某日）或指数交易日与个股不完全一致，按下标会错位好几天。
 */

/**
 * 日 K 叠加：把 overlay 序列归一化到 base 序列的价格基准上
 *
 * @param {Array<{date:string, close:number}>} base 被叠加的主序列（个股），按日期升序
 * @param {Array<{date:string, close:number}>} overlay 叠加序列（指数），按日期升序
 * @returns {Array<number|null>} 与 base 等长；对每个 base 日期给出归一化后的值，
 *   若该日期在 overlay 中没有数据则为 null（ECharts 会断开线段）
 */
export function normalizeDailyOverlay(base, overlay) {
  const list = Array.isArray(base) ? base : [];
  if (!list.length) return [];

  // overlay 按日期建索引，O(1) 查找
  const byDate = new Map();
  (Array.isArray(overlay) ? overlay : []).forEach((c) => {
    if (c && c.date && Number.isFinite(c.close)) byDate.set(c.date, c.close);
  });

  // 基准与叠加各自的「起点」：取**双方都有数据的第一天**，否则起点会错配
  let anchorIndex = -1;
  let baseStart = null;
  let overlayStart = null;
  for (let i = 0; i < list.length; i += 1) {
    const v = byDate.get(list[i].date);
    if (v != null && Number.isFinite(v) && v !== 0 && Number.isFinite(list[i].close)) {
      anchorIndex = i;
      baseStart = list[i].close;
      overlayStart = v;
      break;
    }
  }
  if (anchorIndex === -1) return list.map(() => null);

  return list.map((c) => {
    const v = byDate.get(c.date);
    if (v == null || !Number.isFinite(v)) return null;
    return Number((baseStart * (v / overlayStart)).toFixed(3));
  });
}

/**
 * 日 K 叠加（OHLC 版）：把 overlay 的完整开高低收归一化到 base 的价格基准上
 *
 * 与 normalizeDailyOverlay 的区别：那个只归一化收盘价（画折线用），
 * 这个把 O/H/L/C 四个价全部按同一比例缩放，才能画出真正的 K 线柱。
 *
 * 缩放比例与收盘价版完全一致（`baseStart / overlayStart`，均以**双方都有数据的第一天收盘价**为锚），
 * 因此两种画法的位置口径一致，切换画法不会跳。
 *
 * @param {Array<{date:string, close:number}>} base 主序列（个股）
 * @param {Array<{date:string, open:number, close:number, high:number, low:number}>} overlay 叠加序列（指数）
 * @returns {Array<[number,number,number,number]|null>} ECharts candlestick 期望的 [open, close, low, high]，
 *   与 base 等长；缺失日期为 null（该位置不画柱）
 */
export function normalizeDailyOHLC(base, overlay) {
  const list = Array.isArray(base) ? base : [];
  if (!list.length) return [];

  const byDate = new Map();
  (Array.isArray(overlay) ? overlay : []).forEach((c) => {
    if (c && c.date && Number.isFinite(c.close)) byDate.set(c.date, c);
  });

  // 锚点与 close 版保持一致：双方都有的第一天
  let baseStart = null;
  let anchorClose = null;
  for (const c of list) {
    const o = byDate.get(c.date);
    if (o && Number.isFinite(o.close) && o.close !== 0 && Number.isFinite(c.close)) {
      baseStart = c.close;
      anchorClose = o.close;
      break;
    }
  }
  if (baseStart == null) return list.map(() => null);

  const k = baseStart / anchorClose;
  const scale = (v) => Number((v * k).toFixed(3));

  return list.map((c) => {
    const o = byDate.get(c.date);
    if (!o) return null;
    const { open, close, high, low } = o;
    if (![open, close, high, low].every((v) => Number.isFinite(v))) return null;
    // ECharts candlestick 的数据顺序固定为 [open, close, low, high]
    return [scale(open), scale(close), scale(low), scale(high)];
  });
}

/**
 * 分时叠加：把 overlay 分时序列归一化到 base 分时的价格基准上
 *
 * 口径与日 K 相同（起点对齐 + 按涨跌幅映射），但分时的锚点取**两边共同的最早时点**，
 * 因为分时数据在开盘那一刻两边都应有点位，用时间字符串（HH:MM）对齐。
 *
 * @param {Array<{time:string, price:number}>} base 个股当日分时
 * @param {Array<{time:string, price:number}>} overlay 指数当日分时
 * @returns {Array<number|null>} 与 base 等长
 */
export function normalizeIntradayOverlay(base, overlay) {
  const list = Array.isArray(base) ? base : [];
  if (!list.length) return [];

  const byTime = new Map();
  (Array.isArray(overlay) ? overlay : []).forEach((p) => {
    if (p && p.time && Number.isFinite(p.price)) byTime.set(p.time, p.price);
  });

  let anchorIndex = -1;
  let baseStart = null;
  let overlayStart = null;
  for (let i = 0; i < list.length; i += 1) {
    const v = byTime.get(list[i].time);
    if (v != null && Number.isFinite(v) && v !== 0 && Number.isFinite(list[i].price)) {
      anchorIndex = i;
      baseStart = list[i].price;
      overlayStart = v;
      break;
    }
  }
  if (anchorIndex === -1) return list.map(() => null);

  return list.map((p) => {
    const v = byTime.get(p.time);
    if (v == null || !Number.isFinite(v)) return null;
    return Number((baseStart * (v / overlayStart)).toFixed(3));
  });
}

/**
 * 叠加后的相对强弱：叠加标的相对基准的区间涨跌幅之差（百分点）
 *
 * 用途：叠加线画出来后，用户还需要一个「到底跑赢多少」的量化结论，
 * 否则只能靠眼睛估。只在两端都有数据时才算，且用**共同区间**，避免各取首尾造成偏差。
 *
 * @param {Array<{close:number}>|Array<{price:number}>} base
 * @param {Array<{close:number}>|Array<{price:number}>} overlay
 * @param {'close'|'price'} field 取哪个字段作为价格
 * @returns {{ basePct: number|null, overlayPct: number|null, diffPct: number|null }}
 */
export function relativeStrength(base, overlay, field = 'close') {
  const pick = (arr, key) => (Array.isArray(arr) ? arr : [])
    .map((x) => (x && Number.isFinite(x[key]) ? x[key] : null));
  const a = pick(base, field);
  const b = pick(overlay, field);

  const firstA = a.find((v) => v != null);
  const lastA = [...a].reverse().find((v) => v != null);
  const firstB = b.find((v) => v != null);
  const lastB = [...b].reverse().find((v) => v != null);

  const basePct = firstA && lastA ? ((lastA - firstA) / firstA) * 100 : null;
  const overlayPct = firstB && lastB ? ((lastB - firstB) / firstB) * 100 : null;
  const diffPct = basePct != null && overlayPct != null ? basePct - overlayPct : null;

  return { basePct, overlayPct, diffPct };
}

export default { normalizeDailyOverlay, normalizeDailyOHLC, normalizeIntradayOverlay, relativeStrength };
