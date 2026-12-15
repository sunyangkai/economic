/**
 * 图表主题：ECharts 配置里**不写死颜色**，一律从这里按 CSS 变量取。
 *
 * 色板定义在 src/styles.css 的 :root（与页面同一套变量），ECharts 画在 canvas 上、
 * 没法直接用 CSS 变量，所以这里在组件重绘时读一次 getComputedStyle。
 *
 * 用法：
 *   import { chartColors } from '../utils/chartTheme.js';
 *   const C = chartColors();          // { up, down, axis, grid, text, ... }
 *   ... option = { textStyle: { color: C.text }, ... }
 *
 * 注意：变量名与 styles.css 的 --chart-* 保持一致；换主题只改 styles.css。
 */

const cache = new Map();

/** 读一个 CSS 变量的当前值；变量不存在时回退 fallback */
function readVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/**
 * 返回当前图表配色（每次调用都重新读，主题切换后无需刷新页面即可生效）。
 * @returns {{
 *   up: string, down: string, upSoft: string, downSoft: string,
 *   accent: string, gold: string, prev: string, ma: string[],
 *   axis: string, grid: string, text: string, text2: string, text3: string,
 *   tooltipBg: string, tooltipBorder: string, font: string, mono: string,
 *   upStrong: string, downStrong: string,
 * }}
 */
export function chartColors() {
  const ma = [5, 10, 20, 30, 60].map((n) => readVar(`--chart-ma-${n}`, '#7a4fa8'));
  const C = {
    up: readVar('--c-up', '#c0392b'),
    down: readVar('--c-down', '#1d7a56'),
    upStrong: readVar('--chart-up-strong', '#a3321f'),
    downStrong: readVar('--chart-down-strong', '#1d7a56'),
    upSoft: readVar('--chart-up-soft', 'rgba(192,57,43,.28)'),
    downSoft: readVar('--chart-down-soft', 'rgba(29,122,86,.28)'),
    accent: readVar('--c-accent', '#a3321f'),
    gold: readVar('--c-gold', '#b07d2b'),
    prev: readVar('--chart-prev', '#8b8375'),
    ma,
    axis: readVar('--chart-axis', 'rgba(58,48,32,.26)'),
    grid: readVar('--chart-grid', 'rgba(58,48,32,.1)'),
    card: readVar('--c-card', '#fbf8f2'),
    onAccent: readVar('--c-on-accent', '#ffffff'),
    text: readVar('--c-text', '#262117'),
    text2: readVar('--c-text-2', '#60594c'),
    text3: readVar('--c-text-3', '#8b8375'),
    tooltipBg: readVar('--chart-tooltip-bg', 'rgba(251,248,242,.98)'),
    tooltipBorder: readVar('--chart-tooltip-border', 'rgba(58,48,32,.25)'),
    bg: readVar('--c-bg', '#f4efe6'),
    font: readVar('--font-sans', '-apple-system, BlinkMacSystemFont, sans-serif'),
    mono: readVar('--font-mono', 'ui-monospace, SFMono-Regular, Menlo, monospace'),
    soft: readVar('--chart-soft', 'rgba(163,50,31,.14)'),
    axisText: readVar('--chart-axis-text', '#7a7263'),
    softStrong: readVar('--chart-soft-strong', 'rgba(163,50,31,.28)'),
  };
  cache.set('last', C);
  return C;
}

/** 把 #rrggbb 转成 rgba（ECharts 的 areaStyle 需要带透明度） */
export function hexToRgba(hex, alpha) {
  const h = String(hex || '').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return hex;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** 涨跌色：A 股惯例——正数用涨色、负数用跌色、空值用中性灰 */
export function trendChartColor(v, C = chartColors()) {
  if (v == null || !Number.isFinite(Number(v))) return C.text3;
  return Number(v) > 0 ? C.up : Number(v) < 0 ? C.down : C.text3;
}

export const lastChartColors = () => cache.get('last') || chartColors();
