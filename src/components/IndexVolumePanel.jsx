import { useMemo } from 'react';
import { fmtPct } from '../utils/format.js';

/** 成交量（手）→ 万手 / 亿手（与主图 VolumeTrendChart 同一档位，便于对照） */
function fmtVol(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}亿手`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(0)}万手`;
  return `${n.toFixed(0)}手`;
}

/** 成交额（元）→ 亿元 */
function fmtAmt(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(0)}万`;
  return `${n.toFixed(0)}元`;
}

const signed = (v, fmt) => {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return `${v > 0 ? '+' : ''}${fmt(v)}`;
};

/** 横条：宽度即该行相对最大值的比例，颜色随「同期差」涨跌，一眼看出谁在放量 */
function Bar({ ratio, diffPct }) {
  if (ratio == null || !Number.isFinite(ratio)) return <span className="panel-bar-empty">—</span>;
  const pct = Math.max(2, Math.min(100, ratio * 100));
  const tone = diffPct == null ? 'flat' : diffPct >= 0 ? 'up' : 'down';
  return (
    <span className="panel-bar">
      <span className={`panel-bar-fill ${tone}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

/**
 * 多指数分时量能面板：一行一个指数，同刻横比「今日同期未来」与「较昨日同刻」。
 *
 * 数据来自 tools/volumeCompare.js 的 summarizeMultiIndex()，与下方主图同口径。
 *
 * @param {object} props
 * @param {object|null} props.panel summarizeMultiIndex() 的返回值
 * @param {'volume'|'amount'} props.metric 当前指标，决定表格主列与条形的口径
 * @param {string} props.indexKey 当前主图指数（该行高亮标记）
 * @param {(key:string)=>void} props.onSelect 点击行切换主图指数
 * @param {boolean} props.loading 首次加载 / 刷新中
 */
/** 置顶的指数顺序（按用户指定的优先级）：其余指数保持原顺序排在后面 */
const PINNED_KEYS = ['all', 'sz50', 'hs300', 'kc50', 'kczz', 'cyb'];

/**
 * 排序规则：
 *  1. 当前指标下**没有数据**的行沉底（如北证50 不返回成交额，在成交额视图里整行是 —，
 *     排在中间只会占位而无信息量）；
 *  2. PINNED_KEYS 里的指数按指定顺序置顶（沪深两市 → 上证50 → 沪深300 → 科创50 → 科创综指 → 创业板），
 *     这个顺序**不随量级变化**，作为固定观察位；
 *  3. 其余指数保持 fetch 时的原始顺序（即 api/trends.js 的 PANEL_INDEX_KEYS 顺序）跟在后面。
 *
 * @param {Array} list 面板行
 * @param {'volume'|'amount'} metric 当前指标，决定「是否有数据」的判定口径
 */
function orderRows(list, metric) {
  const primary = metric === 'volume' ? 'volume' : 'amount';
  const hasMetric = (row) => Boolean(row.summary) && (row[primary]?.todayCum ?? 0) > 0;
  const pinnedIndex = (key) => {
    const i = PINNED_KEYS.indexOf(key);
    return i === -1 ? PINNED_KEYS.length : i;
  };
  return [...list].sort((a, b) => {
    const aEmpty = !hasMetric(a);
    const bEmpty = !hasMetric(b);
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;      // 当前指标无数据的行沉底
    const ap = pinnedIndex(a.key);
    const bp = pinnedIndex(b.key);
    if (ap !== bp) return ap - bp;                      // 置顶组按指定顺序
    if (ap < PINNED_KEYS.length) return 0;              // 置顶组内部已由索引定序
    return 0;                                            // 其余保持原顺序（sort 稳定）
  });
}

export default function IndexVolumePanel({ panel, metric, indexKey, onSelect, loading }) {
  const isVolume = metric === 'volume';
  const fmt = isVolume ? fmtVol : fmtAmt;
  const barKey = isVolume ? 'volumeBar' : 'amountBar';

  // 行序固定（置顶 + 原始顺序），不随指标切换或量级重排——表格是固定的观察位，不是排行榜
  const rows = useMemo(() => orderRows(panel?.rows || [], metric), [panel, metric]);

  /**
   * 序号列 = 按「当前指标的同期量/额」降序的真实名次（与行位置无关）。
   * 行序固定后，序号不能再取行下标，否则最顶上那行永远是 1，与体量无关、纯属误导。
   */
  const rankOf = useMemo(() => {
    const key = isVolume ? 'volume' : 'amount';
    const valid = rows.filter((r) => r.summary && (r[key]?.todayCum ?? 0) > 0);
    const sorted = [...valid].sort((a, b) => b[key].todayCum - a[key].todayCum);
    return new Map(sorted.map((r, i) => [r.key, i + 1]));
  }, [rows, isVolume]);

  const lastTime = panel?.lastTime;
  const partialRows = rows.filter((r) => r.partial);

  return (
    <section className="chart-card panel-card">
      <div className="panel-head">
        <div>
          <h2>各指数分时量能同刻对比</h2>
          <p className="panel-sub">
            {lastTime
              ? `同一时点 ${lastTime} ｜ 今日已走 ${panel.minutes} 分钟 ｜ 对比基准 ${panel.prevDate || '—'}`
              : '等待分时数据…'}
            {loading && <span className="panel-loading">　·　刷新中…</span>}
          </p>
        </div>
        <span className="panel-hint">点击任一行可切换下方主图</span>
      </div>

      <div className="panel-scroll">
        <table className="panel-table">
          <thead>
            <tr>
              <th className="col-rank">#</th>
              <th className="col-name">指数</th>
              <th className="col-pct">涨跌幅</th>
              <th className="col-num">同期差</th>
              <th className="col-bar">{isVolume ? '量能占比' : '额能占比'}</th>
              <th className="col-num col-pace">{isVolume ? '推算全天量' : '推算全天额'}</th>
              <th className="col-num">全天节奏</th>
              <th className="col-num">占两市</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const stat = row.summary ? (isVolume ? row.volume : row.amount) : null;
              const active = row.key === indexKey;
              const tone = stat?.diffPct == null ? '' : stat.diffPct >= 0 ? 'up' : 'down';
              const changePct = row.price?.changePct;
              return (
                <tr
                  key={row.key}
                  className={`${active ? 'is-active' : ''} ${row.summary ? '' : 'is-error'}`}
                  onClick={() => row.summary && onSelect(row.key)}
                  title={row.summary ? `切换到${row.label}主图` : row.error}
                >
                  {/* 序号跟着当前排序走（按当前指标同期量/额降序），失败行排在末尾不给号 */}
                  <td className="col-rank">{rankOf.get(row.key) ?? '—'}</td>
                  <td className="col-name">
                    <span className={`panel-dot ${tone}`} />
                    {row.label}
                    {row.aggregate && <em className="panel-tag">合计</em>}
                    {row.partial && <em className="panel-tag warn">分项缺失</em>}
                    {/* 有分时数据、但当前指标缺失（如北证50 无成交额）：说明为何整行是 — */}
                    {!stat && row.summary && (
                      <em className="panel-tag warn">{isVolume ? '无成交量' : '无成交额'}</em>
                    )}
                  </td>
                  {/* 涨跌幅：今日最新分时价 vs 前一日收盘价；合计行（两市合成）无单一价格，显示 — */}
                  <td className={`col-pct ${changePct > 0 ? 'up' : changePct < 0 ? 'down' : ''}`}>
                    {row.aggregate || changePct == null ? '—' : fmtPct(changePct, 2)}
                  </td>
                  <td className={`col-num ${stat?.diffPct > 0 ? 'up' : stat?.diffPct < 0 ? 'down' : ''}`}>
                    {stat?.diffPct == null ? '—' : `${signed(stat.diffPct, (v) => `${v.toFixed(1)}%`)}`}
                  </td>
                  <td className="col-bar">
                    <Bar ratio={stat ? row[barKey] : null} diffPct={stat?.diffPct} />
                  </td>
                  <td className="col-num col-pace">{stat ? fmt(stat.pace) : '—'}</td>
                  <td className={`col-num ${stat?.paceDiffPct > 0 ? 'up' : stat?.paceDiffPct < 0 ? 'down' : ''}`}>
                    {stat?.paceDiffPct == null ? '—' : fmtPct(stat.paceDiffPct, 1)}
                  </td>
                  <td className="col-num muted">
                    {row.amountShare == null ? '—' : `${(row.amountShare * 100).toFixed(1)}%`}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td className="panel-empty" colSpan={8}>暂无分时数据</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="panel-foot">
        <span>
          同期差 = 今日此刻累计 ÷ 昨日同一分钟累计 − 1；涨跌幅 = 最新分时价 ÷ 前一日收盘价 − 1；
          量能占比 = 该指数今日同期量 ÷ 各指数中最大者（切换成交额时为额口径）；
          推算全天 = 按昨日「同刻占全天比例」外推；「占两市」分母为沪深两市合计，各指数成分互相重叠，占比之和不为 100%。
        </span>
        {partialRows.length > 0 && (
          <span className="panel-warn">
            {partialRows.map((r) => r.label).join('、')} 分项未取全，合计口径不完整
          </span>
        )}
      </div>
    </section>
  );
}
