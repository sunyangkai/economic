/**
 * 「国家队」ETF 持仓跟踪 —— 纯计算层
 *
 * 页面：`#/etf`（src/pages/EtfHoldingPage.jsx）
 * 取数：`api/nationalTeam.js`（披露持仓常量 + 天天基金份额历史）
 *
 * 这里只做**派生指标**，不取外部数据（项目约定：api/ 取数、tools/ 纯计算）。
 *
 * ── 派生指标 ──────────────────────────────────────────────────────
 * 1. **披露持仓隐含市值**：披露份额 × 披露期净值（份额与净值同口径时点），单位亿元；
 *    用来排序「国家队在这只 ETF 里压了多少钱」，这是单纯的持有比例给不出的信息。
 * 2. **份额环比**：最新报告期总份额 vs 上一期总份额，差值即该期**净申购**（申购 − 赎回）。
 *    2026-05 起 ETF 中报年报不再强制披露前十大持有人，份额变化是唯一可跟踪的痕迹。
 * 3. **倒挂信号**：披露的汇金持有份额 > 基金总份额 → 汇金已卖出（份额被轧空）。
 *
 * ── 关键：用「实时份额」而不是「季报份额」做倒挂判断 ──────────────
 * 季度报告期最晚只到最近一个季末，而页面天天可看。用 2026Q3 的份额去比 2025-12-31 的持仓，
 * 会把「季报之后又发生了多少申赎」全部算成国家队的减持，结论是错的（实测 14 只里 13 只都会
 * 亮「已减持」，其中多数只是报告期滞后）。
 * 因此 deriveEtfMetrics 优先接收 **liveShare（实时总份额，由行情总市值 ÷ 价格反推）**：
 * 有实时份额就用它做倒挂判断，没有才退回最新报告期，并在 `shareBasis` 里标明用的是哪个口径。
 */

/**
 * 单只 ETF 的派生指标。
 *
 * @param {object} item 样本元数据（含 holdAsset / holdInvest / ratioTotal / holdingAsOf）
 * @param {Array} rows 份额历史（报告期倒序）
 * @param {{ liveShare?: number|null }} [options]
 *   liveShare 实时总份额（亿份，行情总市值 ÷ 价格反推）。给了就用它判断倒挂与当前占比，
 *   不给则退回最新报告期。实时份额是**盘中随时变化**的口径，与报告期口径不可混用。
 */
export function deriveEtfMetrics(item, rows, options = {}) {
  const { liveShare = null } = options;
  const list = Array.isArray(rows) ? rows : [];
  const latest = list[0] || null;
  const prev = list[1] || null;

  // 披露持仓：两主体份额相加（null 视为 0），占比用 NIFD 原表合计值
  const holdShare = (item.holdAsset || 0) + (item.holdInvest || 0);
  const holdRatio = item.ratioTotal;

  // 披露时点净值：优先取份额历史里与 HOLDING_ASOF 同期的行，取不到就退回最新一期
  const holdingRow = list.find((r) => r.date === item.holdingAsOf) || null;
  const navRow = holdingRow || latest;

  // 披露持仓隐含市值 = 持有份额 × 当期单位净值
  const unitNav = navRow && navRow.share ? navRow.netAsset / navRow.share : null;
  const holdValue = unitNav != null && holdShare > 0 ? holdShare * unitNav : null;

  // 份额环比：最新一期 vs 上一期
  const shareDiff = latest && prev ? latest.share - prev.share : null;
  const sharePct = shareDiff != null && prev.share ? (shareDiff / prev.share) * 100 : null;

  // 净申购（接口直接给期间申购 / 赎回，单位亿份）
  const netPurchase = latest && latest.purchase != null && latest.redeem != null
    ? latest.purchase - latest.redeem
    : shareDiff;

  // 当前总份额：优先实时（行情反推），否则用最新报告期
  const currentShare = liveShare != null && Number.isFinite(liveShare) && liveShare > 0
    ? liveShare
    : latest?.share ?? null;
  const shareBasis = liveShare != null && Number.isFinite(liveShare) && liveShare > 0 ? 'live' : 'report';

  // 倒挂：披露的汇金持有份额 > 当前基金总份额 → 期间已被卖出。
  // 留一点容差：实时市值 ÷ 价格反推的份额有小数误差，差 0.5 亿份 / 1% 以内视为持平，不报减持。
  const rawGap = currentShare != null ? holdShare - currentShare : 0;
  const tolerance = currentShare != null ? Math.max(0.5, currentShare * 0.01) : 0;
  const inverted = currentShare != null && holdShare > 0 && rawGap > tolerance;
  const invertedGap = inverted ? rawGap : 0;
  /**
   * 倒挂后的持仓上界：当前总份额 = 「汇金之外所有持有人 + 汇金剩余」，
   * 所以汇金现存持仓**不可能超过**当前总份额。给上界比假装知道精确值诚实。
   */
  const impliedMaxShare = inverted ? currentShare : null;
  /** 按当前总份额重算的占比（超 100% 说明必然已减持，数值本身无意义，页面上应当用倒挂标签替代） */
  const currentRatio = currentShare ? (holdShare / currentShare) * 100 : null;

  return {
    ...item,
    holdShare,
    holdRatio,
    unitNav,
    holdValue,
    latest,
    prev,
    shareDiff,
    sharePct,
    netPurchase,
    currentShare,
    shareBasis,
    currentRatio,
    inverted,
    invertedGap,
    impliedMaxShare,
  };
}

/**
 * 组合口径汇总：把样本里有当前份额的基金加总。
 *
 * share / shareDiff / sharePct 只在「全部样本都有当前份额、且都有上一期」时才给，
 * 否则返回 null —— 缺样本的合计会小一个数量级，直接当组合规模是错的。
 *
 * @param {Array} metrics deriveEtfMetrics 的结果数组
 * @returns {{count:number, ok:number, fullCoverage:boolean, holdValue:number, holdShare:number,
 *            share:number|null, shareBefore:number|null, shareDiff:number|null, sharePct:number|null,
 *            invertedCount:number, asOf:string|null, basis:'live'|'report'|null}}
 */
export function summarizePortfolio(metrics) {
  const list = (metrics || []).filter(Boolean);
  const ok = list.filter((m) => m.latest);
  /** 求和但保留「一个都没有」与「真的都是 0」的区别：全为 null 时返回 null，页面显示 — 而不是 0 */
  const sum = (key) => {
    let acc = 0;
    let has = false;
    for (const m of list) {
      const v = Number(m[key]);
      if (Number.isFinite(v) && m[key] != null) { acc += v; has = true; }
    }
    return has ? acc : null;
  };

  // 只保留「最新期与上一期都齐全」的基金，保证环比是同口径比较
  const comparable = ok.filter((m) => m.prev);
  const fullCoverage = ok.length === list.length && comparable.length === list.length;

  // 当前规模（优先实时口径）：只要求「全部样本都有当前份额」
  const share = ok.length === list.length
    ? ok.reduce((acc, m) => acc + (m.currentShare || 0), 0)
    : null;

  /**
   * 报告期环比：必须两边都取报告期口径（latest vs prev），不能拿实时份额减上一报告期 ——
   * 那等于把「上季末到现在」混成一段，时间跨度都不是一个季度。
   */
  const reportShare = fullCoverage ? ok.reduce((acc, m) => acc + (m.latest?.share || 0), 0) : null;
  const shareBefore = fullCoverage
    ? comparable.reduce((acc, m) => acc + (m.prev?.share || 0), 0)
    : null;
  const shareDiff = reportShare != null && shareBefore != null ? reportShare - shareBefore : null;
  const dates = ok.map((m) => m.latest.date).filter(Boolean).sort();

  return {
    count: list.length,
    ok: ok.length,
    fullCoverage,
    holdValue: sum('holdValue'),
    holdShare: sum('holdShare'),
    share,
    reportShare,
    shareBefore,
    shareDiff,
    sharePct: shareBefore ? (shareDiff / shareBefore) * 100 : null,
    invertedCount: list.filter((m) => m.inverted).length,
    asOf: dates.length ? dates[dates.length - 1] : null,
    basis: ok.length ? (ok.every((m) => m.shareBasis === 'live') ? 'live' : 'report') : null,
  };
}

/**
 * 份额统计的起始报告期：只看 2023 年及以后。
 * 更早的期数只有少数老基金有披露，样本残缺、且与当前 14 只的构成不可比，没有横比意义。
 */
export const SHARE_START = '2023-01-01';

/** 定期报告期（季末 / 半年末 / 年末）；天天基金还会混入份额折算、合同生效等临时记录 */
const isQuarterEnd = (date) => /-(03-31|06-30|09-30|12-31)$/.test(date || '');

/**
 * 把样本的份额历史按报告期拼成一张透视表（行 = 报告期倒序，列 = 各 ETF 总份额）。
 * 不同基金披露的报告期不齐（有的季报全、有的只到中报），缺的格子留 null，**不补零**。
 *
 * 每行额外给 `coverage`（当期有披露的只数）与 `complete`（是否全部样本覆盖）：
 * 只有 `complete` 的期数才适合做「合计 / 环比」，否则合计会被不完整样本系统性拉小 ——
 * 这是本页最容易看错的地方，调用方必须按 complete 过滤后再加总，不能直接把 total 当组合规模。
 *
 * @param {Object<string, {rows?: Array}>} histories 代码 → {rows}
 * @param {Array<{code:string}>} items 样本（决定列顺序）
 * @param {{ from?: string, quarterOnly?: boolean }} [options]
 *   from 起始报告期（含），默认 SHARE_START（2023 年起）；
 *   quarterOnly 默认 true，只保留定期报告期，滤掉份额折算等临时记录（那些记录只有单只基金、且无净值）
 * @returns {{dates:string[], rows:Array<{date:string, values:Object<string,number|null>, total:number|null, coverage:number, complete:boolean}>}}
 */
export function pivotShares(histories, items, options = {}) {
  const { from = SHARE_START, quarterOnly = true } = options;
  const dateSet = new Set();
  for (const item of items) {
    for (const row of histories?.[item.code]?.rows || []) dateSet.add(row.date);
  }
  const dates = [...dateSet]
    .filter((d) => (!from || d >= from) && (!quarterOnly || isQuarterEnd(d)))
    .sort((a, b) => (a < b ? 1 : -1)); // 倒序

  const rows = dates.map((date) => {
    const values = {};
    let total = 0;
    let coverage = 0;
    for (const item of items) {
      const row = (histories?.[item.code]?.rows || []).find((r) => r.date === date);
      values[item.code] = row ? row.share : null;
      if (row) {
        total += row.share;
        coverage += 1;
      }
    }
    return {
      date,
      values,
      total: coverage ? total : null,
      coverage,
      complete: coverage === items.length,
    };
  });

  return { dates, rows };
}

/**
 * 倒挂检测的**时点顺序校验**：披露份额（2025-12-31）必须与「同一时点之后」的总份额比较才有意义。
 * 若基准时点**早于**披露期（例如数据源滞后），倒挂判断会失真，此时返回 false 交给页面提示。
 *
 * @param {string} holdingAsOf 披露期
 * @param {string|null} basisDate 比较基准的时点（实时口径传当天日期，报告期口径传报告期）
 */
export const canJudgeInversion = (holdingAsOf, basisDate) => Boolean(
  holdingAsOf && basisDate && basisDate >= holdingAsOf,
);

/* ── 增量更新与本地缓存（IndexedDB）用的纯逻辑 ───────────────────── */

/**
 * 最近一个「已结束、且已过披露期」的季度末（YYYY-MM-DD）。
 *
 * 不能简单取「本年最近一个季末」：2026-12-11 时 2026-12-31 还没到，
 * 而 2026-09-30 已经过去两个多月、季报也早该披露了，这才应该是「缓存里该有的最新期」。
 *
 * @param {Date} [now]
 * @param {number} [lagDays] 披露滞后期：季报法定 15 个工作日（约 3 周）、中报 60 天、年报 90 天，
 *   这里统一取 30 天，折中「够快拿到新报告期」与「别在披露空窗期天天重拉」。
 */
export function latestQuarterEnd(now = new Date(), lagDays = 30) {
  const d = new Date(now.getTime() - lagDays * 86400 * 1000);
  const y = d.getFullYear();
  const m = d.getMonth() + 1; // 1-12
  const ends = [
    [3, `${y}-03-31`],
    [6, `${y}-06-30`],
    [9, `${y}-09-30`],
    [12, `${y}-12-31`],
  ];
  let latest = `${y - 1}-12-31`;
  for (const [month, date] of ends) {
    if (m > month) latest = date; // 严格大于：当月月底尚未过完，不算
  }
  return latest;
}

/**
 * 合并两次份额历史：按报告期去重，**新数据优先**，结果按报告期倒序。
 * 增量更新时缓存里已有更早的报告期、接口只补新期，合并后两者都不丢。
 *
 * @param {Array} cached 已缓存的 rows
 * @param {Array} incoming 本次拉到的 rows
 * @returns {Array} 合并后按报告期倒序
 */
export function mergeHistoryRows(cached, incoming) {
  const byDate = new Map();
  for (const row of Array.isArray(cached) ? cached : []) {
    if (row?.date) byDate.set(row.date, row);
  }
  for (const row of Array.isArray(incoming) ? incoming : []) {
    if (row?.date) byDate.set(row.date, row); // 同报告期以新拉到的为准（可能是补披露 / 修正值）
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * 判断哪些样本需要联网更新。
 *
 * 三条规则（任一命中就要更新）：
 *   1. 没有缓存；
 *   2. 缓存里缺失比 `expectedDate` 更新的报告期（说明有新的季报 / 中报 / 年报出来了）；
 *   3. 距上次抓取超过 `ttlHours`（数据源可能补披露或修正，同时兼顾「打开页面就新」）。
 *
 * @param {Object<string, {rows?: Array, fetchedAt?: string}>} cache 代码 → 缓存记录
 * @param {Array<{code:string}>} items 样本
 * @param {{ expectedDate?: string, now?: number, ttlHours?: number }} [options]
 * @returns {string[]} 需要联网更新的代码
 */
export function staleCodes(cache, items, options = {}) {
  const {
    expectedDate = latestQuarterEnd(),
    now = Date.now(),
    ttlHours = 12,
  } = options;
  const ttlMs = ttlHours * 3600 * 1000;
  const stale = [];
  for (const item of items) {
    const entry = cache?.[item.code];
    const rows = entry?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      stale.push(item.code);
      continue;
    }
    const newest = rows[0]?.date || '';
    if (newest < expectedDate) {
      stale.push(item.code);
      continue;
    }
    const fetchedAt = entry?.fetchedAt ? Date.parse(entry.fetchedAt) : 0;
    if (!fetchedAt || now - fetchedAt > ttlMs) stale.push(item.code);
  }
  return stale;
}

/**
 * 缓存的整体新鲜度摘要，给页面显示「数据截至」。
 *
 * @param {Object<string, {rows?: Array, fetchedAt?: string}>} cache
 * @param {Array<{code:string}>} items
 */
export function cacheSummary(cache, items) {
  let newestDate = '';
  let oldestFetch = null;
  let fresh = 0;
  for (const item of items) {
    const entry = cache?.[item.code];
    const rows = entry?.rows || [];
    if (rows.length) {
      fresh += 1;
      if (rows[0].date > newestDate) newestDate = rows[0].date;
    }
    const ts = entry?.fetchedAt ? Date.parse(entry.fetchedAt) : 0;
    if (ts && (oldestFetch == null || ts < oldestFetch)) oldestFetch = ts;
  }
  return {
    covered: fresh,
    total: items.length,
    newestDate: newestDate || null,
    oldestFetchedAt: oldestFetch ? new Date(oldestFetch).toISOString() : null,
  };
}


/* ── 9/30 以来的份额变化（区间口径） ─────────────────────────────── */

/**
 * 份额变化的锚点日：样本披露期（2025-12-31）之后的第一份季报，即 2026-09-30。
 * 之所以以它为起点：这是最后一次能看到「汇金持有多少」的时刻（2026Q3 季报已不披露十大持有人，
 * 但总份额仍在季度报告里），之后的份额变化只能看总份额，看不到持有人结构。
 */
export const SHARE_SINCE = '2026-09-30';

/**
 * 把「逐日快照序列」压成页面要的区间指标。
 *
 * @param {Array<{date:string, share:number}>} series 升序逐日序列（可缺日）
 * @param {number|null} nowShare 当前总份额（亿份，实时口径）；给了就用它当终点，
 *   避免「上交所最新快照」比「新浪实时」晚一天造成不一致
 * @returns {null|{startDate:string, startShare:number, endDate:string, endShare:number,
 *   diff:number, pct:number, peak:{date:string,share:number}|null, trough:{date:string,share:number}|null,
 *   points:Array<{date:string,share:number}>}}
 */
export function summarizeShareChange(series, nowShare = null) {
  const points = (Array.isArray(series) ? series : []).filter(
    (p) => p && p.date && Number.isFinite(p.share),
  );
  if (points.length === 0) return null;

  const first = points[0];
  const last = points[points.length - 1];
  const endShare = Number.isFinite(nowShare) && nowShare > 0 ? nowShare : last.share;
  const endDate = Number.isFinite(nowShare) && nowShare > 0 ? 'now' : last.date;

  const diff = endShare - first.share;
  const pct = first.share ? (diff / first.share) * 100 : null;

  // 终点用实时份额时，把「今日」这一点补进 points —— 否则曲线停在最新快照日（昨天），
  // 而 summary.diff 已经算到今天的实时值，图与数字会对不上。
  const chartPoints = Number.isFinite(nowShare) && nowShare > 0
    ? [...points, { date: 'now', share: nowShare }]
    : points;

  let peak = points[0];
  let trough = points[0];
  for (const p of points) {
    if (p.share > peak.share) peak = p;
    if (p.share < trough.share) trough = p;
  }

  return {
    startDate: first.date,
    startShare: first.share,
    endDate,
    endShare,
    diff,
    pct,
    peak,
    trough,
    points: chartPoints,
  };
}

/**
 * 只有两个端点（沪市取不到逐日、或深市只能拿起止两点）时的降级摘要。
 * 与 summarizeShareChange 返回同构，便于页面统一渲染。
 */
export function summarizeTwoPoint(startDate, startShare, endDate, endShare) {
  if (!Number.isFinite(startShare) || !Number.isFinite(endShare)) return null;
  const diff = endShare - startShare;
  return {
    startDate,
    startShare,
    endDate,
    endShare,
    diff,
    pct: startShare ? (diff / startShare) * 100 : null,
    peak: null,
    trough: null,
    points: [
      { date: startDate, share: startShare },
      { date: endDate, share: endShare },
    ],
  };
}

/**
 * 在份额透视表最前面插入「今日（实时）」一行。
 *
 * 为什么需要：报告期份额最晚只到最近一个季末（当前 2026-09-30），
 * 而新浪能给到**此刻**的总份额。不把今日塞进来，用户看到的「最新总份额」就永远慢两个半月。
 *
 * 口径提醒（务必与调用方一致）：
 * - 报告期行来自天天基金季报，是**场内总份额**的期末值；
 * - 今日行来自新浪 `_i` 的当前总份额，是**盘中实时值**，随申赎每分钟变化；
 * - 两者可以直接比大小，但「今日 vs 上一报告期」的环比**不是整季间隔**，
 *   所以今日行的 `isLiveGap = true`，页面据此在图上把它与季度环比区分开。
 *
 * @param {Array} rows pivotShares().rows（报告期倒序）
 * @param {Object<string, {currentShare:number|null}>} liveShares 代码 → 实时份额
 * @param {Array<{code:string}>} items 样本
 * @param {string} [today] YYYY-MM-DD
 * @returns {Array} 新数组，今日行在最前；无任何实时值时原样返回
 */
export function withLiveShareRow(rows, liveShares, items, today = new Date().toISOString().slice(0, 10)) {
  const values = {};
  let total = 0;
  let coverage = 0;
  for (const item of items) {
    const v = liveShares?.[item.code]?.currentShare;
    const ok = Number.isFinite(v) && v > 0;
    values[item.code] = ok ? v : null;
    if (ok) {
      total += v;
      coverage += 1;
    }
  }
  if (coverage === 0) return rows;

  const liveRow = {
    date: today,
    label: '今日（实时）',
    values,
    total: coverage ? total : null,
    coverage,
    complete: coverage === items.length,
    live: true,
    /** 与上一行（报告期）的间隔不是整季，画环比时要点出来 */
    isLiveGap: true,
  };
  // 同一天既有实时行又有报告期行时，以实时行为准
  return [liveRow, ...rows.filter((r) => r.date !== today)];
}

/* ── 分品种（按跟踪指数）聚合 ─────────────────────────────────────── */

/**
 * 分组顺序：先按样本数降序（沪深300 / 中证1000 各 4 只最前），再按组内合计规模降序。
 * 单只成组的（上证50 / 创业板指 / 上证180 / 180金融）排在后面，符合「先看主力宽基」的阅读习惯。
 */
/**
 * 把 9/30 以来的逐只变化按「跟踪指数」聚合成若干品种。
 *
 * @param {Array<{code:string, name:string, index:string, basis:string, since:object|null}>} rows
 *   rows 至少要带 `since`（summarizeShareChange / summarizeTwoPoint 的结果）
 * @returns {Array<{
 *   index: string, codes: string[], members: Array,
 *   start: number, end: number, diff: number, pct: number|null,
 *   covered: number, dailyCount: number, hasLive: boolean,
 * }>} 已按「组内只数降序 → 组内合计规模降序」排好
 */
export function groupByTrackedIndex(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    if (!row?.since) continue;
    const key = row.index || '其他';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const out = [];
  for (const [index, members] of groups) {
    const start = members.reduce((a, m) => a + (m.since.startShare || 0), 0);
    const end = members.reduce((a, m) => a + (m.since.endShare || 0), 0);
    const diff = end - start;
    out.push({
      index,
      codes: members.map((m) => m.code),
      members,
      start,
      end,
      diff,
      pct: start ? (diff / start) * 100 : null,
      covered: members.length,
      dailyCount: members.filter((m) => m.basis === 'daily').length,
      hasLive: members.some((m) => m.basis === 'two-point'),
    });
  }

  out.sort((a, b) => (b.covered - a.covered) || (b.end - a.end));
  return out;
}
