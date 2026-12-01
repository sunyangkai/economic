#!/usr/bin/env node
/**
 * 沪深 A 股「合同负债」筛选器（命令行）
 *
 * 合同负债 = 资产负债表「合同负债」期末值，是客户已付款 / 已开票但公司尚未
 * 确认收入的金额，等同于「已锁定、待确认的收入池」。它同比大幅增长，通常意味着
 * 订单-预收-交付链条在向前推进；但因为口径是"时点数"，必须用**同时点同比**
 * （不是较年初）来避开季节性，并配合规模门槛与营收端交叉验证，否则会捞出一堆
 * 噪音（新上市、并表、基数极小、行业结算习惯）。
 *
 * ── 筛选口径（默认值，全部可用参数覆盖）──────────────────────────
 *   1. 期末合同负债 ≥ --min-cl（默认 2 亿元）——剔小额噪音
 *   2. 同比 ≥ --min-yoy（默认 50%）——同时点同比，2026-09-30 vs 2025-09-30
 *   3. 排除 ST / *ST / 退市整理
 *   4. 标记（不剔除）三类失真：总资产同比 > 150%（并表/重组为主）、
 *      上年同期 < 0.5 亿（基数极小）、上年同期无数据（新股）
 *
 * ── 质量指标（用于排序与解读，不是筛选条件）──────────────────────
 *   - 两年复合增速：用 2024-09-30 做第二基点，排除"单期脉冲"
 *   - 覆盖月数 = 合同负债 ÷（TTM 营业收入 / 12）= 已锁定收入相当于几个月的收入
 *     该值越高，说明预收越"厚"，但过高（>24 月）通常是长周期行业（船舶/装备）
 *     或结算习惯差异，须结合行业看
 *   - 营收同比：预收增而营收降，要区分"订单刚进来还没交付"与"预收是货款占用"
 *
 * ── 数据源 ───────────────────────────────────────────────────────
 *   api/contractLiab.js（东方财富 F10 批量口径），与单只股票接口同字段
 *
 * ── 用法 ─────────────────────────────────────────────────────────
 *   node scripts/contractLiabScreen.js                          # 默认口径，打印 TOP 60
 *   node scripts/contractLiabScreen.js --period 2026-09-30 --min-cl 5 --min-yoy 100
 *   node scripts/contractLiabScreen.js --out doc/知识库/数据/合同负债.csv --top 0
 *   node scripts/contractLiabScreen.js --no-cache               # 强制重新取数
 *
 * ── 参数 ─────────────────────────────────────────────────────────
 *   --period <date>    本期报告期（默认 2026-09-30）
 *   --prev <date>      上年同期（默认按本期年份 -1 推算）
 *   --base2 <date>     两年前同期，用于两年复合（默认按本期年份 -2 推算）
 *   --min-cl <亿>      期末合同负债下限（亿元，默认 2）
 *   --min-yoy <pct>    同比下限（%，默认 50）
 *   --sort <yoy|inc|cl|months>  排序字段（默认 inc 净增额）
 *   --top <n>          控制台显示前 n 条（默认 60；0 = 全部）
 *   --include-st       保留 ST 股
 *   --out <path>       导出 CSV（UTF-8 BOM）
 *   --json <path>      导出完整 JSON（含全部字段）
 *   --cache-dir <dir>  缓存目录（默认 .cache）
 *   --no-cache         忽略缓存重新取数
 *   --help             显示帮助
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fetchBalanceSheetBatch, fetchIndustryNameMap, fetchPerformanceMap } from '../api/contractLiab.js';

/* ───────────────────────── 参数解析 ───────────────────────── */

function parseArgs(argv) {
  const args = {
    period: '2026-09-30',
    prev: null,
    base2: null,
    minCl: 2,
    minYoy: 50,
    sort: 'inc',
    top: 60,
    includeST: false,
    out: null,
    json: null,
    cacheDir: '.cache',
    noCache: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`参数 ${a} 缺少值`);
      i += 1;
      return v;
    };
    switch (a) {
      case '--period': args.period = next(); break;
      case '--prev': args.prev = next(); break;
      case '--base2': args.base2 = next(); break;
      case '--min-cl': args.minCl = Number(next()); break;
      case '--min-yoy': args.minYoy = Number(next()); break;
      case '--sort': {
        const v = next();
        if (!['yoy', 'inc', 'cl', 'months'].includes(v)) throw new Error(`--sort 仅支持 yoy|inc|cl|months，收到: ${v}`);
        args.sort = v;
        break;
      }
      case '--top': args.top = Number(next()); break;
      case '--include-st': args.includeST = true; break;
      case '--out': args.out = next(); break;
      case '--json': args.json = next(); break;
      case '--cache-dir': args.cacheDir = next(); break;
      case '--no-cache': args.noCache = true; break;
      case '--help': case '-h': args.help = true; break;
      default: throw new Error(`未知参数: ${a}（用 --help 查看用法）`);
    }
  }
  if (!args.prev) args.prev = args.period.replace(/^(\d{4})/, (m) => String(Number(m) - 1));
  if (!args.base2) args.base2 = args.period.replace(/^(\d{4})/, (m) => String(Number(m) - 2));
  if (!Number.isFinite(args.minCl) || args.minCl < 0) throw new Error('--min-cl 必须是 ≥0 的数字');
  if (!Number.isFinite(args.minYoy)) throw new Error('--min-yoy 必须是数字');
  return args;
}

/** 上年年度报告期（用于 TTM 推算：本期累计 + 上年全年 - 上年同期累计） */
function prevYearEnd(period) {
  return period.replace(/^(\d{4})/, (m) => String(Number(m) - 1)).replace(/-\d{2}-\d{2}$/, '-12-31');
}

/* ───────────────────────── 纯计算 ───────────────────────── */

const isSTName = (n) => String(n || '').includes('ST') || String(n || '').startsWith('退');

/**
 * 组装横截面行
 * @param {object} input
 * @param {Map<string,object>} input.cur 本期 code -> {contractLiab,totalAssets,...}
 * @param {Map<string,object>} input.prev 上年同期
 * @param {Map<string,object>} [input.base2] 两年前同期
 * @param {Map<string,object>} input.perf 本期业绩（营收/净利）
 * @param {Map<string,object>} [input.perfPrevYear] 上年全年业绩（TTM 用）
 * @param {Map<string,object>} [input.perfPrevPeriod] 上年同期累计业绩（TTM 用）
 * @param {Map<string,string>} input.ind 行业名
 * @returns {Array<object>}
 */
export function buildRows({ cur, prev, base2 = new Map(), perf, perfPrevYear = new Map(), perfPrevPeriod = new Map(), ind = new Map() }) {
  const rows = [];
  const ttm = (code) => {
    const a = perf.get(code)?.revenue;
    const y = perfPrevYear.get(code)?.revenue;
    const l = perfPrevPeriod.get(code)?.revenue;
    if (a == null || y == null || l == null) return null;
    return a + y - l;
  };

  for (const [code, c] of cur) {
    const p = prev.get(code);
    if (!p || c.contractLiab == null || p.contractLiab == null) continue;
    // 期末为 0 / 负（异常）不构成"增长"样本
    if (!(p.contractLiab > 0)) continue;

    const yoy = (c.contractLiab / p.contractLiab - 1) * 100;
    const b = base2.get(code);
    const cagr2 = b && b.contractLiab > 0 ? (Math.pow(c.contractLiab / b.contractLiab, 1 / 2) - 1) * 100 : null;
    const t = ttm(code);
    const pf = perf.get(code) || {};

    rows.push({
      code,
      name: c.name,
      ind: ind.get(code) || '',
      contractLiab: c.contractLiab,
      prevContractLiab: p.contractLiab,
      increment: c.contractLiab - p.contractLiab,
      yoy,
      cagr2,
      totalAssets: c.totalAssets,
      ratio: c.totalAssets ? (c.contractLiab / c.totalAssets) * 100 : null,
      assetYoy: p.totalAssets > 0 ? (c.totalAssets / p.totalAssets - 1) * 100 : null,
      ttmRevenue: t,
      coverMonths: t && t > 0 ? (c.contractLiab / t) * 12 : null,
      revenue: pf.revenue ?? null,
      revYoy: pf.revYoy ?? null,
      netProfit: pf.netProfit ?? null,
      npYoy: pf.npYoy ?? null,
      noticeDate: c.noticeDate,
    });
  }
  return rows;
}

/** 失真标记（不剔除，只标注，交给人判断） */
export function qualityTags(r) {
  const t = [];
  if (r.assetYoy != null && r.assetYoy > 150) t.push('资产暴增(并表/重组)');
  if (r.prevContractLiab < 5e7) t.push('基期极小(同比失真)');
  if (r.cagr2 == null) t.push('无两年前基数');
  if (r.coverMonths != null && r.coverMonths >= 6) t.push('预收锁定≥6个月');
  if (r.revYoy != null && r.revYoy < 0) t.push('营收下滑');
  if (r.revYoy != null && r.revYoy >= 30) t.push('营收同步高增');
  return t;
}

/** 应用筛选条件 */
export function applyScreen(rows, { minCl, minYoy, includeST }) {
  return rows
    .filter((r) => (includeST ? true : !isSTName(r.name)))
    .filter((r) => r.contractLiab >= minCl * 1e8 && r.yoy >= minYoy)
    .map((r) => ({ ...r, tags: qualityTags(r) }));
}

const SORTERS = {
  inc: (a, b) => b.increment - a.increment,
  cl: (a, b) => b.contractLiab - a.contractLiab,
  yoy: (a, b) => b.yoy - a.yoy,
  months: (a, b) => (b.coverMonths ?? -1) - (a.coverMonths ?? -1),
};

/* ───────────────────────── 取数 + 缓存 ───────────────────────── */

async function mapWithCache(reportDate, kind, cacheDir, noCache) {
  const file = `${cacheDir}/cl-${kind}-${reportDate}.json`;
  if (!noCache && existsSync(file)) {
    return new Map(Object.entries(JSON.parse(readFileSync(file, 'utf8'))));
  }
  let entries;
  if (kind === 'balance') {
    entries = (await fetchBalanceSheetBatch(reportDate)).map((r) => [r.code, r]);
  } else if (kind === 'perf') {
    entries = [...(await fetchPerformanceMap(reportDate)).entries()];
  } else {
    throw new Error(`未知数据类型: ${kind}`);
  }
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, JSON.stringify(Object.fromEntries(entries)));
  return new Map(entries);
}

/* ───────────────────────── 输出 ───────────────────────── */

function printTable(rows, limit) {
  const fmt = (v, d = 0) => (v == null ? '—' : v.toFixed(d));
  const yi = (v) => (v == null ? '—' : (v / 1e8).toFixed(1));
  const show = limit > 0 ? rows.slice(0, limit) : rows;
  console.log('\n序号 代码   名称        合同负债  净增   同比   两年复合 覆盖月 占资产 资产同比 营收同比');
  show.forEach((r, i) => {
    console.log(
      String(i + 1).padStart(3),
      r.code,
      String(r.name).padEnd(6, '　'),
      yi(r.contractLiab).padStart(8) + '亿',
      yi(r.increment).padStart(7),
      fmt(r.yoy).padStart(6) + '%',
      fmt(r.cagr2).padStart(7) + '%',
      fmt(r.coverMonths, 1).padStart(6),
      fmt(r.ratio, 1).padStart(6) + '%',
      fmt(r.assetYoy).padStart(8) + '%',
      fmt(r.revYoy).padStart(7) + '%'
    );
  });
}

function writeCsv(path, rows) {
  const header = ['代码', '名称', '行业', '合同负债_亿元', '上年同期_亿元', '净增_亿元', '同比_%', '两年复合_%',
    '占总资产_%', '总资产同比_%', '覆盖月数', '营收同比_%', '归母净利_亿元', '归母净利同比_%', '公告日', '质量标记'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.code, r.name, r.ind,
      (r.contractLiab / 1e8).toFixed(2), (r.prevContractLiab / 1e8).toFixed(2), (r.increment / 1e8).toFixed(2),
      r.yoy?.toFixed(1) ?? '', r.cagr2?.toFixed(1) ?? '',
      r.ratio?.toFixed(2) ?? '', r.assetYoy?.toFixed(1) ?? '', r.coverMonths?.toFixed(1) ?? '',
      r.revYoy?.toFixed(1) ?? '', r.netProfit != null ? (r.netProfit / 1e8).toFixed(2) : '',
      r.npYoy?.toFixed(1) ?? '', r.noticeDate || '', r.tags.join('；'),
    ].map((v) => (String(v).includes(',') ? `"${v}"` : v)).join(','));
  }
  writeFileSync(path, '\uFEFF' + lines.join('\n'), 'utf8');
  console.log(`\n📄 CSV 已导出（${rows.length} 行）：${path}`);
}

/* ───────────────────────── 主流程 ───────────────────────── */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*?/, '').replace(/^ \* ?/gm, ''));
    return;
  }

  console.log(`⬇ 取数：本期 ${args.period} / 上年同期 ${args.prev} / 两年前 ${args.base2}`);
  const cur = await mapWithCache(args.period, 'balance', args.cacheDir, args.noCache);
  const prev = await mapWithCache(args.prev, 'balance', args.cacheDir, args.noCache);
  const base2 = await mapWithCache(args.base2, 'balance', args.cacheDir, args.noCache).catch(() => new Map());
  const perf = await mapWithCache(args.period, 'perf', args.cacheDir, args.noCache);
  const perfPrevYear = await mapWithCache(prevYearEnd(args.period), 'perf', args.cacheDir, args.noCache).catch(() => new Map());
  const perfPrevPeriod = await mapWithCache(args.prev, 'perf', args.cacheDir, args.noCache).catch(() => new Map());
  const ind = await fetchIndustryNameMap(args.period);

  const rows = buildRows({ cur, prev, base2, perf, perfPrevYear, perfPrevPeriod, ind });
  const hit = applyScreen(rows, args).sort(SORTERS[args.sort]);

  const sumYi = (arr, k) => arr.reduce((s, r) => s + r[k], 0) / 1e8;
  console.log(`\n样本 ${rows.length} 家（可比：本期与上年同期均有合同负债记录）`);
  console.log(`达标 ${hit.length} 家：期末 ≥ ${args.minCl} 亿 且 同比 ≥ ${args.minYoy}%`);
  console.log(`合计合同负债 ${sumYi(hit, 'contractLiab').toFixed(0)} 亿，净增 ${sumYi(hit, 'increment').toFixed(0)} 亿`);
  console.log(`其中失真标记：并表/重组 ${hit.filter((r) => r.tags.includes('资产暴增(并表/重组)')).length} 家、`
    + `基期极小 ${hit.filter((r) => r.tags.includes('基期极小(同比失真)')).length} 家`);

  printTable(hit, args.top);

  if (args.out) writeCsv(args.out, hit);
  if (args.json) {
    writeFileSync(args.json, JSON.stringify({ generatedAt: new Date().toISOString(), params: args, rows, hit }, null, 1));
    console.log(`📦 JSON 已导出：${args.json}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('❌', err.message);
    process.exit(1);
  });
}
