/**
 * 「国家队」ETF 持仓跟踪表
 *
 * 展示 14 只样本（2025Q4 中央汇金相关主体合计持仓 >50%）的：
 *   披露持有份额 / 合计占比 / 隐含市值 → 最新总份额与环比 → 倒挂提示。
 *
 * 全部派生字段来自 `tools/nationalTeam.js` 的 deriveEtfMetrics()，本组件只做展示与排序。
 */
import { useMemo, useState } from 'react';

/** 亿份 / 亿元，保留 1 位小数，带符号 */
function fmtYi(v, digits = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(digits);
}

function fmtSigned(v, digits = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;
}

function fmtPct(v, digits = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return `${Number(v).toFixed(digits)}%`;
}

/** 表头定义：key 对应 deriveEtfMetrics 的字段；sortable 的列可点表头排序 */
const COLUMNS = [
  { key: 'rank', label: '#', width: 36, align: 'right' },
  { key: 'name', label: 'ETF / 跟踪指数', width: 200, align: 'left' },
  { key: 'holdShare', label: '披露持有(亿份)', width: 108, sortable: true },
  { key: 'holdRatio', label: '披露占比', width: 76, sortable: true },
  { key: 'holdValue', label: '披露市值(亿元)', width: 108, sortable: true },
  { key: 'currentShare', label: '当前份额', width: 96, sortable: true },
  { key: 'currentRatio', label: '当前占比', width: 84, sortable: true },
  { key: 'sinceDiff', label: '9/30以来(亿份)', width: 108, sortable: true },
  { key: 'sincePct', label: '9/30以来%', width: 88, sortable: true },
  { key: 'signal', label: '状态', width: 108, align: 'left' },
];

/** 排序取值：把派生字段摊平成可比较数字 */
function sortValue(row, key) {
  switch (key) {
    case 'currentShare': return row.currentShare ?? null;
    case 'holdValue': return row.holdValue;
    case 'sinceDiff': return row.since?.diff ?? null;
    case 'sincePct': return row.since?.pct ?? null;
    default: return row[key];
  }
}

export default function NationalTeamTable({ metrics, loading }) {
  const [sortKey, setSortKey] = useState('holdValue');
  const [sortDesc, setSortDesc] = useState(true);

  const rows = useMemo(() => {
    if (!Array.isArray(metrics)) return [];
    const list = [...metrics];
    list.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      // 空值一律沉底，不参与方向反转
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortDesc ? bv - av : av - bv;
    });
    return list;
  }, [metrics, sortKey, sortDesc]);

  const onSort = (col) => {
    if (!col.sortable) return;
    if (col.key === sortKey) setSortDesc((d) => !d);
    else {
      setSortKey(col.key);
      setSortDesc(true);
    }
  };

  return (
    <div className="panel-scroll">
      <table className="panel-table etf-table">
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th
                key={c.key}
                className={`col-${c.key} ${c.align === 'left' ? 'col-name' : ''} ${c.sortable ? 'is-sortable' : ''}`}
                style={{ width: c.width }}
                onClick={() => onSort(c)}
              >
                {c.label}
                {c.sortable && c.key === sortKey ? <span className="sort-arrow">{sortDesc ? ' ▾' : ' ▴'}</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.code} className={row.inverted ? 'is-warn' : ''}>
              <td className="col-rank">{i + 1}</td>
              <td className="col-name">
                <div className="etf-name">{row.name}</div>
                <div className="etf-sub">
                  <span className="etf-code">{row.code}</span>
                  <span className="etf-index">{row.index}</span>
                  {row.error ? <span className="panel-err">取数失败：{row.error}</span> : null}
                </div>
              </td>
              <td className="strong">{fmtYi(row.holdShare)}</td>
              <td className="col-pct">{fmtPct(row.holdRatio)}</td>
              <td>{fmtYi(row.holdValue, 0)}</td>
              <td>{fmtYi(row.currentShare)}</td>
              <td className="col-pct">
                {/* 占比 = 披露持有 ÷ 当前总份额。倒挂（含 1% 容差）时数字已无意义，交给状态列；
                    未倒挂但数学上略超 100%（容差内，如 144.07/143.90）显示 ≈100%，
                    避免出现「>100% 却标持有中」的自相矛盾 */}
                {row.currentRatio == null
                  ? '—'
                  : row.inverted
                    ? '>100%'
                    : row.currentRatio >= 99.5 ? '≈100%' : fmtPct(row.currentRatio, 1)}
              </td>
              <td className={row.since?.diff > 0 ? 'up' : row.since?.diff < 0 ? 'down' : ''}>
                {fmtSigned(row.since?.diff)}
                {row.since && row.basis === 'two-point'
                  ? <span className="etf-muted" title="深市 ETF：上交所无逐日快照，起点用 9/30 报告期份额、终点用当前份额"> ·2点</span>
                  : null}
              </td>
              <td className={row.since?.pct > 0 ? 'up' : row.since?.pct < 0 ? 'down' : ''}>
                {row.since?.pct == null ? '—' : `${row.since.pct > 0 ? '+' : ''}${row.since.pct.toFixed(1)}%`}
              </td>
              <td className="col-signal">
                {row.inverted
                  ? (
                    <span
                      className="panel-tag warn"
                      title={`2025-12-31 披露持有 ${fmtYi(row.holdShare)} 亿份，已超过当前总份额 ${fmtYi(row.currentShare)} 亿份 → 期间至少卖出 ${fmtYi(row.invertedGap)} 亿份`}
                    >
                      已减持≥{fmtYi(row.invertedGap, 0)}
                    </span>
                  )
                  : row.currentShare ? <span className="panel-tag">持有中</span> : <span className="etf-muted">{loading ? '加载中' : '无数据'}</span>}
              </td>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr><td className="panel-empty" colSpan={COLUMNS.length}>{loading ? '数据加载中…' : '暂无数据'}</td></tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
