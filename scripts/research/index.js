import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import * as api from '../../api/index.js';
import { collectPages } from '../../api/request.js';
import { readAnnual, renderPage } from '../../tools/annual.js';
import { analysisNames, compare } from '../../tools/finance.js';
import { identify, today, validDate, yearsBefore, annualPath, annualStatus, scanEvents, mergeEvents } from './materials.js';
import { financials } from './financials.js';

const usage = `npm run research -- <命令> <公司简称或代码> [选项]
  prepare | quote | holders | info | segments | indicators | estimates
  dividend | buyback | shares | financing | valuation-history [--from 日期 --to 日期]
  ${analysisNames.join(' | ')}
  compare 公司1 公司2 ...   财务选期：--years 5 或 --quarters 12 --mode quarter|ttm|ytd，--as-of 日期
  annual status|download|toc|read|search|pages|view 公司 [主题、关键词或页码]
  events 公司 | events update 公司 (从 stdin 读取 JSON)
  --format md|json  --view summary|detail|raw。详见 scripts/research/README.md`;

const history = ['dividend','buyback','shares','financing','valuation-history'];
const views = ['format','view'];
const timing = ['mode','quarters','years','as-of'];
const flags = {
  prepare: views, quote: views, holders: views, info: views, segments: views, estimates: views, indicators: [...views,'period'],
  compare: [...views, ...timing], events: views, 'events update': ['format'],
  'annual status': ['format','as-of'], 'annual download': ['format','year'],
  'annual toc': ['format'], 'annual pages': ['format'], 'annual view': [],
  'annual read': ['format','pages','limit','context'], 'annual search': ['format','pages','limit','context'],
};
for (const key of history) flags[key] = [...views,'from','to'];
for (const key of analysisNames) flags[key] = [...views,...(key === 'quarterly' ? ['quarters','as-of'] : timing)];

function parse(args) {
  let cmd = args.shift();
  if (cmd === 'annual' || (cmd === 'events' && args[0] === 'update')) cmd += ' ' + args.shift();
  if (!Object.hasOwn(flags,cmd)) throw new Error(usage);
  const options = Object.fromEntries(flags[cmd].map(k => [k, { type: 'string' }]));
  const { positionals: names, values: opt } = parseArgs({ args, options, allowPositionals: true });
  const needsArg = /^annual (read|search|view|pages)$/.test(cmd);
  if (cmd === 'compare' ? names.length < 2 : names.length !== (needsArg ? 2 : 1)) throw new Error(usage);
  if (!['md','json'].includes(opt.format ?? 'md') || !['summary','detail','raw'].includes(opt.view ?? 'summary')) throw new Error(usage);
  for (const [field,max] of Object.entries({ years: 30, quarters: 80, limit: 200, context: 5000 })) {
    if (opt[field] === undefined) continue;
    if (!/^[1-9]\d*$/.test(opt[field]) || Number(opt[field]) > max) throw new Error(`${field} 取值 1 到 ${max}`);
    opt[field] = Number(opt[field]);
  }
  if (opt.year !== undefined && !/^20\d{2}$/.test(opt.year)) throw new Error('年报年份无效');
  if (cmd === 'quarterly') opt.mode = 'quarter';
  if (cmd === 'compare' && opt.view === 'raw') throw new Error('比较使用 summary 或 detail，原表请按公司查询');
  return { cmd, names, opt };
}

function selection(rows, view, limit = 10) {
  if (!rows?.length) return { rows: [], warnings: ['未取得区间明细，请查原始公告，不代表没有发生'] };
  const subset = view === 'summary' || !view ? rows.slice(0,limit) : rows;
  return { total: rows.length, rows: view === 'raw' ? subset : subset.map(row =>
    Object.fromEntries(Object.entries(row).filter(([key,v]) => v != null && key !== 'raw'))) };
}

async function query(cmd, c, opt) {
  const { code } = c;
  if (cmd === 'quote') {
    const q = await api.getQuote(code);
    if (q.code !== code.slice(0,6) || !q.timestamp) throw new Error('行情主体或时间无法确认');
    return { units: '价格元，市值亿元，成交额万元，成交量手，涨跌幅及换手率 %', ...selection([q], opt.view) };
  }
  if (cmd === 'holders') {
    const [counts, top, free] = await Promise.all([api.getHolderNumberTrend(code),api.getTopHolders(code),api.getTopFreeHolders(code)]);
    return { counts: selection(counts,opt.view,4), top: selection(top,opt.view), free: selection(free,opt.view) };
  }
  if (cmd === 'info') return selection([await api.getCompanyProfile(c)],opt.view);
  if (cmd === 'segments') return selection(await api.getSegments(c),opt.view,20);
  if (cmd === 'indicators') {
    const reportType = opt.period ?? '年报';
    if (!['年报','中报','一季报','三季报'].includes(reportType)) throw new Error('主要指标需指定年报、中报、一季报或三季报');
    const rows = await collectPages(page => api.getStockMainFinanceData(code,{ reportType,page }));
    if (rows.some(r => api.stockCode(r.SECUCODE || r.SECURITY_CODE) !== code || r.REPORT_TYPE !== reportType)) throw new Error('主要指标主体或报告期不符');
    return { note: '主要指标接口，禁止和三表混拼', ...selection(rows,opt.view,5) };
  }
  if (cmd === 'estimates') {
    const rows = await collectPages(pageNumber => api.getOrgForecast(code,{ pageNumber, sortColumns: 'PUBLISH_DATE', sortTypes: '-1' }));
    return selection(rows,opt.view);
  }
  if (history.includes(cmd)) {
    const to = validDate(opt.to ?? today()), from = validDate(opt.from ?? yearsBefore(to,5));
    if (from > to) throw new Error('起始日期晚于结束日期');
    const { rows, warnings = [] } = cmd === 'financing' ? await api.getFinancing(c,from,to) :
      { rows: await api.getHistory(c, cmd === 'valuation-history' ? 'valuation' : cmd,from,to) };
    const result = selection(rows,opt.view);
    return { from,to,...result,warnings: [...warnings,...(result.warnings || [])] };
  }
  throw new Error(usage);
}

async function events(c, opt) {
  const result = await scanEvents(c);
  for (const source of [result.notices,result.events]) {
    if (!source.rows) continue;
    source.total = source.rows.length;
    if ((!opt.view || opt.view === 'summary') && source.total > 10) {
      source.rows = source.rows.slice(0,10);
      delete source.digest;
      source.note = '仅预览，请用 events --view detail 审核完整候选';
    }
  }
  return result;
}

async function prepare(c,opt) {
  const tasks = { annual: annualStatus(c,today()), events: events(c,opt), overview: financials(c,'overview',opt),
    recent: financials(c,'quarterly',{ ...opt, mode: 'quarter', quarters: 2 }),
    quote: query('quote',c,opt), holders: query('holders',c,opt) };
  const results = await Promise.allSettled(Object.values(tasks));
  return Object.fromEntries(Object.keys(tasks).map((k,i) => [k, results[i].status === 'fulfilled' ? results[i].value :
    { error: results[i].reason.message, action: '补查官方披露；不作零值' }]));
}

async function run(cmd,names,opt) {
  const c = await identify(names[0]);
  if (cmd === 'compare') {
    const companies = [c,...await Promise.all(names.slice(1).map(identify))];
    if (new Set(companies.map(x => x.code)).size !== companies.length) throw new Error('比较样本重复');
    const samples = await Promise.all(companies.map(x => financials(x,'overview',opt)));
    if (new Set(samples.map(x => x.special)).size > 1) throw new Error('金融与实业口径不可直接合并');
    const rows = compare(samples);
    return { rows, samples, warnings: rows.length ? [] : ['没有可比的共同期间'] };
  }
  const result = { company: c };
  if (cmd === 'prepare') result.data = await prepare(c,opt);
  else if (cmd === 'events') result.data = await events(c,opt);
  else if (cmd === 'events update') result.data = await mergeEvents(c,JSON.parse(readFileSync(0,'utf8')));
  else if (cmd.startsWith('annual ')) {
    const action = cmd.split(' ')[1];
    if (action === 'view') {
      if (!/^[1-9]\d*$/.test(names[1]) || process.stdout.isTTY) throw new Error('请给出物理页码并将 PNG 重定向到临时文件');
      return renderPage(annualPath(c),Number(names[1]));
    }
    result.data = ['status','download'].includes(action) ?
      await annualStatus(c,validDate(opt['as-of'] ?? today()),action === 'download',opt.year) :
      await readAnnual(annualPath(c),action,names[1],opt);
  } else if (analysisNames.includes(cmd)) result.data = await financials(c,cmd,opt);
  else result.data = await query(cmd,c,opt);
  return result;
}

const cell = v => (v == null ? '缺项' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll('|','\\|').replace(/\r?\n/g,'<br/>');
function markdown(data, title, level = 1) {
  const lines = [`${'#'.repeat(Math.min(level,6))} ${title}`, ''];
  if (Array.isArray(data) && data.length && data.every(x => x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every(v => v == null || typeof v !== 'object'))) {
    const keys = [...new Set(data.flatMap(Object.keys))];
    lines.push(keys.join(' | '),keys.map(() => '---').join(' | '),...data.map(r => keys.map(k => cell(r[k])).join(' | ')));
  } else {
    for (const [k,v] of Object.entries(data)) {
      if (v && typeof v === 'object') {
        if (Object.keys(v).length) lines.push('',markdown(v,k,level+1));
      } else lines.push(`- ${k}: ${cell(v)}`);
    }
  }
  return lines.join('\n');
}

try {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help')) console.log(usage);
  else {
    const { cmd,names,opt } = parse(args);
    const data = await run(cmd,names,opt);
    if (Buffer.isBuffer(data)) process.stdout.write(data);
    else console.log(opt.format === 'json' ? JSON.stringify(data,null,2) : markdown(data,cmd));
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
