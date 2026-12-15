import { useEffect, useRef } from 'react';
import { chartColors, hexToRgba } from '../utils/chartTheme.js';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  MarkLineComponent,
  TitleComponent,
  // graphic 用来在图内叠加「涨跌幅 / 最高 / 最低」文字，不注册会静默不显示
  GraphicComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  MarkLineComponent,
  TitleComponent,
  GraphicComponent,
  CanvasRenderer,
]);


/** 成交量/额 → 简短展示 */
function fmtVol(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}亿手`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(0)}万手`;
  return `${n.toFixed(0)}手`;
}

const fmtPrice = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(2));

/** 横轴时点：只显示几个关键刻度，避免 240 个标签糊在一起 */
const AXIS_TICKS = ['09:30', '10:00', '10:30', '11:00', '11:30', '13:00', '13:30', '14:00', '14:30', '15:00'];

/**
 * 个股 / 指数的当日分时图：上格价格线（含均价线与昨收基准），下格每分钟成交量柱。
 *
 * 与 VolumeTrendChart（大盘两日量能对比）的分工：那个比「昨日 vs 今日累计量」，
 * 这个只看「今天这一天的走势」——放在 K 线右侧，用来判断当日强弱与量能分布。
 *
 * @param {object} props
 * @param {Array<{time:string, price:number, volume:number, amount:number}>} props.points
 *   当日逐分钟数据（api/trends.js 的 days[days.length-1].points）
 * @param {number|null} props.prevClose 昨收，用作价格轴基准线与涨跌着色
 * @param {number|null} props.high 当日最高价（由 api/trends.js 从分时点算出）
 * @param {number|null} props.low 当日最低价
 * @param {number|null} props.changePct 当前涨跌幅（%）
 * @param {{name:string, values:Array<number|null>, color:string}|null} [props.overlay=null]
 *   叠加品种分时线（已由 tools/overlay.js 归一化到本标的的价格基准）
 * @param {string} props.title 图表标题
 * @param {string} [props.subtitle] 副标题
 */
export default function IntradayChart({
  points, prevClose, high, low, changePct, title, subtitle, overlay = null,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);

  useEffect(() => {
    const chart = echarts.init(containerRef.current, null, { renderer: 'canvas' });
    chartRef.current = chart;
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    // 左右分栏是 flex 布局，容器宽度会随窗口变化；ResizeObserver 比 window.resize 更准
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(containerRef.current);
    return () => {
      window.removeEventListener('resize', onResize);
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const rows = Array.isArray(points) ? points : [];
    if (!rows.length) {
      chart.clear();
      return;
    }

    const C = chartColors();
    const ACCENT = C.accent;
    const PREV_LINE = C.prev;
    const UP = C.up;
    const DOWN = C.down;

    const times = rows.map((p) => p.time);
    const prices = rows.map((p) => p.price);
    const volumes = rows.map((p) => p.volume);

    // 均价线：成交额累计 ÷ 成交量累计（单位：元/手 → 折算成每股价格需 /100）
    let cumAmount = 0;
    let cumVolume = 0;
    const avgPrices = rows.map((p) => {
      cumAmount += p.amount;
      cumVolume += p.volume;
      return cumVolume > 0 ? cumAmount / cumVolume / 100 : null;
    });

    const base = Number.isFinite(Number(prevClose)) ? Number(prevClose) : null;
    const last = prices[prices.length - 1];
    /**
     * 价格轴范围：以昨收为中心上下对称（分时图的通行做法，涨跌幅视觉可比）。
     *
     * ⚠ 必须把**叠加线**也算进来：叠加标的的振幅常远大于主标的
     * （实测药明康德振幅 3.32 元、创业板50 归一化后 8.78 元），
     * 若只按主标的算范围，叠加线会有大半被裁在坐标轴外而「显示不全」（2026-12-04 用户报告）。
     */
    const overlayVals = Array.isArray(overlay?.values) ? overlay.values.filter((v) => v != null) : [];
    const allVals = overlayVals.length ? [...prices, ...overlayVals] : prices;
    const maxDev = base == null
      ? Math.max(...allVals.map((v) => Math.abs(v - (allVals[0] ?? 0))), 0.01)
      : Math.max(...allVals.map((v) => Math.abs(v - base)), base * 0.002);
    const yMin = base == null ? undefined : base - maxDev * 1.05;
    const yMax = base == null ? undefined : base + maxDev * 1.05;

    /** 涨跌色：高于昨收红、低于绿 */
    const tone = base == null || last == null ? ACCENT : last >= base ? UP : DOWN;

    const tooltipRow = (label, value, color) => `<div style="display:flex;justify-content:space-between;gap:16px">
        <span style="color:${C.axisText}">${label}</span>
        <span style="color:${color || C.text}">${value}</span>
      </div>`;

    chart.setOption({
      animation: false,
      backgroundColor: 'transparent',
      title: {
        text: title,
        subtext: subtitle,
        left: 6,
        top: 2,
        textStyle: { fontSize: 13, fontWeight: 600, color: C.text },
        subtextStyle: { fontSize: 11, color: C.text3 },
      },
      /**
       * 盘中三件套：当前涨跌幅 / 今日最高 / 今日最低。
       * 放在图内左上角（标题下方），与右轴的价格刻度分开，避免文字相互压盖。
       */
      graphic: [
        {
          type: 'group',
          left: 8,
          top: 44,
          children: [
            {
              type: 'text',
              style: {
                text: `${changePct == null ? '—' : `${changePct > 0 ? '+' : ''}${changePct.toFixed(2)}%`}`,
                fill: changePct == null ? C.axisText : changePct >= 0 ? UP : DOWN,
                font: `600 15px ui-monospace, SFMono-Regular, Menlo, monospace`,
              },
            },
            {
              type: 'text',
              left: 68,
              top: 3,
              style: {
                text: `高 ${fmtPrice(high)}　低 ${fmtPrice(low)}`,
                fill: C.axisText,
                font: '11px ui-monospace, SFMono-Regular, Menlo, monospace',
              },
            },
          ],
        },
      ],
      grid: [
        { left: 52, right: 52, top: '13%', height: '55%' },
        { left: 52, right: 52, top: '74%', height: '16%' },
      ],
      xAxis: [0, 1].map((i) => ({
        type: 'category',
        gridIndex: i,
        data: times,
        boundaryGap: false,
        axisLine: { lineStyle: { color: C.axis } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          color: C.axisText,
          fontSize: 10,
          interval: (idx, value) => AXIS_TICKS.includes(value),
          hideOverlap: true,
        },
        axisPointer: { label: { show: i === 1 } },
      })),
      yAxis: [
        {
          type: 'value',
          gridIndex: 0,
          scale: true,
          min: yMin,
          max: yMax,
          position: 'right',
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: C.axisText, fontSize: 10, formatter: (v) => v.toFixed(2) },
          splitLine: { lineStyle: { color: C.grid } },
        },
        {
          type: 'value',
          gridIndex: 1,
          position: 'right',
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { show: false },
          splitLine: { show: false },
        },
      ],
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', crossStyle: { color: C.prev }, lineStyle: { color: C.axis } },
        backgroundColor: C.tooltipBg,
        borderColor: C.tooltipBorder,
        borderWidth: 1,
        padding: 8,
        textStyle: { color: C.text },
        formatter: (params) => {
          const idx = (Array.isArray(params) ? params[0] : params)?.dataIndex ?? 0;
          const p = rows[idx];
          if (!p) return '';
          const pct = base ? ((p.price - base) / base) * 100 : null;
          const dirColor = pct == null ? C.axisText : pct >= 0 ? UP : DOWN;
          return `<div style="min-width:170px;font-size:12px;line-height:1.7">
            <div style="font-weight:600;margin-bottom:3px">${p.time}</div>
            ${tooltipRow('价格', fmtPrice(p.price), dirColor)}
            ${tooltipRow('涨跌幅', pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`, dirColor)}
            ${tooltipRow('均价', fmtPrice(avgPrices[idx]), C.ma[2])}
            ${tooltipRow('该分钟量', fmtVol(p.volume), C.axisText)}
          </div>`;
        },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }], label: { backgroundColor: C.axis } },
      series: [
        {
          name: '价格',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: prices,
          showSymbol: false,
          lineStyle: { width: 1.6, color: tone },
          itemStyle: { color: tone },
          areaStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
              colorStops: tone === UP
                ? [{ offset: 0, color: hexToRgba(C.up, 0.28) }, { offset: 1, color: hexToRgba(C.up, 0.01) }]
                : [{ offset: 0, color: hexToRgba(C.down, 0.28) }, { offset: 1, color: hexToRgba(C.down, 0.01) }],
            },
          },
          z: 3,
          /**
           * 三条参考线：昨收、当日最高、当日最低，**统一用虚线**（按需求），
           * 靠颜色区分——昨收灰、最高红、最低绿——而不是靠线型。
           */
          markLine: {
            silent: true,
            symbol: 'none',
            data: [
              ...(base == null ? [] : [{
                yAxis: base,
                lineStyle: { color: PREV_LINE, type: 'dashed', width: 1 },
                label: { formatter: `昨收 ${fmtPrice(base)}`, position: 'insideEndTop', fontSize: 10, color: C.axisText },
              }]),
              ...(high == null ? [] : [{
                yAxis: high,
                lineStyle: { color: hexToRgba(C.up, 0.55), type: 'dashed', width: 1 },
                label: { formatter: `高 ${fmtPrice(high)}`, position: 'insideEndTop', fontSize: 10, color: UP },
              }]),
              ...(low == null ? [] : [{
                yAxis: low,
                lineStyle: { color: hexToRgba(C.down, 0.55), type: 'dashed', width: 1 },
                label: { formatter: `低 ${fmtPrice(low)}`, position: 'insideEndBottom', fontSize: 10, color: DOWN },
              }]),
            ],
          },
        },
        {
          name: '均价',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: avgPrices,
          showSymbol: false,
          lineStyle: { width: 1, color: C.ma[2], opacity: 0.9 },
          itemStyle: { color: C.ma[2] },
          z: 2,
        },
        ...(overlay && Array.isArray(overlay.values) && overlay.values.some((v) => v != null)
          ? [{
            name: overlay.name,
            type: 'line',
            xAxisIndex: 0,
            yAxisIndex: 0,
            data: overlay.values,
            showSymbol: false,
            connectNulls: true,
            lineStyle: { width: 1.6, color: overlay.color, opacity: 0.95 },
            itemStyle: { color: overlay.color },
            z: 4,
          }]
          : []),
        {
          name: '成交量',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: volumes.map((v, i) => ({
            value: v,
            // 该分钟收涨红、收跌绿（与分时图通行口径一致）
            itemStyle: {
              color: i === 0
                ? (base != null && prices[0] >= base ? UP : DOWN)
                : (prices[i] >= prices[i - 1] ? UP : DOWN),
            },
          })),
          barWidth: '70%',
        },
      ],
    }, true);
  }, [points, prevClose, high, low, changePct, title, subtitle, overlay]);

  return <div ref={containerRef} className="intraday-canvas" role="img" aria-label={`${title} 分时图`} />;
}
