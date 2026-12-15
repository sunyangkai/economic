import { useEffect, useRef } from 'react';
import { chartColors, hexToRgba } from '../utils/chartTheme.js';
// 按需引入（tree-shaking），与 KlineChart / VolumeTrendChart 同一套路
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  AxisPointerComponent,
  TitleComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkLineComponent,
  AxisPointerComponent,
  TitleComponent,
  CanvasRenderer,
]);


const fmtYi = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(0));

/**
 * 14 只样本合计总份额走势：柱 = 合计份额（亿份），折线 = 环比变化（亿份）。
 *
 * 只画「当期有披露」的合计值，缺期不补零——补零会在图上造出不存在的赎回。
 *
 * @param {object} props
 * @param {Array<{date:string, total:number|null}>} props.rows pivotShares().rows（报告期倒序）
 */
export default function ShareTrendChart({ rows }) {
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
    if (!chart || !rows || rows.length === 0) return;

    const C = chartColors();
    const ACCENT = C.accent;
    const UP = C.up;
    const DOWN = C.down;

    // 报告期倒序 → 画图要正序。只画 14 只全覆盖的期数：
    // 早期只有个别老基金有披露，把那些点画进来会让曲线先低后高，等于编出一段「份额暴涨」。
    const data = [...rows].filter((r) => r.complete).reverse();
    if (data.length === 0) return;
    // 横轴标签：今日行显示「今日」，其余显示日期
    const dates = data.map((r) => (r.live ? '今日' : r.date));
    const totals = data.map((r) => Number(r.total.toFixed(1)));
    // 环比：相邻两点之差。今日这一点的「环比」跨的是「上一报告期 → 今天」，
    // 不是整季，tooltip 里要注明，免得被当成季度环比读
    const diffs = data.map((r, i) => (i === 0 ? null : Number((r.total - data[i - 1].total).toFixed(1))));
    const isLiveGap = data.map((r) => Boolean(r.live));

    chart.setOption({
      backgroundColor: 'transparent',
      title: {
        text: '14 只样本合计总份额',
        subtext: '柱：合计份额（亿份，金色 = 今日实时）　折线：环比变化（亿份）',
        left: 16,
        top: 10,
        textStyle: { color: C.text, fontSize: 14, fontWeight: 600 },
        subtextStyle: { color: C.text3, fontSize: 11 },
      },
      grid: { left: 64, right: 64, top: 72, bottom: 48 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: C.tooltipBg,
        borderColor: C.tooltipBorder,
        textStyle: { color: C.text, fontSize: 12 },
        formatter: (params) => {
          const idx = params[0]?.dataIndex ?? 0;
          const diff = diffs[idx];
          const tone = diff == null ? C.axisText : diff >= 0 ? UP : DOWN;
          const gapLabel = isLiveGap[idx] ? '较上期' : '环比';
          return `<div style="min-width:160px;font-size:12px;line-height:1.7">
            <div style="font-weight:600;margin-bottom:4px">${dates[idx]}${isLiveGap[idx] ? '（实时，未到季末）' : ''}</div>
            <div style="display:flex;justify-content:space-between;gap:16px">
              <span style="color:${C.axisText}">合计份额</span>
              <span style="color:${ACCENT}">${fmtYi(totals[idx])} 亿份</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:16px">
              <span style="color:${C.axisText}">${gapLabel}</span>
              <span style="color:${tone}">${diff == null ? '—' : `${diff > 0 ? '+' : ''}${diff} 亿份`}</span>
            </div>
          </div>`;
        },
      },
      legend: {
        right: 16,
        top: 16,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: C.text2, fontSize: 11 },
        data: ['合计份额', '环比变化'],
      },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: C.axis } },
        axisLabel: { color: C.axisText, fontSize: 11, rotate: dates.length > 10 ? 40 : 0 },
        axisTick: { show: false },
      },
      yAxis: [
        {
          type: 'value',
          name: '亿份',
          nameTextStyle: { color: C.text3, fontSize: 11 },
          axisLine: { show: false },
          axisLabel: { color: C.axisText, fontSize: 11 },
          splitLine: { lineStyle: { color: C.grid } },
        },
        {
          type: 'value',
          name: '环比',
          nameTextStyle: { color: C.text3, fontSize: 11 },
          axisLine: { show: false },
          axisLabel: { color: C.axisText, fontSize: 11 },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: '合计份额',
          type: 'bar',
          data: totals.map((v, i) => (isLiveGap[i]
            // 今日实时柱用另一种蓝并描边，与历史报告期柱区分（同一根柱其实是「半年内某一天」的值）
            ? { value: v, itemStyle: { color: C.gold, borderColor: C.gold, borderWidth: 1, borderRadius: [3, 3, 0, 0], opacity: 0.75 } }
            : v)),
          barMaxWidth: 26,
          itemStyle: { color: hexToRgba(C.accent, 0.65), borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '环比变化',
          type: 'line',
          yAxisIndex: 1,
          data: diffs,
          symbol: 'circle',
          symbolSize: 5,
          connectNulls: false,
          lineStyle: { color: C.gold, width: 2 },
          itemStyle: { color: C.gold },
          // 零轴参考线：一眼看出净申购 / 净赎回
          markLine: {
            silent: true,
            symbol: 'none',
            label: { show: false },
            lineStyle: { color: C.axis, type: 'dashed' },
            data: [{ yAxis: 0 }],
          },
        },
      ],
    });
  }, [rows]);

  return <div ref={containerRef} className="share-canvas" />;
}
