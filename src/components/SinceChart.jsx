import { useEffect, useRef } from 'react';
import { chartColors } from '../utils/chartTheme.js';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AxisPointerComponent,
  TitleComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AxisPointerComponent,
  TitleComponent,
  CanvasRenderer,
]);

/**
 * 14 条序列色（按样本顺序取色，色相拉开来便于辨认）。
 * 2026-12-15 主题改浅色后换成「印刷色」：深一档、饱和度低一档，白底上对比足够。
 */
const PALETTE = [
  '#2f6f9f', '#b07d2b', '#1d7a56', '#c0392b', '#7a4fa8', '#1f7a74',
  '#b0457a', '#8a6d1f', '#3d8b5a', '#c26a2b', '#4a6fb5', '#8a5aa8',
  '#5b8c2a', '#a85252',
];

const fmtYi = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(0));

/**
 * 9/30 以来各 ETF 的总份额走势（相对 9/30 的百分比变化）。
 *
 * 用「相对首日的百分比」而不是绝对份额：14 只规模差两个数量级（5.8 亿 vs 594 亿），
 * 绝对值的图会把小份额全部压成贴着零轴的直线，看不出形态。
 *
 * @param {object} props
 * @param {Array<{code:string,name:string,index:string,basis:string,summary:object|null}>} props.rows
 */
export default function SinceChart({ rows }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);

  useEffect(() => {
    const chart = echarts.init(containerRef.current, null, { renderer: 'canvas' });
    chartRef.current = chart;
    const handleResize = () => chart.resize();
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const C = chartColors();

    const usable = (rows || []).filter((r) => r.summary && r.summary.points?.length >= 2);
    if (usable.length === 0) {
      chart.clear();
      return;
    }

    // 横轴：所有序列日期的并集（升序），深市两点只出现在首末两个日期上
    const dateSet = new Set();
    for (const r of usable) for (const p of r.summary.points) dateSet.add(p.date);
    const dates = [...dateSet].sort((a, b) => (a < b ? -1 : 1));

    const labelOf = (date) => (date === 'now' ? '今日' : date.slice(5));

    const series = usable.map((r, i) => {
      const base = r.summary.startShare;
      const byDate = new Map(r.summary.points.map((p) => [p.date, p.share]));
      const data = dates.map((d) => {
        const v = byDate.get(d);
        if (!Number.isFinite(v) || !base) return null;
        return Number(((v / base - 1) * 100).toFixed(2));
      });
      const daily = r.basis === 'daily';
      return {
        // 图例 / tooltip 用「简称 + 代码」：样本里有重名（如两只中证1000ETF 不同公司），
        // 只用简称会被 ECharts 当成同一系列合并掉
        name: `${r.name.replace(/ETF/, '')} ${r.code}`,
        type: 'line',
        data,
        // 深市只有两个点、中间是 null：symbol 必须显示，否则整条线在图上看不见
        symbol: daily ? 'none' : 'circle',
        symbolSize: daily ? 0 : 7,
        smooth: false,
        // 深市两点要连线（虚线），否则中间全是 null、两个孤点看不出趋势；
        // 虚线本身已经表达「这中间没有逐日数据」，不会误导成逐日观测
        connectNulls: !daily,
        lineStyle: {
          width: daily ? 1.8 : 1.4,
          type: daily ? 'solid' : 'dashed',
          opacity: daily ? 1 : 0.85,
        },
        itemStyle: { color: PALETTE[i % PALETTE.length] },
        emphasis: { focus: 'series' },
        z: daily ? 3 : 4, // 两点系列压在逐日线之上，便于点选
      };
    });

    chart.setOption({
      backgroundColor: 'transparent',
      title: {
        text: '各 ETF 总份额相对 9/30 的变化',
        textAlign: 'left',
        subtext: '实线 = 上交所逐日快照　虚线 = 深市两点（9/30 报告期 → 今日）',
        left: 16,
        top: 10,
        textStyle: { color: C.text, fontSize: 14, fontWeight: 600 },
        subtextStyle: { color: C.text3, fontSize: 11 },
      },
      grid: { left: 58, right: 190, top: 76, bottom: 56 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line' },
        backgroundColor: C.tooltipBg,
        borderColor: C.tooltipBorder,
        textStyle: { color: C.text, fontSize: 12 },
        formatter: (params) => {
          const idx = params[0]?.dataIndex ?? 0;
          const rowsHtml = params
            .filter((p) => p.value != null)
            .sort((a, b) => b.value - a.value)
            .map((p) => `<div style="display:flex;justify-content:space-between;gap:18px">
              <span style="color:${p.color}">${p.seriesName}</span>
              <span style="color:${p.value >= 0 ? C.up : C.down}">${p.value > 0 ? '+' : ''}${p.value.toFixed(1)}%</span>
            </div>`)
            .join('');
          return `<div style="min-width:200px;font-size:12px;line-height:1.7">
            <div style="font-weight:600;margin-bottom:4px">${labelOf(dates[idx])}</div>
            ${rowsHtml || `<span style="color:${C.axisText}">无数据</span>`}
          </div>`;
        },
      },
      legend: {
        type: 'scroll',
        orient: 'vertical',
        right: 8,
        top: 60,
        bottom: 20,
        itemWidth: 10,
        itemHeight: 8,
        itemGap: 5,
        textStyle: { color: C.text2, fontSize: 10, width: 128, overflow: 'truncate' },
      },
      xAxis: {
        type: 'category',
        data: dates.map(labelOf),
        boundaryGap: false,
        axisLine: { lineStyle: { color: C.axis } },
        axisLabel: { color: C.axisText, fontSize: 11 },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        name: '较 9/30 变化 %',
        nameTextStyle: { color: C.text3, fontSize: 11 },
        axisLine: { show: false },
        axisLabel: { color: C.axisText, fontSize: 11, formatter: '{value}%' },
        splitLine: { lineStyle: { color: C.grid } },
      },
      series,
    });
  }, [rows]);

  return <div ref={containerRef} className="since-canvas" />;
}
