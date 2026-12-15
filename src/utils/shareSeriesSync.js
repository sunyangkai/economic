/**
 * 9/30 以来份额变化 —— 增量同步编排
 *
 * 为什么单独一层：沪市逐日份额要**一天一次请求**去上交所拿快照（47 个交易日 ≈ 19 秒），
 * 每次打开页面重拉既慢又浪费。所以同样走「首次全量、之后增量」：
 *   缓存里记 `throughDate`（已取到哪一天），下次只补它之后的交易日。
 *
 * 深市 159xxx 共 4 只：上交所接口覆盖不到，深交所只给当日快照、无历史，
 * 因此退化为「两个端点」——起点用新浪 `_i` 的最新报告期份额（= 2026-09-30），
 * 终点用当前份额。页面会明确标注这 4 只是两点口径，不画逐日线。
 */

import { getSseEtfShares } from '../../api/nationalTeam.js';
import { SHARE_SINCE } from '../../tools/nationalTeam.js';
import { readAllSeries, writeSeries } from './historyCache.js';

/** 相邻两个快照请求的间隔：上交所也怕连续请求 */
const GAP_MS = 180;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isShanghai = (code) => /^(5|6)/.test(code);

/**
 * 生成「候选日期」：一段连续自然日（含周末与节假日）。
 *
 * 为什么不先求交易日历再请求：交易日历要靠 K 线接口反推，而该接口在部分环境（headless / 风控）
 * 直接不可用，一旦拿不到就整块功能挂掉。改为「按自然日逐天问上交所」——非交易日返回空数组，
 * 天然就能识别，多花的是几个空请求，换来零外部依赖。
 *
 * @param {string} from 起始日（含）
 * @param {string} to 结束日（含）
 * @returns {string[]} YYYY-MM-DD 升序
 */
export function calendarDays(from, to) {
  const out = [];
  // 用 UTC 解析 + UTC 递增：避免本地时区（东八区）与 toISOString 叠加导致整体错一天
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return out;
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue; // 周末必然非交易日，直接跳过（节假日仍靠空返回识别）
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * 取「SHARE_SINCE 至今」的逐日份额序列（沪市），深市返回两点口径所需的锚点。
 *
 * @param {Array<{code:string}>} items
 * @param {string[]} tradingDays 候选日期升序（含 SHARE_SINCE 与最新日；非交易日会被自动跳过）
 * @param {object} [options]
 * @param {boolean} [options.force] 忽略缓存，整段重拉
 * @param {(done:number,total:number)=>void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{
 *   series: Object<string, Array<{date:string,share:number}>>,
 *   shCodes: string[], szCodes: string[],
 *   fetchedDays: number, cachedDays: number, failedDays: string[],
 * }>}
 */
export async function syncShareSeries(items, tradingDays, options = {}) {
  const { force = false, onProgress, signal } = options;

  const shCodes = items.filter((it) => isShanghai(it.code)).map((it) => it.code);
  const szCodes = items.filter((it) => !isShanghai(it.code)).map((it) => it.code);

  const cache = await readAllSeries();

  // 每只沪市基金各自记 throughDate；取所有沪市基金里「最落后」的那天作为统一起点，
  // 这样一次请求可以同时补齐全部沪市基金，而不是逐只算各自的窗口。
  let commonThrough = SHARE_SINCE;
  if (!force) {
    const throughList = shCodes
      .map((c) => cache[c]?.throughDate)
      .filter(Boolean);
    if (throughList.length === shCodes.length && throughList.length > 0) {
      commonThrough = throughList.sort()[0]; // 最早的
    }
  }

  // 只补 throughDate 之后的交易日（含 throughDate 当天用于对齐，不重复请求已缓存的日期）
  const pendingDays = force
    ? tradingDays.filter((d) => d >= SHARE_SINCE)
    : tradingDays.filter((d) => d > commonThrough);

  const series = {};
  for (const code of shCodes) {
    series[code] = Array.isArray(cache[code]?.points) && !force ? [...cache[code].points] : [];
  }

  const failedDays = [];
  let done = 0;
  let lastTradingDay = null;

  for (const date of pendingDays) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    try {
      const snap = await getSseEtfShares(date);
      // 非交易日（周末已跳过，节假日在此）返回空对象：不算失败，跳过即可
      if (Object.keys(snap).length > 0) lastTradingDay = date;
      for (const code of shCodes) {
        const v = snap[code];
        if (!Number.isFinite(v)) continue;
        const arr = series[code];
        // 同日去重（重试 / 补拉时可能重复）
        const idx = arr.findIndex((p) => p.date === date);
        if (idx >= 0) arr[idx] = { date, share: v };
        else arr.push({ date, share: v });
      }
    } catch {
      failedDays.push(date);
    }
    done += 1;
    if (typeof onProgress === 'function') onProgress(done, pendingDays.length);
    if (done < pendingDays.length) await sleep(GAP_MS);
  }

  // 排序 + 逐只落盘（只写有变化的）
  for (const code of shCodes) {
    const arr = series[code].sort((a, b) => (a.date < b.date ? -1 : 1));
    series[code] = arr;
    if (!arr.length) continue;
    const throughDate = arr[arr.length - 1].date;
    if (force || pendingDays.length > 0) {
      await writeSeries({ code, points: arr, throughDate, startDate: arr[0].date });
    }
  }

  return {
    series,
    shCodes,
    szCodes,
    fetchedDays: pendingDays.length,
    cachedDays: Math.max(0, tradingDays.filter((d) => d >= SHARE_SINCE).length - pendingDays.length),
    failedDays,
    lastTradingDay,
  };
}
