import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const legacyRoot = path.join(root, 'old/doc/知识库/宏观/中国');
const dataRoot = path.join(root, 'data/宏观/中国');
const docRoot = path.join(root, 'doc/知识库/宏观/中国');

const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true });
const write = (file, content) => {
  mkdir(path.dirname(file));
  fs.writeFileSync(file, `${content.trim()}\n`, 'utf8');
};
const read = (file) => fs.readFileSync(file, 'utf8');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory()
    ? files(path.join(dir, entry.name))
    : entry.name.endsWith('.md') ? [path.join(dir, entry.name)] : []);

function parseTableLine(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function isSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function parseTables(markdown) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const heading = [];
  const result = [];
  for (let index = 0; index < lines.length - 2; index += 1) {
    const line = lines[index];
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      heading.length = headingMatch[1].length - 1;
      heading.push(headingMatch[2].replace(/\s+#+\s*$/, '').trim());
    }
    if (!line.includes('|') || !isSeparator(lines[index + 1])) continue;
    const columns = parseTableLine(line);
    const rows = [];
    index += 2;
    while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
      rows.push(parseTableLine(lines[index]));
      index += 1;
    }
    result.push({
      title: heading.at(-1) || '',
      columns,
      rows,
    });
    index -= 1;
  }
  return result;
}

function stripMarkdown(value) {
  return String(value ?? '')
    .replace(/\*\*/g, '')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function parseValue(value) {
  const raw = stripMarkdown(value);
  if (!raw || raw === '—' || raw === '-' || raw === '—*') return null;
  const exact = raw.match(/^[+]?(-?\d[\d,]*(?:\.\d+)?)%?$/);
  if (exact) return Number(exact[1].replaceAll(',', ''));
  return raw;
}

const aliases = new Map([
  ['月份', 'month'], ['期间', 'period'], ['年份', 'year'], ['日期', 'date'],
  ['同比', 'yoy'], ['环比', 'mom'], ['累计同比', 'cumulative_yoy'],
  ['累计', 'cumulative'], ['备注', 'note'], ['趋势', 'trend'],
  ['指标', 'indicator'], ['项目', 'item'], ['分类', 'category'], ['行业', 'industry'],
  ['金额', 'amount'], ['数值', 'value'], ['数据', 'value'],
]);

function columnKey(label, used) {
  const clean = stripMarkdown(label).replace(/（.*?）|\(.*?\)/g, '').trim();
  const base = aliases.get(clean) || clean
    .replace(/[\s/]+/g, '_').replace(/[：:]/g, '').replace(/[^\w\u4e00-\u9fff-]/g, '_')
    .replace(/^_+|_+$/g, '') || 'field';
  let key = base;
  let n = 2;
  while (used.has(key)) key = `${base}_${n++}`;
  used.add(key);
  return key;
}

function tableToDataset(table, source, sourceGroup, seq) {
  const used = new Set();
  const kept = table.columns.map((label, index) => ({ label, index }))
    .filter(({ label }) => !/信号|趋势|阶段特征|关键背景|核心事件|判断|观察|分析|解读|维护记录/.test(stripMarkdown(label)));
  const columns = kept.map(({ label }) => ({ key: columnKey(label, used), label }));
  const observations = table.rows.map((row) => Object.fromEntries(columns.map((column, index) => [
    column.key,
    parseValue(row[kept[index].index] ?? ''),
  ])));
  return {
    id: `${sourceGroup}_${String(seq).padStart(3, '0')}`,
    label: table.title || `表 ${seq}`,
    source,
    columns,
    observations,
  };
}

function sourceFiles(groups, mode = 'all') {
  return groups.flatMap((group) => {
    const dir = path.join(legacyRoot, group);
    return files(dir).filter((file) => {
      const relative = path.relative(dir, file);
      const canonical = relative === '历史年度.md' || relative === '2026/README.md';
      const monthly = /^2026\/2026-\d{2}\.md$/.test(relative);
      return mode === 'canonical' ? canonical : mode === 'detail' ? monthly : canonical || monthly;
    });
  });
}

function collectDatasets(groups, filter = () => true, mode = 'all') {
  const datasets = [];
  const urls = new Set();
  let sequence = 0;
  for (const file of sourceFiles(groups, mode)) {
    const relative = path.relative(legacyRoot, file);
    const text = read(file);
    for (const url of text.match(/https?:\/\/[^\s)）]+/g) || []) urls.add(url.replace(/[，。；]$/, ''));
    const dataText = text.split(/^## 解读\s*$/m)[0];
    for (const table of parseTables(dataText)) {
      if (/解读索引|维护记录|一句话核心判断|核心监测清单|更新日历|口径提醒|数据来源|目录结构/.test(table.title)) continue;
      if (!filter(table, relative)) continue;
      sequence += 1;
      datasets.push(tableToDataset(table, relative, groups.join('_'), sequence));
    }
  }
  return { datasets, urls: [...urls] };
}

function collectStructured(groups, filter = () => true) {
  const canonical = collectDatasets(groups, filter, 'canonical');
  const detail = collectDatasets(groups, filter, 'detail');
  return {
    datasets: canonical.datasets,
    details: detail.datasets,
    urls: [...new Set([...canonical.urls, ...detail.urls])],
  };
}

function monthsFromFilename(file) {
  const match = file.match(/2026-(\d{2})\.md$/);
  return match ? `2026-${match[1]}` : null;
}

function extractMonthlyIndicator(pattern, group) {
  const observations = [];
  for (const file of sourceFiles([group])) {
    const period = monthsFromFilename(file);
    if (!period) continue;
    for (const line of read(path.join(legacyRoot, file)).split('\n')) {
      const match = line.match(pattern);
      if (!match) continue;
      observations.push({ period, ...match.groups });
      break;
    }
  }
  return observations;
}

function extractAnalysis(file) {
  const text = read(file).replaceAll('\r\n', '\n');
  const quick = text.split(/^## 本期速览.*$/m)[1]?.split(/^## 本月数据.*$/m)[0] || '';
  const analysis = text.split(/^## 解读\s*$/m)[1]?.split(/^---\s*$/m)[0] || '';
  return cleanNarrative(`${quick}\n${analysis}`);
}

function cleanNarrative(text) {
  return text
    .split('\n')
    .filter((line) => !line.trim().startsWith('|') && !/^\s*\|?\s*:?-{2,}/.test(line))
    .join('\n')
    .replace(/\[([^\]]+)\]\((?!https?:\/\/)[^)]+\)/g, '$1')
    .replace(/(?:对应的)?\s*2026\/README\.md(?:滚动序列)?/g, '数据源')
    .replace(/README\.md/g, '数据源')
    .replace(/\*\*([^*]+)\*\*/g, '**$1**')
    .replace(/^## 本期速览.*$/m, '#### 核心判断')
    .replace(/^## 解读\s*$/m, '#### 分析')
    .replace(/<([^>\n]+)>/g, (_, value) => `&lt;${value}&gt;`)
    .trim();
}

function monthlyAnalysis(groups, selector = () => true) {
  const entries = [];
  for (const group of groups) {
    const dir = path.join(legacyRoot, group, '2026');
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((name) => /^2026-\d{2}\.md$/.test(name)).sort()) {
      const relative = `${group}/2026/${file}`;
      if (!selector(relative)) continue;
      const content = extractAnalysis(path.join(legacyRoot, relative));
      if (content) entries.push({ month: file.slice(0, 7), group, content });
    }
  }
  return entries.sort((a, b) => b.month.localeCompare(a.month) || a.group.localeCompare(b.group));
}

function analysisDocument(title, dataLink, entries, extra = '') {
  const byMonth = new Map();
  for (const entry of entries) {
    if (!byMonth.has(entry.month)) byMonth.set(entry.month, []);
    byMonth.get(entry.month).push(entry);
  }
  const blocks = [...byMonth.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, monthEntries]) => [
    `## ${month.slice(5)} 月`,
    `> 来源：旧知识库${monthEntries.map((entry) => `《${entry.group}》`).join('、')}的 ${month} 月文档；数据见 [${dataLink}](../../../../../data/宏观/中国/${dataLink})。`,
    monthEntries.map((entry) => monthEntries.length > 1
      ? [`### ${entry.group}`, entry.content].join('\n\n')
      : entry.content).join('\n\n'),
  ].join('\n\n')).join('\n\n');
  return `# ${title}｜2026 年\n\n> 本文件只保存分析判断；原始数据与序列统一维护在 \`data/宏观/中国/\` 下的 JSON 数据源。月度分析按月份倒序追加，数据表不在此重复。\n\n${extra}\n\n${blocks || '## 维护说明\n\n当前旧资料没有可独立迁移的月度分析，后续按本结构追加。'}`;
}

function writeJson(category, filename, description, collected, extra = {}) {
  const target = path.join(dataRoot, category, filename);
  write(target, JSON.stringify({
    schema: 'macro-source.v1',
    country: '中国',
    category,
    description,
    updated: '2026-12-24',
    coverage: '旧知识库已整理内容；未在旧资料出现的期间不补零。',
    sources: collected.urls,
    datasets: collected.datasets,
    details: collected.details || [],
    ...extra,
  }, null, 2));
}

function monthFromSource(source) {
  const match = String(source || '').match(/2026-(\d{2})\.md/);
  return match ? `2026-${match[1]}` : null;
}

function displayValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/\s+/g, ' ').trim();
}

function metricColumn(dataset) {
  return (dataset.columns || []).find((column) => ['核心指标', '指标', '项目', '分类', '指数', '行业', '品类'].includes(column.label));
}

function summaryRows(datasets) {
  const rows = [];
  for (const dataset of datasets) {
    const columns = dataset.columns || [];
    const identity = metricColumn(dataset);
    for (const observation of (dataset.observations || []).slice(0, identity ? 18 : 8)) {
      const identityValue = identity ? displayValue(observation[identity.key]) : displayValue(observation[columns[0]?.key]);
      if (!identityValue || identityValue === '—') continue;
      const values = columns
        .filter((column) => column !== identity && !['月份', '期间', '年份', '备注', '趋势', '说明', '信号'].includes(column.label))
        .map((column) => `${column.label}=${displayValue(observation[column.key])}`)
        .filter((value) => !value.endsWith('=—'))
        .join('；');
      rows.push(`| ${dataset.label} | ${identityValue} | ${values || '—'} |`);
      if (rows.length >= 36) return rows;
    }
  }
  return rows;
}

function overviewValues(datasets) {
  return datasets.slice(0, 3).map((dataset) => {
    const identity = metricColumn(dataset);
    const observation = (dataset.observations || [])[0];
    if (!observation) return null;
    const metric = identity ? displayValue(observation[identity.key]) : displayValue(observation[dataset.columns?.[0]?.key]);
    const value = (dataset.columns || [])
      .filter((column) => column !== identity && !['月份', '期间', '年份', '日期', '备注', '趋势', '说明', '信号'].includes(column.label))
      .map((column) => `${column.label}=${displayValue(observation[column.key])}`)
      .filter((item) => !item.endsWith('=—'))
      .join('；');
    const text = metric && metric !== '—' ? `${metric}（${value || '—'}）` : null;
    return text && text.length > 220 ? `${text.slice(0, 217)}...` : text;
  }).filter(Boolean).join('；');
}

function metricNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const match = String(value ?? '').replaceAll(',', '').match(/[-+]?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function monthDatasets(json, month) {
  return (json.details || []).filter((dataset) => monthFromSource(dataset.source) === month);
}

function monthlyMetrics(datasets) {
  const metrics = new Map();
  for (const dataset of datasets) {
    const identity = metricColumn(dataset);
    for (const observation of dataset.observations || []) {
      for (const column of dataset.columns || []) {
        if (['月份', '期间', '年份', '备注', '趋势', '说明', '信号', '较上月', '变化'].includes(column.label)) continue;
        const value = observation[column.key];
        const number = metricNumber(value);
        if (number === null) continue;
        const identityValue = identity ? displayValue(observation[identity.key]) : '';
        const datasetLabel = dataset.label.replace(/\s*[（(].*?[）)]/g, '').replace(/^\s*[一二三四五六七八九十]+[、.．]\s*/, '');
        const key = `${datasetLabel}|${identityValue}|${column.label}`;
        metrics.set(key, { label: `${identityValue || datasetLabel} · ${column.label}`, value, number });
      }
    }
  }
  return metrics;
}

function comparisonSentence(current, previous) {
  if (!previous) return '当前数据为该序列在本次迁移中的首个可比观察期，先记录水平，不做趋势外推。';
  const changes = [];
  const oldMetrics = monthlyMetrics(previous);
  for (const [key, metric] of monthlyMetrics(current)) {
    const old = oldMetrics.get(key);
    if (!old || old.number === metric.number) continue;
    const change = metric.number - old.number;
    changes.push({ ...metric, old: old.value, change, abs: Math.abs(change) });
  }
  changes.sort((a, b) => b.abs - a.abs);
  if (!changes.length) return '与上一个可比月份相比，当前可识别的同名数值没有变化；需结合更长序列判断趋势。';
  return changes.slice(0, 5).map((item) => `${item.label} ${displayValue(item.old)} → ${displayValue(item.value)}（${item.change > 0 ? '+' : ''}${item.change.toFixed(2)}）`).join('；');
}

function mainSeriesSentence(datasets) {
  const changes = [];
  for (const dataset of datasets || []) {
    const observations = dataset.observations || [];
    if (observations.length < 2) continue;
    const first = observations[0];
    const last = observations.at(-1);
    for (const column of dataset.columns || []) {
      if (['月份', '期间', '年份', '日期', '备注', '说明'].includes(column.label)) continue;
      const oldNumber = metricNumber(first[column.key]);
      const newNumber = metricNumber(last[column.key]);
      if (oldNumber === null || newNumber === null || oldNumber === newNumber) continue;
      changes.push(`${dataset.label} · ${column.label} ${displayValue(first[column.key])} → ${displayValue(last[column.key])}`);
    }
  }
  return changes.slice(0, 6).join('；') || '当前主序列的首尾可比数值没有变化，暂不做方向判断。';
}

function structureSentence(datasets) {
  const values = [];
  for (const dataset of datasets || []) {
    const identity = metricColumn(dataset);
    for (const observation of (dataset.observations || []).slice(0, 4)) {
      const metric = identity ? displayValue(observation[identity.key]) : displayValue(observation[dataset.columns?.[0]?.key]);
      const valueColumn = (dataset.columns || []).find((column) => column !== identity && !['月份', '期间', '年份', '日期', '备注', '趋势', '说明', '信号'].includes(column.label));
      if (metric && metric !== '—' && valueColumn) values.push(`${metric}=${displayValue(observation[valueColumn.key])}`);
      if (values.length >= 5) return values.join('；');
    }
  }
  return values.join('；') || '当前没有可比较的分项读数。';
}

function analysisFromJson(category, filename, title, extra = '') {
  const json = JSON.parse(read(path.join(dataRoot, category, filename)));
  const grouped = new Map();
  for (const dataset of json.details || []) {
    const month = monthFromSource(dataset.source);
    if (!month) continue;
    if (!grouped.has(month)) grouped.set(month, []);
    grouped.get(month).push(dataset);
  }
  const months = [...grouped.keys()].sort((a, b) => b.localeCompare(a));
  if (!months.length) {
    const rows = summaryRows(json.datasets || []).join('\n');
    return `# ${title}｜2026 年\n\n> 本文件由 data/宏观/中国/${category}/${filename} 直接生成。数据表先于分析要点，分析只使用该 JSON 中的结构化数据。\n\n${extra}\n\n## 数据汇总\n\n| 数据集 | 指标 | 读数 |\n| --- | --- | --- |\n${rows || '| — | — | 当前没有可展示的结构化数据 |'}\n\n## 分析要点\n\n1. **数据范围**：当前数据源包含 ${json.datasets?.length || 0} 组主序列。\n\n2. **序列变化**：${mainSeriesSentence(json.datasets)}。\n\n3. **结构观察**：当前只对 JSON 已提供的首尾观察值作比较，新增季度或月度数据后可继续追加同口径分析。`;
  }
  const sections = months.map((month, index) => {
    const datasets = grouped.get(month);
    const previousMonth = months[index + 1];
    const previous = previousMonth ? grouped.get(previousMonth) : null;
    const rows = summaryRows(datasets).join('\n');
    const names = datasets.slice(0, 5).map((dataset) => dataset.label).join('、');
    return [
      `## ${month.slice(5)} 月`,
      `### 本期数据`,
      `| 数据集 | 指标 | 读数 |\n| --- | --- | --- |\n${rows || '| — | — | 本月没有可展示的结构化数据 |'}`,
      `### 分析要点`,
      `1. **数据范围**：本期包含 ${datasets.length} 组数据，核心序列包括 ${names || '未命名序列'}。累计值、单月值和截面值按数据源原口径分别保留。`,
      `2. **边际变化**：${comparisonSentence(datasets, previous)}`,
      `3. **结构观察**：${structureSentence(datasets)}。`,
    ].join('\n\n');
  }).join('\n\n');
  return `# ${title}｜2026 年\n\n> 本文件由 data/宏观/中国/${category}/${filename} 直接生成。每个月先列数据，再给出仅基于本期和上期数据的分析要点。\n\n${extra}\n\n${sections || '## 维护说明\n\n当前数据源没有月度细项，待数据补充后生成月度分析。'}`;
}

const configs = [
  { category: '经济景气', file: 'pmi.json', title: '经济景气', groups: ['PMI'], desc: '制造业、非制造业和综合 PMI 序列。' },
  { category: '生产供给', file: 'production.json', title: '生产供给', groups: ['工业增加值'], desc: '规模以上工业增加值、行业和主要产品生产序列。' },
  { category: '消费', file: 'consumption.json', title: '消费', groups: ['社零'], desc: '社会消费品零售总额、商品分品类和服务消费相关序列。' },
  { category: '对外经济', file: 'external.json', title: '对外经济', groups: ['外贸'], desc: '货物贸易人民币和美元计价序列、贸易方式、伙伴和商品结构。' },
  { category: '企业经营', file: 'industrial-profits.json', title: '企业经营', groups: ['工业企业利润'], desc: '规模以上工业企业收入、利润、利润率、库存和应收等序列。' },
  { category: '货币与金融', file: 'monetary-finance.json', title: '货币与金融', groups: ['央行'], desc: '货币供应量、社会融资、贷款、存款、利率和跨境相关序列。' },
  { category: '财政与政府债务', file: 'fiscal-debt.json', title: '财政与政府债务', groups: ['财政部'], desc: '一般公共预算、政府性基金、专项债和地方政府债务序列。' },
];

for (const config of configs) {
  const collected = collectStructured(config.groups);
  writeJson(config.category, config.file, config.desc, collected);
}

const prices = collectStructured(['CPI', 'PPI']);
writeJson('价格与通胀', 'prices.json', 'CPI、核心 CPI、PPI、PPIRM 及价格分项序列。', prices);

const realEstateFilter = (table) => /房地|销售|库存|到位资金|房价|开发投资|新建商品房/.test(`${table.title} ${table.columns.join(' ')}`);
const fixedInvestmentFilter = (table) => !realEstateFilter(table);
writeJson('投资', 'fixed-investment.json', '固定资产投资、制造业投资、基础设施投资、民间投资及季调环比序列。', collectStructured(['投资'], fixedInvestmentFilter));
writeJson('房地产', 'real-estate.json', '房地产开发、建设、销售、库存、到位资金和 70 城房价序列。', collectStructured(['投资'], realEstateFilter));

const gdpData = {
  datasets: [{
    id: 'gdp_quarterly_2026',
    label: '国内生产总值增速',
    source: '总览/2026年8月.md、总览/2026年12月.md',
    columns: [{ key: 'period', label: '期间' }, { key: 'yoy', label: '同比增速（%）' }, { key: 'note', label: '备注' }],
    observations: [
      { period: '2026-Q1', yoy: 5.0, note: null },
      { period: '2026-Q2', yoy: 4.3, note: null },
      { period: '2026-Q3', yoy: 4.5, note: '季度环比 1.2%' },
      { period: '2026-前三季度', yoy: 4.6, note: '现价总量 1,071,071 亿元' },
    ],
  }],
};
writeJson('经济总量', 'gdp.json', 'GDP 总量与季度增速；当前仅迁移旧知识库已记录的 2026 年数据。', {
  datasets: [],
  details: [],
  urls: [],
}, {
  sources: ['总览/2026年8月.md', '总览/2026年12月.md'],
  datasets: gdpData.datasets,
});

const employment = collectStructured(['工业增加值'], (table) => /失业|服务业|就业|工作时间/.test(`${table.title} ${table.columns.join(' ')}`));
employment.datasets.push({
  id: 'employment_monthly_2026',
  label: '城镇调查失业率与服务业生产指数',
  source: '工业增加值/2026/2026-08.md 至 2026-11.md',
  columns: [{ key: 'period', label: '期间' }, { key: 'unemployment_rate', label: '城镇调查失业率（%）' }, { key: 'service_output_yoy', label: '服务业生产指数同比（%）' }],
  observations: [
    { period: '2026-08', unemployment_rate: 5.3, service_output_yoy: 4.1 },
    { period: '2026-09', unemployment_rate: 5.2, service_output_yoy: 4.8 },
    { period: '2026-10', unemployment_rate: 5.1, service_output_yoy: 4.6 },
    { period: '2026-11', unemployment_rate: 5.1, service_output_yoy: 4.3 },
  ],
});
writeJson('就业与居民收入', 'employment-income.json', '城镇调查失业率、服务业生产和就业相关序列；居民收入旧资料未形成独立数据表。', employment);

function extractSections(text, predicate) {
  const start = text.indexOf('## 解读');
  if (start < 0) return '';
  const body = text.slice(start).replace(/^## 解读\s*$/m, '');
  const parts = body.split(/(?=^### )/m);
  return parts.filter((part) => predicate(part)).join('\n\n').trim();
}

function realEstateAnalysis() {
  const entries = [];
  const dir = path.join(legacyRoot, '投资', '2026');
  for (const file of fs.readdirSync(dir).filter((name) => /^2026-\d{2}\.md$/.test(name)).sort()) {
    const text = read(path.join(dir, file));
    const content = cleanNarrative(extractSections(text, (part) => /地产|房地产|房价|销售|库存|房企|新房|二手/.test(part)));
    if (content) entries.push({ month: file.slice(0, 7), group: '投资（房地产部分）', content });
  }
  return entries.sort((a, b) => b.month.localeCompare(a.month));
}

const analysisConfigs = [
  ['经济总量', 'GDP', 'gdp.json', []],
  ['经济景气', '经济景气', 'pmi.json', ['PMI']],
  ['生产供给', '生产供给', 'production.json', ['工业增加值']],
  ['消费', '消费', 'consumption.json', ['社零']],
  ['投资', '投资', 'fixed-investment.json', ['投资']],
  ['房地产', '房地产', 'real-estate.json', []],
  ['对外经济', '对外经济', 'external.json', ['外贸']],
  ['价格与通胀', '价格与通胀', 'prices.json', ['CPI', 'PPI']],
  ['企业经营', '企业经营', 'industrial-profits.json', ['工业企业利润']],
  ['就业与居民收入', '就业与居民收入', 'employment-income.json', ['工业增加值']],
  ['货币与金融', '货币与金融', 'monetary-finance.json', ['央行']],
  ['财政与政府债务', '财政与政府债务', 'fiscal-debt.json', ['财政部']],
];

for (const [category, title, link, groups, extra] of analysisConfigs) {
  if (category === '货币与金融') continue;
  write(path.join(docRoot, category, '2026.mdx'), analysisFromJson(category, link, title, extra || ''));
}

await import('./renderMacroMonetary.mjs');

function yearFromName(name) {
  const match = name.match(/(?:^|[^0-9])(20\d{2})(?:[^0-9]|$)/);
  return match ? match[1] : '长期';
}

const policyFiles = files(path.join(legacyRoot, '政策')).filter((file) => !/README\.md$/.test(file));
const policyByYear = new Map();
for (const file of policyFiles) {
  const year = yearFromName(path.basename(file));
  const text = read(file);
  const heading = text.match(/^#\s+(.+)$/m)?.[1] || path.basename(file, '.md');
  const body = text.replace(/^#\s+.+$/m, '').trim();
  if (!policyByYear.has(year)) policyByYear.set(year, []);
  policyByYear.get(year).push({ heading, body, source: path.relative(legacyRoot, file) });
}
for (const [year, entries] of [...policyByYear.entries()].sort()) {
  const content = entries.sort((a, b) => a.source.localeCompare(b.source, 'zh')).map((entry) => [
    `## ${entry.heading}`,
    `> 来源文件：${entry.source}`,
    cleanNarrative(entry.body),
  ].join('\n\n')).join('\n\n');
  write(path.join(docRoot, '政策研究', `${year}.mdx`), `# 中国宏观政策研究｜${year}\n\n> 本文件按年份汇总政策事件与分析。政策文本不并入统计数据 JSON；数据影响在各宏观板块年度分析中讨论。\n\n${content}`);
}

const overviewRows = [];
for (const config of analysisConfigs) {
  const json = JSON.parse(read(path.join(dataRoot, config[0], config[2])));
  const details = json.details || [];
  const latestMonth = details.map((dataset) => monthFromSource(dataset.source)).filter(Boolean).sort().at(-1);
  const latest = latestMonth ? details.filter((dataset) => monthFromSource(dataset.source) === latestMonth) : json.datasets || [];
  const values = overviewValues(latest);
  overviewRows.push(`| ${config[1]} | ${latestMonth || '主序列'} | ${values || '—'} |`);
}
write(path.join(docRoot, '宏观总览', '2026.mdx'), `# 中国宏观总览｜2026 年\n\n> 本文件由各板块 JSON 汇总生成。先列跨板块最新数据，再列基于这些数据的观察；不引用旧总览文档。\n\n## 最新数据\n\n| 板块 | 最新期间 | 核心读数 |\n| --- | --- | --- |\n${overviewRows.join('\n')}\n\n## 分析要点\n\n1. **数据覆盖**：本总览汇集 ${analysisConfigs.length} 个数据板块；各板块的详细数据和月度分析仍以对应年度文档为准。\n\n2. **口径处理**：月度、季度、累计和期末余额不在总览中互相替代，跨板块比较时保留各 JSON 的原始期间字段。\n\n3. **后续维护**：新数据先写入板块 JSON，再刷新本表；总览不单独维护一套重复数字。`);

write(path.join(docRoot, 'README.mdx'), `# 中国宏观研究\n\n本目录按研究功能组织，数据与分析分离。\n\n## 数据层\n\n机器可读数据统一在 [data/宏观/中国](../../../../data/宏观/中国)；每个 JSON 只维护事实、期间、单位、来源和口径，不写主观判断。\n\n## 分析层\n\n| 板块 | 年度分析 | 数据源 |\n| --- | --- | --- |\n| 经济总量 | [2026](经济总量/2026.mdx) | [GDP](../../../../data/宏观/中国/经济总量/gdp.json) |\n| 经济景气 | [2026](经济景气/2026.mdx) | [PMI](../../../../data/宏观/中国/经济景气/pmi.json) |\n| 生产供给 | [2026](生产供给/2026.mdx) | [production.json](../../../../data/宏观/中国/生产供给/production.json) |\n| 消费 | [2026](消费/2026.mdx) | [consumption.json](../../../../data/宏观/中国/消费/consumption.json) |\n| 投资 | [2026](投资/2026.mdx) | [fixed-investment.json](../../../../data/宏观/中国/投资/fixed-investment.json) |\n| 房地产 | [2026](房地产/2026.mdx) | [real-estate.json](../../../../data/宏观/中国/房地产/real-estate.json) |\n| 对外经济 | [2026](对外经济/2026.mdx) | [external.json](../../../../data/宏观/中国/对外经济/external.json) |\n| 价格与通胀 | [2026](价格与通胀/2026.mdx) | [prices.json](../../../../data/宏观/中国/价格与通胀/prices.json) |\n| 企业经营 | [2026](企业经营/2026.mdx) | [industrial-profits.json](../../../../data/宏观/中国/企业经营/industrial-profits.json) |\n| 就业与居民收入 | [2026](就业与居民收入/2026.mdx) | [employment-income.json](../../../../data/宏观/中国/就业与居民收入/employment-income.json) |\n| 货币与金融 | [2026](货币与金融/2026.mdx) | [monetary-finance.json](../../../../data/宏观/中国/货币与金融/monetary-finance.json) |\n| 财政与政府债务 | [2026](财政与政府债务/2026.mdx) | [fiscal-debt.json](../../../../data/宏观/中国/财政与政府债务/fiscal-debt.json) |\n| 政策研究 | [2026](政策研究/2026.mdx) | 不适用 |\n| 宏观总览 | [2026](宏观总览/2026.mdx) | 不适用 |\n\n## 维护规则\n\n- 新发布的数据先更新对应 JSON，再在该板块年度 MDX 的月份段落追加分析。\n- 缺失值使用 null 或不写观察值，不用 0 代替。\n- 累计值、单月值、推算值和修订值必须在字段或备注中区分。\n- 数据来源以官方发布为主，原旧文档中的二手转述只作为迁移痕迹保留。`);

write(path.join(dataRoot, 'README.md'), `# 中国宏观数据源\n\n本目录是中国宏观研究的数据层，按研究板块维护 JSON。分析文档在 doc/知识库/宏观/中国，不在 JSON 中混入判断。\n\n## JSON 结构\n\n每个文件包含 schema、category、updated、sources、datasets 和 details。datasets 保存滚动主序列与历史序列，details 保存月度截面细项；两者都由列定义和观察值组成。无法从旧资料可靠还原的字段保留原字符串或使用 null。\n\n## 覆盖范围\n\n本次迁移覆盖旧知识库已整理内容，主体为 2026 年 1—11 月；工业企业利润和财政收支分别截至 1—10 月。就业与居民收入仅迁移出失业率及服务业生产相关数据，居民收入序列未在旧资料中独立整理。未出现的数据不补零，后续按官方发布逐期追加。`);

console.log('Macro China migration complete.');
