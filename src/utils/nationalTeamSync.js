/**
 * 国家队 ETF 份额历史 —— 增量同步编排
 *
 * 流程（每次打开 / 点「更新」）：
 *   1. 读 IndexedDB 缓存（`src/utils/historyCache.js`）；
 *   2. 用 `tools/nationalTeam.js` 的 staleCodes() 算出「需要联网」的代码
 *      —— 没缓存 / 缺最新报告期 / 距上次抓取超过 TTL，三者任一命中才拉；
 *   3. 只对这几只发请求，逐只成功就**立刻落盘**（中途失败不丢已拿到的）；
 *   4. 与缓存合并（mergeHistoryRows：按报告期去重、新数据优先）后返回全量。
 *
 * 这样首屏只在第一次真正联网拉 14 只，之后基本是「0~1 只」的增量，既快又不会被东财限流。
 */

import { getEtfShareHistory } from '../../api/nationalTeam.js';
import {
  cacheSummary,
  latestQuarterEnd,
  mergeHistoryRows,
  staleCodes,
} from '../../tools/nationalTeam.js';
import { readAllHistory, writeHistory } from './historyCache.js';

/** 缓存有效期：超过则重新拉（数据源可能补披露 / 修正历史值） */
export const CACHE_TTL_HOURS = 12;

/** 串行拉取时的间隔：东财对连续请求会限流，留一点空隙 */
const GAP_MS = 350;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 增量同步份额历史。
 *
 * @param {Array<{code:string}>} items 样本
 * @param {object} [options]
 * @param {boolean} [options.force] 忽略缓存，全部重拉
 * @param {(done:number, total:number)=>void} [options.onProgress] 进度回调（已处理 / 待联网只数）
 * @returns {Promise<{
 *   histories: Object<string, {rows:Array}>,
 *   fetched: string[],          // 本次真正联网拉到的
 *   failed: Object<string,string>, // 本次失败的 code → 原因
 *   fromCache: number,          // 直接命中缓存、未联网的只数
 *   summary: object,            // cacheSummary 摘要
 *   expectedDate: string,       // 期望的最新报告期
 * }>}
 */
export async function syncShareHistories(items, options = {}) {
  const { force = false, onProgress } = options;
  const now = Date.now();
  const expectedDate = latestQuarterEnd(new Date(now));

  const cache = await readAllHistory();
  const targets = force ? items.map((it) => it.code) : staleCodes(cache, items, {
    expectedDate,
    now,
    ttlHours: CACHE_TTL_HOURS,
  });

  const histories = { ...cache };
  const failed = {};
  const fetched = [];
  const targetSet = new Set(targets);

  // 先把缓存里的东西原样交给调用方，页面可以立刻出图
  const total = targets.length;
  let done = 0;

  for (const item of items) {
    if (!targetSet.has(item.code)) continue;
    try {
      const rows = await getEtfShareHistory(item.code);
      const merged = mergeHistoryRows(cache[item.code]?.rows, rows);
      const record = { code: item.code, rows: merged, fetchedAt: new Date().toISOString() };
      histories[item.code] = record;
      await writeHistory(record); // 逐只落盘
      fetched.push(item.code);
    } catch (err) {
      failed[item.code] = err.message || '取数失败';
    }
    done += 1;
    if (typeof onProgress === 'function') onProgress(done, total);
    if (done < total) await sleep(GAP_MS);
  }

  return {
    histories,
    fetched,
    failed,
    fromCache: items.length - targets.length,
    summary: cacheSummary(histories, items),
    expectedDate,
  };
}
