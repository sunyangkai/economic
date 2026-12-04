import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import KlineChart from '../components/KlineChart.jsx';
import Drawer from '../components/Drawer.jsx';
import IntradayChart from '../components/IntradayChart.jsx';
import { getKline, PERIODS, ADJUSTS, supportsAdjust, displayCode, getPeriod } from '../../api/kline.js';
import { getIntradayTrend } from '../../api/trends.js';
import { compareIntradayVolumes } from '../../tools/volumeCompare.js';
import { normalizeDailyOHLC, normalizeIntradayOverlay } from '../../tools/overlay.js';
import { fmtPrice, fmtPct, fmtVolume, fmtAmount, trendColor, normalizeInput } from '../utils/format.js';

const MA_OPTIONS = [5, 10, 20, 30, 60];
/**
 * 可叠加的指数品种（用于「叠加」抽屉）。
 * 归一化后画在主图 / 分时图上，口径见 tools/overlay.js。
 */
const OVERLAY_OPTIONS = [
  { key: 'hs300', label: '沪深300', code: 'sh000300', color: '#f5a623' },
  { key: 'cyb50', label: '创业板50', code: 'sz399673', color: '#5b9bf8' },
  { key: 'kc50', label: '科创50', code: 'sh000688', color: '#c07ff0' },
  { key: 'sz50', label: '上证50', code: 'sh000016', color: '#38b2ac' },
];

/**
 * 自选股清单（固定写入，收在「快捷」抽屉里）。
 * 代码已用腾讯快照逐个核对过名称，改动时请一并核对，避免点开是别的票。
 */
const WATCHLIST = [
  { code: '603259', label: '药明康德' },
  { code: '600031', label: '三一重工' },
  { code: '002415', label: '海康威视' },
  { code: '601318', label: '中国平安' },
  { code: '300760', label: '迈瑞医疗' },
  { code: '601888', label: '中国中免' },
  { code: '600809', label: '山西汾酒' },
  { code: '002594', label: '比亚迪' },
  { code: '002352', label: '顺丰控股' },
  { code: '300502', label: '新易盛' },
];
const COUNT_OPTIONS = [120, 250, 320, 500, 800];
/** 默认只勾选 20 日线；其余周期按需在均线按钮上叠加 */
const DEFAULT_MA = [20];
/** K 线样式：空心（默认，只描边）/ 实心（填充色块） */
const CANDLE_STYLES = [
  { key: 'hollow', label: '空心' },
  { key: 'solid', label: '实心' },
];
const STYLE_STORAGE_KEY = 'kline-web:candle-style';
const STORAGE_KEY = 'kline-web:last-input';

/**
 * 是否处于 A 股交易时段（含集合竞价前 15 分钟）。
 * 只按「工作日 + 09:15—15:05」粗判，不处理法定节假日——节假日请求只会拿到上一交易日数据，无害。
 */
function isTradingSession(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= 9 * 60 + 15 && minutes <= 15 * 60 + 5;
}
/**
 * 分时图自动刷新间隔（1.5 秒）。
 *
 * 定这个值的依据是 2026-12-01 的实测：
 *  · 数据新鲜度：以 300ms 间隔高频采样 15 秒，末行数值平均 **1353ms** 才变一次
 *    （变化间隔在 400ms—2.9s 之间波动）——1.5 秒正好贴合数据自身的更新节奏，
 *    既不漏掉绝大多数跳动，也不会反复取到同一个值；
 *  · 服务端承载：间隔 50ms、并发 50、峰值 136 req/s 均 0 失败、无 429，
 *    1.5 秒一次（≈0.7 req/s）远在能力范围内。
 */
const INTRADAY_REFRESH_MS = 1500;
/** 分钟线接口实测单次最多返回约 320 条 */
const MINUTE_MAX_COUNT = 320;

export default function App() {
  const [input, setInput] = useState(() => localStorage.getItem(STORAGE_KEY) || '600887');
  const [period, setPeriod] = useState('day');
  const [adjust, setAdjust] = useState('qfq');
  const [maPeriods, setMaPeriods] = useState(DEFAULT_MA);
  const [candleStyle, setCandleStyle] = useState(
    () => localStorage.getItem(STYLE_STORAGE_KEY) || 'hollow',
  );
  const [count, setCount] = useState(320);
  /** 「快捷」抽屉（自选股）是否展开 */
  const [watchOpen, setWatchOpen] = useState(false);
  /** 「筛选」抽屉（周期 / 复权 / 均线 / K线样式 / 条数）是否展开 */
  const [filterOpen, setFilterOpen] = useState(false);
  /** 「叠加」抽屉是否展开 */
  const [overlayOpen, setOverlayOpen] = useState(false);
  /** 日 K 叠加的指数 key（null = 不叠加），与分时叠加各自独立 */
  const [klineOverlayKey, setKlineOverlayKey] = useState(null);
  const [intradayOverlayKey, setIntradayOverlayKey] = useState(null);
  /** 叠加指数的取数结果缓存：{ [code]: { candles, days } } */
  const [overlayData, setOverlayData] = useState({});

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState('');
  /** 右侧分时图数据（个股 / 指数的当日逐分钟走势） */
  const [intraday, setIntraday] = useState(null);
  const [intradayError, setIntradayError] = useState('');
  /** 分时图最近一次刷新时刻，作为「自动刷新」的可见反馈 */
  const [intradayUpdated, setIntradayUpdated] = useState('');
  /** 递增序号：连续切换参数时丢弃过期响应，避免旧请求覆盖新结果 */
  const requestSeq = useRef(0);

  const periodDef = getPeriod(period);
  const adjustEnabled = supportsAdjust(period);
  // 分钟线接口只提供不复权数据：此处派生实际复权参数，不改动用户在日线下的选择
  const effectiveAdjust = adjustEnabled ? adjust : 'none';
  // 分钟线条数上限收敛到接口实际能力
  const effectiveCount = periodDef.kind === 'minute' ? Math.min(count, MINUTE_MAX_COUNT) : count;

  const load = useCallback(async (rawCode) => {
    const code = normalizeInput(rawCode);
    if (!code) {
      setError('请输入股票 / 指数代码，例如 600887、sz300760、hk00700');
      setData(null);
      return;
    }
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoading(true);
    setError('');
    try {
      const payload = await getKline(code, {
        period,
        adjust: effectiveAdjust,
        count: effectiveCount,
      });
      if (seq !== requestSeq.current) return; // 已有更新请求，丢弃本次结果
      setData(payload);
      setLastUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      localStorage.setItem(STORAGE_KEY, rawCode);

      /**
       * 右侧分时图：用 K 线返回的 secid 取当日分时。
       * 分时失败**不影响 K 线**（两个接口独立），因此单独 catch、只把错误显示在分时图面板里。
       */
      setIntradayError('');
      try {
        const trend = await getIntradayTrend(payload.secid);
        if (seq === requestSeq.current) {
          setIntraday(trend);
          setIntradayUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        }
      } catch (e) {
        if (seq === requestSeq.current) {
          setIntraday(null);
          setIntradayError(e.message || '分时数据加载失败');
        }
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err.message || '数据加载失败');
      setData(null);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [period, effectiveAdjust, effectiveCount]);

  // 首次进入 + 参数变化后自动重载
  // 依赖只放"决定取数结果"的参数：input 变化需显式点「查询」，避免边输入边发请求
  useEffect(() => {
    load(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, effectiveAdjust, effectiveCount]);

  /**
   * 分时图自动刷新（3 秒）。
   *
   * 设计要点：
   *  1. **只刷分时，不刷 K 线**：K 线是日 / 周 / 月级数据，3 秒重拉没有意义，
   *     而且会重置用户的缩放与拖动位置；
   *  2. **只在交易时段跑**：非交易时段停表，避免无意义请求；
   *  3. 用 payload.secid 作为标的标识，切标的时 effect 自动重启循环；
   *  4. 失败静默：偶发一次失败不该清空图表，保留上一帧，下一轮再试。
   */
  const intradaySecid = data?.secid || null;
  useEffect(() => {
    if (!intradaySecid || !isTradingSession()) return undefined;

    let cancelled = false;
    let timer = null;

    const tick = async () => {
      try {
        const trend = await getIntradayTrend(intradaySecid);
        if (!cancelled) {
          setIntraday(trend);
          setIntradayError('');
          setIntradayUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        }
      } catch {
        // 静默：保留上一帧，下一轮重试
      } finally {
        if (!cancelled) timer = setTimeout(tick, INTRADAY_REFRESH_MS);
      }
    };

    timer = setTimeout(tick, INTRADAY_REFRESH_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [intradaySecid]);

  /**
   * 叠加指数取数：日 K 与分时分别按需加载，结果按 code 缓存在 overlayData 里。
   *
   * 只在「该指数被选中且尚未缓存」时请求，避免每次切股票都重拉 4 个指数。
   * 日 K 只在 klineOverlayKey 生效时拉，分时只在 intradayOverlayKey 生效时拉——
   * 两个开关互不牵连，用户可以只叠加其中一个。
   */
  const selectedOverlayCodes = useMemo(() => {
    const codes = new Set();
    if (klineOverlayKey) codes.add(OVERLAY_OPTIONS.find((o) => o.key === klineOverlayKey)?.code);
    if (intradayOverlayKey) codes.add(OVERLAY_OPTIONS.find((o) => o.key === intradayOverlayKey)?.code);
    return [...codes].filter(Boolean);
  }, [klineOverlayKey, intradayOverlayKey]);

  useEffect(() => {
    if (!selectedOverlayCodes.length) return undefined;
    let cancelled = false;
    (async () => {
      for (const code of selectedOverlayCodes) {
        const cached = overlayData[code];
        const needDaily = klineOverlayKey && OVERLAY_OPTIONS.find((o) => o.key === klineOverlayKey)?.code === code && !cached?.candles;
        const needIntraday = intradayOverlayKey && OVERLAY_OPTIONS.find((o) => o.key === intradayOverlayKey)?.code === code && !cached?.days;
        if (!needDaily && !needIntraday) continue;
        try {
          const [daily, intra] = await Promise.all([
            needDaily ? getKline(code, { period: 'day', count: 320 }) : null,
            needIntraday ? getIntradayTrend(code) : null,
          ]);
          if (cancelled) return;
          setOverlayData((prev) => ({
            ...prev,
            [code]: {
              ...prev[code],
              ...(daily ? { candles: daily.candles, name: daily.name } : {}),
              ...(intra ? { days: intra.days, name: intra.name } : {}),
            },
          }));
        } catch {
          // 叠加失败不影响主图：静默跳过，用户可重新选择触发重试
        }
      }
    })();
    return () => { cancelled = true; };
  }, [selectedOverlayCodes, klineOverlayKey, intradayOverlayKey, overlayData]);

  const onSubmit = (e) => {
    e.preventDefault();
    load(input);
  };

  const pickPreset = (code) => {
    setInput(code);
    load(code);
    setWatchOpen(false);   // 选中即收起抽屉，回到图表
  };

  const pickCandleStyle = (key) => {
    setCandleStyle(key);
    localStorage.setItem(STYLE_STORAGE_KEY, key);
  };

  const toggleMa = (n) => {
    setMaPeriods((prev) => (prev.includes(n)
      ? prev.filter((x) => x !== n)
      : [...prev, n].sort((a, b) => a - b)));
  };

  /**
   * 徽标计数 = 当前视图与「本次进入页面时的初始设置」不同的条件数
   * （周期 / 复权 / 均线 / K线样式 / 条数）。
   * 条件都收进抽屉后主界面看不到当前设置，这个数字用来提示「视图已被改动过」。
   *
   * ⚠ 基准不能照抄代码里的字面默认值：K 线样式会记进 localStorage，
   *   用户上次选了「实心」，本次开局本来就是实心，此时不应算作「已改动」，
   *   否则一进页面就显示徽标 1（2026-12-01 实测踩坑）。
   */
  const initialFilter = useRef({ period: 'day', adjust: 'qfq', ma: DEFAULT_MA, style: candleStyle, count: 320 });
  const activeFilterCount = useMemo(() => {
    const init = initialFilter.current;
    let n = 0;
    if (period !== init.period) n += 1;
    if (adjust !== init.adjust && adjustEnabled) n += 1;
    const sameMa = maPeriods.length === init.ma.length && maPeriods.every((x) => init.ma.includes(x));
    if (!sameMa) n += 1;
    if (candleStyle !== init.style) n += 1;
    if (count !== init.count) n += 1;
    return n;
  }, [period, adjust, adjustEnabled, maPeriods, candleStyle, count]);

  /**
   * 虚拟成交量（K 线副图最后一根虚线柱）。
   *
   * 口径：按**昨日「同刻累计占全天」的真实比例**外推今日全天量，
   * 而不是同花顺 / 通达信那种 `累计量 × 240 / 已走分钟数` 的时间线性外推。
   * 后者假设全天成交均匀，但 A 股开盘半小时常占全天 10% 以上，早盘会明显高估；
   * 用昨日的日内分布形状做基准能抵消这个偏差。两者月底接近，盘中差别很大。
   *
   * 仅在**日线**周期有意义（"今日全天"这个概念只对日线成立），
   * 分钟 / 周 / 月线传 null。当日已收盘时预估值即真实全天量，虚线柱与实柱等高等同无意义，
   * 故收盘后（已走满全部分钟）也返回 null。
   */
  const virtualVolume = useMemo(() => {
    if (period !== 'day') return null;
    if (!intraday?.days?.length) return null;
    const { summary } = compareIntradayVolumes(intraday.days);
    if (!summary) return null;
    const pace = summary.volume.pace;
    // 已走满全天（收盘后）→ 实柱已是最终值，不再画虚线柱
    if (summary.todayMinutes != null && summary.prevMinutes != null && summary.todayMinutes >= summary.prevMinutes) {
      return null;
    }
    return Number.isFinite(pace) ? pace : null;
  }, [period, intraday]);

  /** 日 K 叠加序列（归一化到个股价格基准） */
  const klineOverlay = useMemo(() => {
    if (!klineOverlayKey || !data?.candles?.length) return null;
    const opt = OVERLAY_OPTIONS.find((o) => o.key === klineOverlayKey);
    const cached = opt && overlayData[opt.code];
    if (!opt || !cached?.candles?.length) return null;
    return {
      name: opt.label,
      color: opt.color,
      // OHLC 版：归一化开高低收，画出完整 K 线柱（与主 K 线同位置重叠）
      values: normalizeDailyOHLC(data.candles, cached.candles),
    };
  }, [klineOverlayKey, overlayData, data]);

  /** 分时叠加序列（归一化到个股分时价格基准） */
  const intradayOverlay = useMemo(() => {
    if (!intradayOverlayKey || !intraday?.points?.length) return null;
    const opt = OVERLAY_OPTIONS.find((o) => o.key === intradayOverlayKey);
    const cached = opt && overlayData[opt.code];
    if (!opt || !cached?.days?.length) return null;
    // 分时取 cached.days 的最后一天（即当日）
    const todayPoints = cached.days[cached.days.length - 1]?.points || [];
    if (!todayPoints.length) return null;
    return {
      name: opt.label,
      color: opt.color,
      values: normalizeIntradayOverlay(intraday.points, todayPoints),
    };
  }, [intradayOverlayKey, overlayData, intraday]);

  /** 已启用的叠加数（日 K + 分时），用于按钮徽标 */
  const overlayCount = (klineOverlayKey ? 1 : 0) + (intradayOverlayKey ? 1 : 0);

  const quote = data?.quote;
  const chartTitle = data ? `${data.name}　${displayCode(data.secid)}` : 'K 线图';
  /**
   * 副标题口径：一律以接口**实际生效**的复权为准（data.adjust），
   * 而不是用户在按钮上选的那个值 —— 指数 / 港股 / 美股没有复权数据，
   * 传了 qfq/hfq 也只会拿到不复权价，若照抄按钮文案就会显示"前复权"而数据其实未复权。
   */
  const subtitle = useMemo(() => {
    if (!data) return periodDef.label;
    const applied = ADJUSTS.find((a) => a.key === data.adjust)?.label || '不复权';
    const requested = ADJUSTS.find((a) => a.key === data.requestedAdjust)?.label;
    const adjustText = data.adjust === 'none' && requested && requested !== '不复权'
      ? `${applied}（该品种无${requested}数据，已按不复权处理）`
      : periodDef.kind === 'minute'
        ? `${applied}（分钟线无复权数据）`
        : applied;
    return [periodDef.label, adjustText, `共 ${data.candles.length} 根`].join('　·　');
  }, [periodDef, data]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>K 线行情</h1>
        <span className="app-header-note">
          React + webpack + ECharts ｜ 数据源：腾讯行情（浏览器直连，无代理）
        </span>
      </header>

      {/* 一行：代码查询 + 两个抽屉入口（自选股 / 筛选），其余条件都收进抽屉 */}
      <form className="toolbar toolbar-inline" onSubmit={onSubmit}>
        <div className="field field-code">
          <label htmlFor="code">股票代码</label>
          <input
            id="code"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="如 600887 / sz300760 / hk00700"
            autoComplete="off"
            spellCheck="false"
          />
        </div>

        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? '加载中…' : '查询'}
        </button>

        <div className="toolbar-drawers">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setWatchOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={watchOpen}
          >
            <span aria-hidden="true">☰</span> 快捷
            <em className="btn-badge">{WATCHLIST.length}</em>
          </button>

          <button
            type="button"
            className="btn-ghost"
            onClick={() => setOverlayOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={overlayOpen}
          >
            <span aria-hidden="true">⇄</span> 叠加
            {overlayCount > 0 && <em className="btn-badge accent">{overlayCount}</em>}
          </button>

          <button
            type="button"
            className="btn-ghost"
            onClick={() => setFilterOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={filterOpen}
          >
            <span aria-hidden="true">⚙</span> 筛选
            {/* 徽标 = 与默认值不同的条件数，一眼看出当前视图被改过 */}
            {activeFilterCount > 0 && <em className="btn-badge accent">{activeFilterCount}</em>}
          </button>
        </div>
      </form>

      {periodDef.kind === 'minute' && (
        <div className="presets">
          <span className="presets-hint">分钟线单次最多返回 {MINUTE_MAX_COUNT} 根</span>
        </div>
      )}

      <Drawer open={watchOpen} onClose={() => setWatchOpen(false)} title="自选股">
        <ul className="watchlist">
          {WATCHLIST.map((item) => {
            const active = normalizeInput(input) === item.code;
            return (
              <li key={item.code}>
                <button
                  type="button"
                  className={active ? 'watch-item active' : 'watch-item'}
                  onClick={() => pickPreset(item.code)}
                >
                  <span className="watch-name">{item.label}</span>
                  <span className="watch-code">{item.code}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </Drawer>

      {/* 筛选抽屉：周期 / 复权 / 均线 / K线样式 / 条数，改动即时生效（无需「应用」按钮） */}
      <Drawer open={filterOpen} onClose={() => setFilterOpen(false)} title="筛选">
        <div className="filter-group">
          <span className="filter-label">周期</span>
          <div className="segmented">
            {PERIODS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={p.key === period ? 'seg active' : 'seg'}
                onClick={() => setPeriod(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-group">
          <span className="filter-label">复权</span>
          <div className="segmented">
            {ADJUSTS.map((a) => (
              <button
                key={a.key}
                type="button"
                disabled={!adjustEnabled}
                className={a.key === effectiveAdjust ? 'seg active' : 'seg'}
                onClick={() => setAdjust(a.key)}
                title={adjustEnabled ? '' : '分钟线接口仅提供不复权数据'}
              >
                {a.label}
              </button>
            ))}
          </div>
          {!adjustEnabled && (
            <p className="filter-note">分钟线接口仅提供不复权数据</p>
          )}
        </div>

        <div className="filter-group">
          <span className="filter-label">均线</span>
          <div className="segmented">
            {MA_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                className={maPeriods.includes(n) ? 'seg active' : 'seg'}
                onClick={() => toggleMa(n)}
              >
                MA{n}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-group">
          <span className="filter-label">K线样式</span>
          <div className="segmented">
            {CANDLE_STYLES.map((st) => (
              <button
                key={st.key}
                type="button"
                className={st.key === candleStyle ? 'seg active' : 'seg'}
                onClick={() => pickCandleStyle(st.key)}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>

        <div className="filter-group">
          <span className="filter-label">条数</span>
          <div className="segmented">
            {COUNT_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                className={n === count ? 'seg active' : 'seg'}
                onClick={() => setCount(n)}
              >
                {n}
              </button>
            ))}
          </div>
          <p className="filter-note">
            分钟线单次最多返回 {MINUTE_MAX_COUNT} 根
          </p>
        </div>

        <button type="button" className="btn-primary filter-done" onClick={() => setFilterOpen(false)}>
          完成
        </button>
      </Drawer>

      {/* 叠加抽屉：日 K 与分时各自独立选择，都可以设为「不叠加」 */}
      <Drawer open={overlayOpen} onClose={() => setOverlayOpen(false)} title="叠加品种">
        {[
          { title: '日 K 叠加', value: klineOverlayKey, set: setKlineOverlayKey },
          { title: '分时图叠加', value: intradayOverlayKey, set: setIntradayOverlayKey },
        ].map((group) => (
          <div className="filter-group" key={group.title}>
            <span className="filter-label">{group.title}</span>
            <div className="overlay-list">
              <button
                type="button"
                className={group.value == null ? 'overlay-item active' : 'overlay-item'}
                onClick={() => group.set(null)}
              >
                <span className="overlay-name">不叠加</span>
              </button>
              {OVERLAY_OPTIONS.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  className={group.value === o.key ? 'overlay-item active' : 'overlay-item'}
                  onClick={() => group.set(group.value === o.key ? null : o.key)}
                >
                  <span className="overlay-swatch" style={{ background: o.color }} />
                  <span className="overlay-name">{o.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}

        <p className="filter-note overlay-note">
          叠加线已按「起点对齐、按涨跌幅映射」归一化，与主图共用价格轴，因此只看相对强弱、不看绝对点位。
        </p>

        <button type="button" className="btn-primary filter-done" onClick={() => setOverlayOpen(false)}>
          完成
        </button>
      </Drawer>

      {error && <div className="alert">{error}</div>}

      {quote && (
        <div className="quote-bar">
          <span className="quote-name">{quote.name}</span>
          <span className="quote-price" style={{ color: trendColor(quote.change) }}>
            {fmtPrice(quote.price)}
          </span>
          <span style={{ color: trendColor(quote.change) }}>
            {quote.change > 0 ? '+' : ''}{fmtPrice(quote.change)}　{fmtPct(quote.changePct)}
          </span>
          <span className="quote-item">今开 <b>{fmtPrice(quote.open)}</b></span>
          <span className="quote-item">昨收 <b>{fmtPrice(quote.prevClose)}</b></span>
          <span className="quote-item">最高 <b>{fmtPrice(quote.high)}</b></span>
          <span className="quote-item">最低 <b>{fmtPrice(quote.low)}</b></span>
          <span className="quote-item">成交量 <b>{fmtVolume(quote.volume)}</b></span>
          <span className="quote-item">成交额 <b>{fmtAmount(quote.amount)}</b></span>
          {quote.turnoverRate != null && (
            <span className="quote-item">换手 <b>{quote.turnoverRate.toFixed(2)}%</b></span>
          )}
          {quote.peTtm != null && <span className="quote-item">PE(TTM) <b>{fmtPrice(quote.peTtm)}</b></span>}
          {quote.pb != null && <span className="quote-item">PB <b>{fmtPrice(quote.pb)}</b></span>}
          {quote.totalMv != null && (
            <span className="quote-item">总市值 <b>{fmtPrice(quote.totalMv, 1)}亿</b></span>
          )}
        </div>
      )}

      {/* 左 K 线 / 右 分时：K 线不再占满整宽，波动细节更清楚；右侧同时看当日强弱与量能分布 */}
      <div className="chart-split">
        <div className="chart-card chart-main">
          {loading && <div className="loading-mask">加载中…</div>}
          {data && data.candles.length > 0 ? (
            <KlineChart
              candles={data.candles}
              title={chartTitle}
              maPeriods={maPeriods}
              periodLabel={subtitle}
              hollow={candleStyle === 'hollow'}
              virtualVolume={virtualVolume}
              overlay={klineOverlay}
            />
          ) : (
            !loading && !error && <div className="empty">输入代码后点击「查询」</div>
          )}
        </div>

        <div className="chart-card chart-side">
          {intradayError ? (
            <div className="side-error">{intradayError}</div>
          ) : intraday && intraday.points.length > 0 ? (
            <IntradayChart
              points={intraday.points}
              prevClose={intraday.prevClose}
              high={intraday.high}
              low={intraday.low}
              changePct={intraday.changePct}
              overlay={intradayOverlay}
              title={`${intraday.name} 分时`}
              subtitle={[
                intraday.date ? `${intraday.date} 当日走势` : '',
                isTradingSession() ? `1.5 秒自动刷新${intradayUpdated ? `　更新于 ${intradayUpdated}` : ''}` : '非交易时段（不自动刷新）',
              ].filter(Boolean).join('　·　')}
            />
          ) : (
            <div className="side-empty">{loading ? '分时加载中…' : '暂无分时数据'}</div>
          )}
        </div>
      </div>

      <footer className="app-footer">
        <span>数据仅供研究参考，不构成投资建议</span>
        {lastUpdated && <span>更新时间：{lastUpdated}</span>}
      </footer>
    </div>
  );
}
