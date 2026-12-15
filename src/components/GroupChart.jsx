import { useEffect, useRef } from 'react';
import { chartColors } from '../utils/chartTheme.js';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AxisPointerComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AxisPointerComponent,
  CanvasRenderer,
]);

/**
 * 组内配色：同一品种里的几只 ETF 用同色系不同明度，避免每块都重新数一遍颜色。
 * 2026-12-15 主题改浅色后换成「印刷色」（深一档、低饱和），白底上对比足够。
 */
const HUES = {
  沪深300: ['#2f6f9f', '#6f9fc4', '#1f4f75', '#a9c9e0'],
  中证1000: ['#b07d2b', '#d1a85e', '#7d5717', '#e8d3a7'],
  中证500: ['#1d7a56', '#6aa88d', '#135a3e', '#b2d2c4'],
  上证50: ['#c0392b'],
  创业板指: ['#7a4fa8'],
  上证180: ['#1f7a74'],
  '180金融': ['#b0457a'],
};
const FALLBACK = ['#2f6f9f', '#b07d2b', '#1d7a56', '#c0392b', '#7a4fa8', '#1f7a74'];

/**
 * 单品种（一个跟踪指数）内各 ETF 的份额变化对比。
 *
 * 纵轴是「相对 9/30 的百分比变化」而不是绝对份额：同一品种里各只规模可能差 10 倍
 * （如中证1000 的南方 69.5 亿份 vs 富国 8.9 亿份），绝对值会把小的全压平。
 *
 * @param {object} props
 * @param {string} props.index 跟踪指数名
 * @param {Array} props.members 该品种下的 ETF（带 since / basis）
 * @param {number} props.height 画布高度
 * @param {boolean} props.log 纵轴是否用对数刻度
 */
export default function GroupChart({ index, members, height = 200, log = false }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);

  useEffect(() => {
    const chart = echarts.init(containerRef.current, null, { renderer: 'canvas' });
    chartRef.current = chart;
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const C = chartColors();
    const usable = (members || []).filter((m) => m.since?.points?.length >= 2);
    if (usable.length === 0) { chart.clear(); return; }

    // 横轴：本组内出现过的日期并集（升序）
    const dateSet = new Set();
    for (const m of usable) for (const p of m.since.points) dateSet.add(p.date);
    const dates = [...dateSet].sort((a, b) => (a < b ? -1 : 1));
    const label = (d) => (d === 'now' ? '今日' : d.slice(5));

    const palette = HUES[index] || FALLBACK;

    // 纵轴模式：
    //  - 线性：直接画「相对 9/30 的百分比」，符合直觉，但组内差 10 倍以上时小值会被压平
    //  - 对数：画 sign(x)·log10(1+|x|)，把 +3.6% 与 +374.9% 都展开到可读区间；
    //    轴标签用 inverse 反解回真实百分比，读者看到的仍是「%」
    const toAxis = (pct) => (log ? Math.sign(pct) * Math.log10(1 + Math.abs(pct)) : pct);
    const fromAxis = (v) => (log ? Math.sign(v) * (10 ** Math.abs(v) - 1) : v);

    const series = usable.map((m, i) => {
      const base = m.since.startShare;
      const byDate = new Map(m.since.points.map((p) => [p.date, p.share]));
      const daily = m.basis === 'daily';
      return {
        name: m.name.replace(/ETF/, ''),
        type: 'line',
        data: dates.map((d) => {
          const v = byDate.get(d);
          return Number.isFinite(v) && base
            ? Number(toAxis(Number(((v / base - 1) * 100).toFixed(2))).toFixed(4))
            : null;
        }),
        symbol: daily ? 'none' : 'circle',
        symbolSize: daily ? 0 : 6,
        connectNulls: !daily, // 深市两点连虚线，逐日线保持原样
        lineStyle: {
          width: daily ? 1.8 : 1.3,
          type: daily ? 'solid' : 'dashed',
          opacity: daily ? 1 : 0.85,
        },
        itemStyle: { color: palette[i % palette.length] },
        emphasis: { focus: 'series' },
      };
    });

    chart.setOption({
      backgroundColor: 'transparent',
      grid: { left: 46, right: 12, top: series.length > 1 ? 26 : 10, bottom: 24 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: C.tooltipBg,
        borderColor: C.tooltipBorder,
        textStyle: { color: C.text, fontSize: 11 },
        formatter: (params) => {
          const i = params[0]?.dataIndex ?? 0;
          const lines = params
            .filter((p) => p.value != null)
            .sort((a, b) => b.value - a.value)
            .map((p) => {
              const real = fromAxis(p.value);
              return `<div style="display:flex;justify-content:space-between;gap:14px">
              <span style="color:${p.color}">${p.seriesName}</span>
              <span style="color:${real >= 0 ? C.up : C.down}">${real > 0 ? '+' : ''}${real.toFixed(1)}%</span>
            </div>`;
            }).join('');
          return `<div style="min-width:170px;line-height:1.65;font-size:11px">
            <div style="font-weight:600;margin-bottom:3px">${label(dates[i])}</div>
            ${lines || `<span style="color:${C.axisText}">无数据</span>`}
          </div>`;
        },
      },
      // 组内只有 1 只时不画图例：卡片标题已经写了品种名，图例只会重复一遍
      legend: {
        show: series.length > 1,
        top: 2,
        right: 4,
        itemWidth: 9,
        itemHeight: 7,
        itemGap: 8,
        textStyle: { color: C.text2, fontSize: 10 },
      },
      xAxis: {
        type: 'category',
        data: dates.map(label),
        boundaryGap: false,
        axisLine: { lineStyle: { color: C.axis } },
        axisLabel: { color: C.text3, fontSize: 10, hideOverlap: true },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        axisLine: { show: false },
        axisLabel: {
          color: C.text3,
          fontSize: 10,
          formatter: (v) => `${Math.round(fromAxis(v))}%`,
        },
        splitLine: { lineStyle: { color: C.grid } },
      },
      series,
    });
  }, [index, members, log]);

  return <div ref={containerRef} className="group-canvas" style={{ height }} />;
}
