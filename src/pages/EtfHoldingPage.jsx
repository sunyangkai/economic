import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NationalTeamTable from '../components/NationalTeamTable.jsx';
import ShareTrendChart from '../components/ShareTrendChart.jsx';
import SinceChart from '../components/SinceChart.jsx';
import GroupChart from '../components/GroupChart.jsx';
import {
  HOLDING_ASOF,
  NATIONAL_TEAM_HOLDINGS,
  getEtfLiveShares,
  getEtfShareHistories,
} from '../../api/nationalTeam.js';
import {
  SHARE_SINCE,
  SHARE_START,
  canJudgeInversion,
  deriveEtfMetrics,
  pivotShares,
  summarizePortfolio,
  groupByTrackedIndex,
  summarizeShareChange,
  summarizeTwoPoint,
  withLiveShareRow,
} from '../../tools/nationalTeam.js';
import { CACHE_TTL_HOURS, syncShareHistories } from '../utils/nationalTeamSync.js';
import { calendarDays, syncShareSeries } from '../utils/shareSeriesSync.js';

/**
 * 国家队 ETF 持仓跟踪
 *
 * 固定样本：2025Q4 中央汇金相关主体合计持有比例 >50% 的 14 只 ETF。
 * 数据：披露持仓（NIFD 表 12，静态常量）+ 各报告期份额（天天基金，经 devServer `/em-fund` 代理）。
 *
 * 页面回答三个问题：
 *   1. 国家队在这 14 只里压了多少钱（披露持有份额 → 隐含市值）；
 *   2. 披露期之后，这些 ETF 的总份额是净申购还是净赎回（份额环比 / 透视表）；
 *   3. 有没有「倒挂」——披露持仓 > 最新总份额，说明期间已被场内卖出。
 */

/** 亿份 / 亿元展示 */
const fmtYi = (v, digits = 1) => (
  v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(digits)
);

const signedYi = (v, digits = 1) => (
  v == null || !Number.isFinite(Number(v)) ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(digits)}`
);

/** 报告期 2026-09-30 → 2026Q3 */
function toQuarter(date) {
  if (!date) return '—';
  const [y, m] = date.split('-');
  const q = Math.floor((Number(m) - 1) / 3) + 1;
  return `${y}Q${q}`;
}

export default function EtfHoldingPage() {
  const [histories, setHistories] = useState(null);
  const [liveShares, setLiveShares] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState('');
  /** 增量同步状态：本次联网了几只、命中缓存几只、历史数据截至哪个报告期 */
  const [sync, setSync] = useState(null);
  /** 联网拉历史的进度（已处理 / 待拉只数） */
  const [progress, setProgress] = useState(null);
  /** 9/30 以来逐日序列：{ code: [{date, share}] }（沪市逐日，深市两点） */
  const [seriesMap, setSeriesMap] = useState(null);
  const [seriesInfo, setSeriesInfo] = useState(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  /** 透视表口径：看「总份额」还是按指数看；当前只做总份额 */
  const [showAllDates, setShowAllDates] = useState(false);
  const requestSeq = useRef(0);

  const items = useMemo(
    () => NATIONAL_TEAM_HOLDINGS.map((it) => ({ ...it, holdingAsOf: HOLDING_ASOF })),
    [],
  );

  const load = useCallback(async (options = {}) => {
    const { force = false } = options;
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoading(true);
    setError('');
    setProgress(null);
    try {
      // ① 实时份额（新浪，一次批量）——主口径，先拿
      const live = await getEtfLiveShares(items).catch((e) => ({ __error: e.message }));
      if (seq !== requestSeq.current) return;
      if (live.__error) throw new Error(live.__error);
      setLiveShares(live);
      setLastUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }));

      // ② 历史份额——先读 IndexedDB 缓存立刻出图，再只对「缺失 / 过期」的做增量更新
      const result = await syncShareHistories(items, {
        force,
        onProgress: (done, total) => {
          if (seq === requestSeq.current) setProgress({ done, total });
        },
      });
      if (seq !== requestSeq.current) return;

      setHistories(result.histories);
      setSync({
        fetched: result.fetched,
        failed: result.failed,
        fromCache: result.fromCache,
        summary: result.summary,
        expectedDate: result.expectedDate,
      });

      const failedCodes = Object.keys(result.failed);
      if (failedCodes.length && failedCodes.length === items.length) {
        setError('历史份额全部拉取失败：请确认 `npm run dev` 已启动（代理 /em-fund）');
      } else if (failedCodes.length) {
        setError(`部分历史份额更新失败：${failedCodes.join('、')}（其余来自本地缓存，不受影响）`);
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err.message || '数据加载失败');
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setProgress(null);
      }
    }
  }, [items]);

  useEffect(() => { load(); }, [load]);

  /**
   * 9/30 以来的逐日份额。与「报告期历史」分开加载：
   * 沪市要逐日打上交所（首次约 20 秒），不能挡住首屏；深市 4 只只给两点。
   */
  const loadSeries = useCallback(async (options = {}) => {
    const { force = false } = options;
    setSeriesLoading(true);
    try {
      // 候选日按自然日生成（跳过周末），非交易日由上交所返回空数组识别 ——
      // 不依赖 K 线接口求交易日历：那接口在 headless / 风控下会整体不可用
      const today = new Date().toISOString().slice(0, 10);
      const days = calendarDays(SHARE_SINCE, today);
      const result = await syncShareSeries(items, days, { force });
      setSeriesMap(result.series);
      setSeriesInfo({
        shCount: result.shCodes.length,
        szCount: result.szCodes.length,
        fetchedDays: result.fetchedDays,
        cachedDays: result.cachedDays,
        failedDays: result.failedDays,
        lastTradingDay: result.lastTradingDay,
      });
    } catch (err) {
      setError((prev) => prev || `逐日份额加载失败：${err.message}`);
    } finally {
      setSeriesLoading(false);
    }
  }, [items]);

  useEffect(() => { loadSeries(); }, [loadSeries]);

  const metrics = useMemo(() => {
    // 实时份额到手即可出表；历史份额可以稍后到（或失败），只影响环比列
    if (!liveShares) return null;
    return items.map((item) => {
      const entry = histories?.[item.code] || {};
      const m = deriveEtfMetrics(item, entry.rows, {
        liveShare: liveShares[item.code]?.currentShare ?? null,
      });
      return { ...m, error: entry.error };
    });
  }, [histories, liveShares, items]);

  const portfolio = useMemo(() => (metrics ? summarizePortfolio(metrics) : null), [metrics]);

  const pivot = useMemo(() => {
    if (!histories || Object.keys(histories).length === 0) return null;
    const pv = pivotShares(histories, items);
    if (!pv.rows.length) return null;
    // 最前面插入「今日（实时）」：报告期份额最晚只到最近季末，今日实时值才能反映最新情况
    return { ...pv, rows: withLiveShareRow(pv.rows, liveShares, items) };
  }, [histories, items, liveShares]);

  // 倒挂判断需要「比较基准晚于披露期」：实时口径用今天，报告期口径用最新报告期
  const basisDate = portfolio?.basis === 'live'
    ? new Date().toISOString().slice(0, 10)
    : portfolio?.asOf;
  const inversionValid = canJudgeInversion(HOLDING_ASOF, basisDate);

  const cards = useMemo(() => {
    if (!portfolio) return [];
    return [
      {
        label: '披露持有市值（14 只）',
        value: portfolio.holdValue == null ? '—' : `${fmtYi(portfolio.holdValue, 0)} 亿`,
        note: `披露份额 ${fmtYi(portfolio.holdShare, 0)} 亿份 × 披露期净值`,
        color: 'var(--c-accent)',
      },
      {
        label: '当前 14 只合计份额',
        value: portfolio.share == null ? '—' : `${fmtYi(portfolio.share, 0)} 亿份`,
        note: portfolio.basis === 'live'
          ? '新浪基金信息（盘中随申赎变化）'
          : `${toQuarter(portfolio.asOf)} 报告期口径`,
        color: 'var(--c-text)',
      },
      {
        label: `${toQuarter(portfolio.asOf)} 份额环比`,
        value: portfolio.shareDiff == null ? '—' : `${signedYi(portfolio.shareDiff, 0)} 亿份`,
        note: portfolio.sharePct == null
          ? '覆盖不全，不给组合环比'
          : `${signedYi(portfolio.sharePct, 1)}%（vs 上期，报告期口径）`,
        color: portfolio.shareDiff == null
          ? 'var(--c-text-2)'
          : portfolio.shareDiff >= 0 ? 'var(--c-up)' : 'var(--c-down)',
      },
      {
        label: '披露后已减持',
        value: `${portfolio.invertedCount} 只`,
        note: inversionValid ? '披露份额 > 当前总份额（含 1% 容差）' : '数据滞后，暂不判断',
        color: portfolio.invertedCount > 0 ? 'var(--c-up)' : 'var(--c-text)',
      },
    ];
  }, [portfolio, inversionValid]);

  /**
   * 9/30 → 今天 的份额变化（逐只）。
   *
   * 沪市：用逐日序列（上交所），终点统一取新浪实时份额，避免与「当前份额」列不一致；
   * 深市 159xxx：只有两点 —— 起点取新浪的最新报告期份额（= 2026-09-30），终点取当前份额。
   */
  const sinceRows = useMemo(() => {
    if (!seriesMap || !liveShares) return null;
    return items.map((item) => {
      const live = liveShares[item.code];
      const nowShare = live?.currentShare ?? null;
      const series = seriesMap[item.code];
      // 起点优先用「报告期份额」而不是当天上交所快照：季报口径与份额透视表一致，
      // 两者可能有 0.3% 级别的小差（实测 510310：上交所 119.88 vs 季报 120.32 亿份）
      const reported = live?.reportShare ?? null;
      const pruned = series && series.length
        ? [
          // 用季报值替换 / 补上 9/30 这一点，保证「9/30以来」与「Q3 报告期」是两个自洽的口径
          ...(Number.isFinite(reported)
            ? [{ date: SHARE_SINCE, share: reported }]
            : []),
          ...series.filter((p) => p.date !== SHARE_SINCE),
        ].sort((a, b) => (a.date < b.date ? -1 : 1))
        : series;
      let summary = pruned && pruned.length
        ? summarizeShareChange(pruned, nowShare)
        : null;
      let basis = 'daily';
      if (!summary) {
        // 深市退化：起点 = 报告期份额（9/30），终点 = 当前份额
        const startShare = live?.reportShare ?? null;
        summary = summarizeTwoPoint(SHARE_SINCE, startShare, 'now', nowShare);
        basis = 'two-point';
      }
      // 同时给 `since`（表格排序 / 渲染用）与 `summary`（区块内使用）两个名字，避免调用方各自记一套
      return summary
        ? { ...item, since: summary, summary, basis }
        : { ...item, since: null, summary: null, basis: null };
    });
  }, [seriesMap, liveShares, items]);

  /** 组合口径：只对「有完整数据」的样本求和，并标明覆盖只数 */
  const sinceTotal = useMemo(() => {
    if (!sinceRows) return null;
    const ok = sinceRows.filter((r) => r.summary);
    if (ok.length === 0) return null;
    const start = ok.reduce((a, r) => a + r.summary.startShare, 0);
    const end = ok.reduce((a, r) => a + r.summary.endShare, 0);
    return {
      start,
      end,
      diff: end - start,
      pct: start ? ((end - start) / start) * 100 : null,
      covered: ok.length,
      total: sinceRows.length,
      dailyCount: ok.filter((r) => r.basis === 'daily').length,
    };
  }, [sinceRows]);

  /** 分品种图的纵轴是否用对数刻度（组内差距悬殊时开启，否则小值会被压平） */
  const [logAxis, setLogAxis] = useState(true);

  /** 按跟踪指数分组（沪深300 / 中证1000 / 中证500 / 上证50 / 创业板指 / 上证180 / 180金融） */
  const groups = useMemo(() => {
    if (!sinceRows) return null;
    const g = groupByTrackedIndex(sinceRows);
    return g.length ? g : null;
  }, [sinceRows]);

  const shownDates = useMemo(() => {
    if (!pivot) return [];
    return showAllDates ? pivot.rows : pivot.rows.slice(0, 8);
  }, [pivot, showAllDates]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>国家队 ETF 持仓跟踪</h1>
        <span className="app-header-note">
          样本：2025Q4 中央汇金相关主体合计持有 &gt;50% 的 14 只 ETF ｜ 当前份额：新浪财经，历史份额：天天基金 ｜ 披露持仓：NIFD 表 12
        </span>
      </header>

      <form className="toolbar toolbar-lead" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? '同步中…' : '刷新'}
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={loading}
          onClick={() => load({ force: true })}
          title="忽略本地缓存，重新拉取全部 14 只的历史份额（平时不需要）"
        >
          强制全量
        </button>
        <span className="toolbar-note">
          {lastUpdated ? `实时份额更新于 ${lastUpdated}` : '尚未取数'}
          {progress ? `　·　历史份额 ${progress.done}/${progress.total}` : ''}
          {sync && !progress ? (
            sync.fetched.length
              ? `　·　增量更新 ${sync.fetched.length} 只，缓存命中 ${sync.fromCache} 只`
              : `　·　全部命中本地缓存（${sync.fromCache} 只），未联网`
          ) : ''}
          {sync?.summary?.newestDate ? `　·　历史份额截至 ${sync.summary.newestDate}` : ''}
        </span>
      </form>

      {error && <div className="alert">{error}</div>}

      {portfolio && (
        <div className="stat-cards">
          {cards.map((c) => (
            <div key={c.label} className="stat-card">
              <div className="stat-label">{c.label}</div>
              <div className="stat-value" style={{ color: c.color }}>{c.value}</div>
              <div className="stat-note">{c.note}</div>
            </div>
          ))}
        </div>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2>14 只样本明细</h2>
          <span className="panel-sub">
            披露口径为 {HOLDING_ASOF} 定期报告；当前份额为新浪实时口径，季环比为天天基金报告期口径
          </span>
        </div>
        {metrics ? (
          <NationalTeamTable
            metrics={metrics.map((m) => {
              const row = sinceRows?.find((r) => r.code === m.code);
              return { ...m, since: row?.since ?? null, basis: row?.basis ?? null };
            })}
            loading={loading}
          />
        ) : (
          <div className="panel-empty">{loading ? '数据加载中…' : '暂无数据'}</div>
        )}
        <div className="panel-foot">
          <span>
            当前总份额来自新浪财经基金信息（万份 → 亿份，与上交所披露口径核对一致），盘中随申赎变化；
            季环比与走势图来自天天基金报告期份额（季度口径），两者不可混用。
            历史份额首次拉取后存入浏览器 IndexedDB，之后只增量更新「缺报告期或超过 {CACHE_TTL_HOURS} 小时」的基金。
            倒挂 = 披露持有份额 &gt; 当前总份额（留 1% 容差），说明披露期后汇金已通过场内卖出减持；
            只能得到「至少卖了多少」的下界，实际剩余持仓无法从公开数据精确得到。
          </span>
        </div>
      </section>

      {sinceTotal && (
        <section className="panel-card">
          <div className="panel-head">
            <h2>{SHARE_SINCE} 以来份额变化</h2>
            <span className="panel-sub">
              沪市 10 只取上交所逐日快照；深市 4 只（159xxx）上交所无数据，只给「9/30 报告期 → 今日」两点
            </span>
          </div>

          <div className="since-banner">
            <div className="since-nums">
              <span className="since-num">{fmtYi(sinceTotal.start, 0)}</span>
              <span className="since-arrow">→</span>
              <span className="since-num">{fmtYi(sinceTotal.end, 0)}</span>
              <span className="since-unit">亿份</span>
              <span className={`since-delta ${sinceTotal.diff >= 0 ? 'up' : 'down'}`}>
                {signedYi(sinceTotal.diff, 0)} 亿份（{signedYi(sinceTotal.pct, 1)}%）
              </span>
            </div>
            <div className="since-note">
              覆盖 {sinceTotal.covered}/{sinceTotal.total} 只（其中 {sinceTotal.dailyCount} 只为逐日口径）
              {seriesInfo ? `　·　逐日 ${seriesInfo.fetchedDays ? `补 ${seriesInfo.fetchedDays} 天` : '全部命中缓存'}` : ''}
              {seriesInfo?.failedDays?.length ? `　·　${seriesInfo.failedDays.length} 天取数失败` : ''}
            </div>
          </div>

          <div className="chart-card">
            {seriesMap ? (
              <SinceChart rows={sinceRows} />
            ) : (
              <div className="empty">{seriesLoading ? `逐日份额加载中…` : '暂无数据'}</div>
            )}
          </div>

          <div className="panel-foot">
            <span>
              起点 {SHARE_SINCE} 是样本披露期之后的第一份季报（也是最后一次能看到汇金持仓的时点）；
              之后只能看总份额，看不到持有人结构。逐日序列首次拉取约 20 秒，之后同样走 IndexedDB 增量。
            </span>
          </div>
        </section>
      )}

      {groups && (
        <section className="panel-card">
          <div className="panel-head">
            <h2>分品种变化</h2>
            <span className="panel-sub">
              按跟踪指数分组，组内每只 ETF 单独一条线（相对 9/30 的变化）；实线 = 上交所逐日，虚线 = 深市两点
            </span>
            <div className="segmented group-axis-toggle">
              <button
                type="button"
                className={logAxis ? 'seg active' : 'seg'}
                onClick={() => setLogAxis(true)}
                title="组内差距悬殊时（如中证1000 从 +3.6% 到 +374.9%）用对数刻度，小值也看得见"
              >
                对数
              </button>
              <button
                type="button"
                className={!logAxis ? 'seg active' : 'seg'}
                onClick={() => setLogAxis(false)}
              >
                线性
              </button>
            </div>
          </div>

          <div className="group-grid">
            {groups.map((g) => (
              <div key={g.index} className="group-card">
                <div className="group-head">
                  <div className="group-title">
                    {g.index}
                    <span className="group-count">{g.covered} 只</span>
                  </div>
                  <div className="group-stats">
                    <span className="group-num">
                      {fmtYi(g.start, 0)} → {fmtYi(g.end, 0)}
                      <span className="since-unit">亿份</span>
                    </span>
                    <span className={`since-delta small ${g.diff >= 0 ? 'up' : 'down'}`}>
                      {signedYi(g.diff, 0)}（{signedYi(g.pct, 1)}%）
                    </span>
                  </div>
                </div>

                <GroupChart
                  index={g.index}
                  members={g.members}
                  height={g.covered > 2 ? 190 : 170}
                  log={logAxis}
                />

                <table className="group-table">
                  <thead>
                    <tr>
                      <th>ETF</th>
                      <th>9/30</th>
                      <th>今日</th>
                      <th>变化</th>
                      <th>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.members
                      .slice()
                      .sort((a, b) => b.since.endShare - a.since.endShare)
                      .map((m) => (
                        <tr key={m.code}>
                          <td className="group-etf">
                            <span className="etf-name">{m.name.replace(/ETF/, '')}</span>
                            <span className="etf-code">{m.code}</span>
                            {m.basis === 'two-point' ? <span className="etf-muted"> ·2点</span> : null}
                          </td>
                          <td>{fmtYi(m.since.startShare)}</td>
                          <td>{fmtYi(m.since.endShare)}</td>
                          <td className={m.since.diff >= 0 ? 'up' : 'down'}>{signedYi(m.since.diff)}</td>
                          <td className={m.since.pct >= 0 ? 'up' : 'down'}>
                            {m.since.pct == null ? '—' : `${m.since.pct > 0 ? '+' : ''}${m.since.pct.toFixed(1)}%`}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>

          <div className="panel-foot">
            <span>
              品种小计 = 该跟踪指数下全部样本之和（按样本内实际取到的基金计，未含同类其它 ETF）。
              「今日」为实时份额，与季末报告期不是同一口径，仅用于观察方向与量级。
            </span>
          </div>
        </section>
      )}

      {pivot && (
        <section className="panel-card">
          <div className="panel-head">
            <h2>份额透视（亿份）</h2>
            <span className="panel-sub">
              首行为<span className="pivot-live-label">今日实时</span>（新浪，盘中随申赎变化），其下为报告期口径、倒序；
              空白 = 该期未披露，不补零。合计只在 14 只齐全的期数给出
            </span>
          </div>
          <div className="panel-scroll">
            <table className="panel-table pivot-table">
              <thead>
                <tr>
                  <th className="col-date">报告期</th>
                  {items.map((it) => (
                    <th key={it.code} className="col-etf" title={`${it.name}（${it.code}）`}>
                      {it.code}
                    </th>
                  ))}
                  <th className="col-total">合计</th>
                </tr>
              </thead>
              <tbody>
                {shownDates.map((row) => (
                  <tr
                    key={row.date}
                    className={`${row.complete ? '' : 'is-partial'} ${row.live ? 'is-live' : ''}`.trim()}
                  >
                    <td className="col-date">
                      {row.live ? (
                        <>
                          <span className="live-dot" />
                          今日（实时）
                        </>
                      ) : row.date}
                      {!row.complete && <span className="etf-muted">　{row.coverage}/{items.length}</span>}
                    </td>
                    {items.map((it) => (
                      <td key={it.code} className={row.live ? 'strong' : ''}>
                        {fmtYi(row.values[it.code])}
                      </td>
                    ))}
                    <td className={`col-total strong ${row.complete ? '' : 'etf-muted'}`}>
                      {row.complete ? fmtYi(row.total, 0) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pivot.rows.length > 8 && (
            <div className="panel-foot">
              <button type="button" className="btn-ghost" onClick={() => setShowAllDates((v) => !v)}>
                {showAllDates ? '收起' : `展开全部 ${pivot.rows.length} 期`}
              </button>
            </div>
          )}
        </section>
      )}

      <section className="panel-card">
        <div className="panel-head">
          <h2>组合份额走势</h2>
          <span className="panel-sub">14 只样本合计总份额（亿份）；{SHARE_START.slice(0,4)} 年起，只画全覆盖的报告期；末柱「今日」为实时口径</span>
        </div>
        <div className="chart-card">
          {pivot ? (
            <ShareTrendChart rows={pivot.rows} />
          ) : (
            <div className="empty">{loading ? '加载中…' : '暂无数据'}</div>
          )}
        </div>
      </section>

      <footer className="app-footer">
        <span>
          口径：披露持仓来自 2025 年四季度基金定期报告（NIFD 表 12 汇总），
          2026-05 起 ETF 中报年报不再强制披露前十大持有人，份额变化是此后唯一可高频跟踪的痕迹；
          份额环比同时受申赎与净值波动影响（此处只比份额，不受净值影响）。
        </span>
        <span>数据仅供研究参考，不构成投资建议</span>
      </footer>
    </div>
  );
}
