/**
 * 大盘分时成交量「昨日 vs 今日」对比计算（纯函数，不取外部数据）
 *
 * 输入是 api/trends.js 的 `getIndexTrends()` 返回的 `days`：
 *   [{ date: '2026-11-09', points: [{ time: '09:30', price, volume, amount }, ...] }, ...]
 * 其中 volume = 该分钟的成交量（手），amount = 该分钟的成交额（元）。
 *
 * 本模块只做三件事：
 *  1. 取最近两个交易日（今日 / 昨日；今日未开盘时自动变成「昨日 / 前日」，口径写在返回值里）；
 *  2. 按分钟槽位对齐（昨日是完整 241 个槽位，今日未收盘时只有已走出的部分）；
 *  3. 逐分钟累加成**累计曲线**并算出对比指标（同期差、倍数、按昨日节奏推算全天等）。
 *
 * 为什么可以直接比「分钟成交量」而不做差分：api/trends.js 文档里实测过，
 * 东财分时的 f56 / f57 本身就是「该分钟的量与额」，不是累计值。
 */

/** 时间字符串 'HH:MM' 的比较（同日内按字典序即为时间序） */
const byTime = (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0);

/**
 * 从多日分时里取最近两个交易日
 * @param {Array<{date:string, points:Array}>} days 按日期升序
 * @returns {{today: object|null, prev: object|null}}
 *   命名沿用「今日 / 昨日」的展示语义：today = 最近一日，prev = 前一日
 */
export function pickLatestTwoDays(days) {
  const list = (Array.isArray(days) ? days : []).filter((d) => d && d.points && d.points.length);
  if (!list.length) return { today: null, prev: null };
  return {
    today: list[list.length - 1],
    prev: list.length >= 2 ? list[list.length - 2] : null,
  };
}

/** 单日逐分钟数据 → 累计量 / 额（保持原顺序） */
function accumulate(day) {
  let cumVolume = 0;
  let cumAmount = 0;
  const points = day.points.map((p) => {
    cumVolume += p.volume;
    cumAmount += p.amount;
    return { ...p, cumVolume, cumAmount };
  });
  return {
    date: day.date,
    points,
    lastTime: points.length ? points[points.length - 1].time : null,
    cumVolume,
    cumAmount,
    minutes: points.length,
  };
}

/**
 * 计算某指数的「最新价 / 涨跌幅」口径
 *
 * 口径说明（为什么不用接口的 preClose 字段）：
 *  分时接口的 data.preClose 可能随 ndays 变化，且在「今日尚未开盘」时指向的是倒数第二日，
 *  与页面上「今日 / 昨日」的语义不一致。这里直接用分时序列自身推导，与页面口径天然一致：
 *    baseClose = 前一日（prev）最后一个分时点的收盘价 —— 指数分时末点即当日官方收盘价
 *    lastPrice = 今日（today）最后一个分时点的价格
 *    changePct = lastPrice / baseClose − 1
 *  今日未开盘（只有昨日数据）时，lastPrice 退回昨日最后价，涨跌幅为昨日的全天涨跌幅。
 *
 * @param {object|null} today accumulate() 结果
 * @param {object|null} prev    accumulate() 结果
 * @returns {{ lastPrice: number|null, baseClose: number|null, changePct: number|null,
 *   baseDate: string|null, baseSource: 'prevDay'|'prevDayUnavailable' }}
 */
function priceSnapshot(today, prev) {
  const lastPoint = (day) => (day && day.points.length ? day.points[day.points.length - 1] : null);
  const todayLast = lastPoint(today);
  const prevLast = lastPoint(prev);

  // 今日未开盘：today 实际是上一交易日，此时以再前一日为基准（prev 就是它）
  const lastPrice = todayLast?.price ?? null;
  const baseClose = prevLast?.price ?? null;
  const changePct = lastPrice != null && baseClose
    ? ((lastPrice - baseClose) / baseClose) * 100
    : null;

  return {
    lastPrice,
    baseClose,
    changePct,
    baseDate: prevLast ? prev.date : null,
    baseSource: prevLast ? 'prevDay' : 'prevDayUnavailable',
  };
}

/**
 * 对比最近两个交易日的分时成交量
 * @param {Array<{date:string, points:Array}>} days 升序的多日分时
 * @param {object} [options]
 * @param {number} [options.minuteBarRatio=0] 预留：分时量柱缩放，本函数不使用
 * @returns {object} 见下方返回值说明
 *
 * 返回：
 *   today / prev        = 两日的逐分钟累计序列（today.points[i] 含 volume、cumVolume、cumAmount）
 *   rows                = 按「昨日完整槽位 ∪ 今日已走槽位」对齐后的对比行：
 *                         { time, todayVolume, prevVolume, todayCumVolume, prevCumVolume,
 *                           todayCumAmount, prevCumAmount }，今日未走到的槽位为 null
 *   summary             = 汇总指标（同期 = 今日最后已走分钟这一刻）
 *     · volume/amount 各自给出 todayCum、prevCumSame（昨日同一时刻累计）、prevCumFull（昨日全天）
 *     · diff、diffPct  ：今日同期 − 昨日同期，及百分比
 *     · ratio          ：今日同期 / 昨日同期（倍数）
 *     · paceVolume     ：按昨日「同期占全天比例」外推的今日全天量
 *     · paceDiffPct    ：推算全天量相对昨日全天的变化
 */
export function compareIntradayVolumes(days) {
  const { today: todayDay, prev: prevDay } = pickLatestTwoDays(days);
  if (!todayDay) {
    return { today: null, prev: null, rows: [], summary: null, price: priceSnapshot(null, null) };
  }

  const today = accumulate(todayDay);
  const prev = prevDay ? accumulate(prevDay) : null;

  // 槽位并集：以昨日完整槽位为骨架，再接上今日独有的槽位（理论上不会有）
  const timeSet = new Set();
  if (prev) prev.points.forEach((p) => timeSet.add(p.time));
  today.points.forEach((p) => timeSet.add(p.time));
  const times = [...timeSet].sort();

  const todayByTime = new Map(today.points.map((p) => [p.time, p]));
  const prevByTime = prev ? new Map(prev.points.map((p) => [p.time, p])) : new Map();

  const rows = times.map((time) => {
    const t = todayByTime.get(time);
    const p = prevByTime.get(time);
    return {
      time,
      todayVolume: t ? t.volume : null,
      prevVolume: p ? p.volume : null,
      todayCumVolume: t ? t.cumVolume : null,
      prevCumVolume: p ? p.cumVolume : null,
      todayCumAmount: t ? t.cumAmount : null,
      prevCumAmount: p ? p.cumAmount : null,
    };
  });

  const summary = buildSummary(today, prev);
  // 涨跌幅口径与「今日 / 昨日」同源：基准 = 前一日最后分时价（见 priceSnapshot 注释）
  const price = priceSnapshot(today, prev);
  return { today, prev, rows, summary, price };
}

/** 汇总指标：同期对比 + 按昨日节奏外推全天 */
function buildSummary(today, prev) {
  const lastTime = today.lastTime;
  const prevSame = prev ? prev.points.find((p) => p.time === lastTime) : null;

  const todayCumVolume = today.cumVolume;
  const todayCumAmount = today.cumAmount;
  const prevCumVolumeSame = prevSame ? prevSame.cumVolume : null;
  const prevCumAmountSame = prevSame ? prevSame.cumAmount : null;
  const prevCumVolumeFull = prev ? prev.cumVolume : null;
  const prevCumAmountFull = prev ? prev.cumAmount : null;

  const diffOf = (cur, base) =>
    cur == null || base == null || !Number.isFinite(base) ? null : cur - base;
  const pctOf = (cur, base) => {
    if (cur == null || base == null || !Number.isFinite(base) || base === 0) return null;
    return ((cur - base) / base) * 100;
  };
  const ratioOf = (cur, base) =>
    cur == null || base == null || !Number.isFinite(base) || base === 0 ? null : cur / base;

  // 按昨日「同刻累计 / 全天累计」的比例，把今日同刻累计外推成全天
  const paceOf = (curSame, baseSame, baseFull) => {
    if (curSame == null || baseSame == null || baseFull == null) return null;
    if (!Number.isFinite(baseSame) || baseSame <= 0) return null;
    return (curSame / baseSame) * baseFull;
  };
  const paceVolume = paceOf(todayCumVolume, prevCumVolumeSame, prevCumVolumeFull);
  const paceAmount = paceOf(todayCumAmount, prevCumAmountSame, prevCumAmountFull);

  return {
    lastTime,
    todayDate: today.date,
    prevDate: prev ? prev.date : null,
    /** 今日已走的交易分钟数 / 昨日全天分钟数（横轴是否走满的判定依据） */
    todayMinutes: today.minutes,
    prevMinutes: prev ? prev.minutes : null,
    volume: {
      todayCum: todayCumVolume,
      prevCumSame: prevCumVolumeSame,
      prevCumFull: prevCumVolumeFull,
      diff: diffOf(todayCumVolume, prevCumVolumeSame),
      diffPct: pctOf(todayCumVolume, prevCumVolumeSame),
      ratio: ratioOf(todayCumVolume, prevCumVolumeSame),
      pace: paceVolume,
      paceDiffPct: pctOf(paceVolume, prevCumVolumeFull),
    },
    amount: {
      todayCum: todayCumAmount,
      prevCumSame: prevCumAmountSame,
      prevCumFull: prevCumAmountFull,
      diff: diffOf(todayCumAmount, prevCumAmountSame),
      diffPct: pctOf(todayCumAmount, prevCumAmountSame),
      ratio: ratioOf(todayCumAmount, prevCumAmountSame),
      pace: paceAmount,
      paceDiffPct: pctOf(paceAmount, prevCumAmountFull),
    },
  };
}

/**
 * 多指数面板：把一批指数的分时数据汇总成「一行一个指数」的对比表数据
 *
 * 一次请求返回 9 个指数 + 沪深两市合计，页面表格据此同刻横比。
 * 每行都复用 compareIntradayVolumes() 的 summary，保证与下方主图同一套口径
 * （同期 = 该指数自己最后一个已走分钟；外推 = 按该指数昨日同期占全天比例）。
 *
 * @param {Array<{key:string,label?:string,name?:string,days?:Array|null,error?:string|null,partial?:boolean}>} items
 *   api/trends.js 的 getIndexTrendsBatch() 返回值
 * @returns {{
 *   rows: Array<object>, lastTime: string|null, todayDate: string|null,
 *   prevDate: string|null, minutes: number|null, failed: Array<object>
 * }}
 *   rows 每项：
 *     key / label / aggregate / error / partial
 *     summary          = compareIntradayVolumes().summary（无数据时 null）
 *     volume / amount  = summary 里对应口径的 { todayCum, diffPct, pace }
 *     amountShare      = 该指数同期成交额 / 沪深两市合计同期成交额（可 >1，因各指数成分重叠；仅作参考）
 *     volumeBar        = 该指数同期成交量 / 各行最大成交量（0—1，纯视觉纵横比）
 *     amountBar        = 同上，成交额口径
 */
export function summarizeMultiIndex(items) {
  const list = Array.isArray(items) ? items : [];

  const rows = list.map((item) => {
    if (!item || !item.days || !item.days.length) {
      return {
        key: item?.key || '',
        label: item?.label || item?.name || '—',
        aggregate: Boolean(item?.aggregate),
        error: item?.error || '无数据',
        partial: Boolean(item?.partial),
        summary: null,
        volume: null,
        amount: null,
        /** 涨跌幅口径：{ lastPrice, baseClose, changePct, baseDate }，无数据时全 null */
        price: null,
        amountShare: null,
      };
    }
    const compared = compareIntradayVolumes(item.days);
    const summary = compared.summary;
    return {
      key: item.key,
      label: item.label || item.name || item.key,
      /** 合计行（沪深两市）：由多个分项逐分钟求和，展示上单独标记 */
      aggregate: Boolean(item.aggregate),
      error: null,
      partial: Boolean(item.partial),
      summary,
      // 直接引用 summary 的子对象（不裁剪字段）：表格要用 prevCumSame / paceDiffPct / diff 等
      volume: summary ? summary.volume : null,
      amount: summary ? summary.amount : null,
      // 涨跌幅：今日最后分时价 vs 前一日最后分时价（与「今日/昨日」同源，见 priceSnapshot）
      price: compared.price || null,
      amountShare: null,
    };
  });

  // 占比与条形基准只在「有数据」的行之间做；失败行的展示顺序由页面自己决定
  const valid = rows.filter((r) => r.amount && Number.isFinite(r.amount.todayCum) && r.amount.todayCum > 0);

  /**
   * 占比口径：只对「沪深两市合计」这一行有分母才成立。
   * 各指数之间互相重叠（沪深300 的成分同时计入上证 / 深证），
   * 拿「全体求和」当分母会把同一笔成交重复计入，得出 100% 以上的假占比，故不采用。
   */
  const allRow = rows.find((r) => r.aggregate && r.summary);
  const allAmount = allRow?.amount?.todayCum;
  rows.forEach((row) => {
    // 注意用 > 0 而非 != null：某些指数（如腾讯口径的北证50）不返回成交额，
    // 其 todayCum 是 0 而非 null，用 != null 会算出 0.0% 的假占比
    row.amountShare = allAmount > 0 && (row.amount?.todayCum ?? 0) > 0 && !row.aggregate
      ? row.amount.todayCum / allAmount
      : null;
  });

  /** 条形图基准：取所有有效行里的最大值（通常就是沪深两市合计），只用于视觉纵横比，不含占比含义 */
  const maxVolume = valid.reduce((m, r) => Math.max(m, r.volume?.todayCum ?? 0), 0);
  const maxAmount = valid.reduce((m, r) => Math.max(m, r.amount?.todayCum ?? 0), 0);
  rows.forEach((row) => {
    row.volumeBar = maxVolume > 0 && (row.volume?.todayCum ?? 0) > 0 ? row.volume.todayCum / maxVolume : null;
    row.amountBar = maxAmount > 0 && (row.amount?.todayCum ?? 0) > 0 ? row.amount.todayCum / maxAmount : null;
  });

  const first = rows.find((r) => r.summary);
  const lastTimes = rows.map((r) => r.summary?.lastTime).filter(Boolean);

  return {
    rows,
    /** 各指数最后一个已走分钟（正常交易日彼此相同；停牌/数据滞后时会不同） */
    lastTime: lastTimes.length ? lastTimes[0] : null,
    lastTimes,
    todayDate: first?.summary?.todayDate || null,
    prevDate: first?.summary?.prevDate || null,
    minutes: first?.summary?.todayMinutes ?? null,
    failed: rows.filter((r) => !r.summary).map((r) => ({ key: r.key, label: r.label, error: r.error })),
  };
}

/**
 * 分时「量能节奏」描述：把今日累计曲线与昨日同时点曲线相比，给出偏放量 / 偏缩量判断
 * （纯文本结论，供页面提示条使用；不给投资建议，只描述数据）
 */
export function describePace(summary) {
  if (!summary || summary.volume.diffPct == null) return null;
  const pct = summary.volume.diffPct;
  const abs = Math.abs(pct);
  if (abs < 3) return '与前一日同刻基本持平';
  return pct > 0
    ? `较前一日同刻放量 ${pct.toFixed(1)}%`
    : `较前一日同刻缩量 ${abs.toFixed(1)}%`;
}

export default {
  compareIntradayVolumes,
  pickLatestTwoDays,
  summarizeMultiIndex,
  describePace,
};
