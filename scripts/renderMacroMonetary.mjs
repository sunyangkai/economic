import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const sourceFile = path.join(root, 'data/宏观/中国/货币与金融/monetary-finance.json');
const targetFile = path.join(root, 'doc/知识库/宏观/中国/货币与金融/2026.mdx');
const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));

const monthlyDatasets = source.datasets.slice(0, 4);
const money = new Map(monthlyDatasets[0].observations.map((row) => [row.month, row]));
const social = new Map(monthlyDatasets[1].observations.map((row) => [row.month, row]));
const loans = new Map(monthlyDatasets[2].observations.map((row) => [row.month, row]));
const deposits = new Map(monthlyDatasets[3].observations.map((row) => [row.month, row]));
const months = monthlyDatasets[0].observations.map((row) => row.month);

function monthNumber(month) {
  return Number(month.match(/\d+/)?.[0] || 0);
}

function detailRows(month) {
  const monthCode = String(monthNumber(month)).padStart(2, '0');
  return source.details
    .filter((dataset) => dataset.source.includes(`2026-${monthCode}`))
    .flatMap((dataset) => dataset.observations || []);
}

function rateValue(month, indicator) {
  const row = detailRows(month).find((item) => item.indicator === indicator);
  if (!row) return null;
  const key = `${monthNumber(month)}_月`;
  return row[key] ?? null;
}

function display(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number') return value.toLocaleString('zh-CN');
  return String(value).replace(/\s+/g, ' ').trim();
}

function pct(value) {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'number' ? `${value}%` : display(value);
}

function monthlyRow(month) {
  const m = money.get(month);
  const s = social.get(month);
  const l = loans.get(month);
  const d = deposits.get(month);
  return [
    month,
    pct(m?.M2_同比),
    pct(m?.M1_同比),
    display(m?.['M1-M2_剪刀差']),
    display(s?.社融增量),
    display(l?.当月新增),
    pct(l?.余额同比),
    display(d?.当月新增),
    display(rateValue(month, '同业拆借加权平均利率')),
    display(rateValue(month, '质押式回购加权平均利率')),
  ];
}

function table(monthIndex) {
  const header = '| 月份 | M2 同比 | M1 同比 | M1-M2 剪刀差 | 社融增量（亿） | 新增人民币贷款（亿） | 贷款余额同比 | 人民币存款新增（亿） | 同业拆借利率 | 质押式回购利率 |';
  const separator = '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |';
  const rows = months.slice(0, monthIndex + 1).map((month) => `| ${monthlyRow(month).join(' | ')} |`);
  return [header, separator, ...rows].join('\n');
}

const analysis = {
  '1 月': [
    '**金融条件**：年初信用和社会融资明显前置，货币总量保持较快增长，金融体系具备向实体投放资金的能力。',
    '**宏观关注**：年初放量本身有季节性，关键不在总量是否充足，而在后续贷款能否从银行体系进入企业投资、居民消费和房地产交易，形成持续的需求修复。',
  ],
  '2 月': [
    '**金融条件**：春节因素使单月融资自然回落，但 M1 相对 M2 的弱势有所缓和，货币活化程度没有继续恶化。',
    '**宏观关注**：当前更适合观察节后企业生产和居民消费恢复，而不宜用单月融资规模判断信用周期已经转弱；若后续企业贷款不能恢复，年初的总量支持仍可能停留在金融体系内部。',
  ],
  '3 月': [
    '**金融条件**：一季度末信用投放重新加速，社会融资和贷款同步放量；M2 增速虽较年初回落，但仍处于较高水平。',
    '**宏观关注**：融资脉冲对稳增长形成支持，但 M1-M2 剪刀差仍为负，说明资金活化和企业经营现金流改善尚未得到充分确认，后续要看信用扩张是否带来真实交易和投资。',
  ],
  '4 月': [
    '**金融条件**：单月新增贷款接近零，社会融资同步降至年内低位，货币总量没有收缩但信用派生明显放慢。',
    '**宏观关注**：核心问题从“有没有流动性”转向“有没有借款需求”。M1 相对 M2 继续走弱，提示企业和居民的资产负债表仍偏谨慎，金融条件宽松尚未充分传导为实体需求。',
  ],
  '5 月': [
    '**金融条件**：融资较 4 月恢复但力度有限，贷款余额增速基本稳定，存款继续增长，资金仍更多沉淀在存款端。',
    '**宏观关注**：金融体系对实体的支持没有中断，但信用扩张缺少明显加速度。需要关注企业是否愿意扩大资本开支，以及居民部门是否从增加存款转向消费和购房。',
  ],
  '6 月': [
    '**金融条件**：半年末信用投放和社会融资出现季节性回升，但 M1 增速回落、M1-M2 剪刀差重新走阔，货币活化仍偏弱。',
    '**宏观关注**：总量融资对经济形成托底，却没有同步带来足够强的交易活跃度。下半年政策重点需要从提供低成本资金，进一步转向改善资金进入有效需求的条件。',
  ],
  '7 月': [
    '**金融条件**：新增贷款转为负值，社会融资也明显放缓；资金利率继续处于较低水平，居民和企业存款出现阶段性流出。',
    '**宏观关注**：这更像是信用需求走弱，而非银行间流动性紧张。居民贷款净偿还、企业贷款转弱同时出现，说明房地产和企业部门的资产负债表修复仍是金融传导的主要约束。',
  ],
  '8 月': [
    '**金融条件**：新增贷款恢复正值，社融较 7 月改善，但贷款和 M2 增速仍在下行；居民存款从明显流出转为基本稳定，资金利率继续偏低。',
    '**宏观关注**：信用出现边际修复，但尚不足以构成趋势反转。融资改善更多体现为托底，居民部门的借贷意愿和企业部门的投资意愿仍需要连续数据确认。',
  ],
  '9 月': [
    '**金融条件**：三季度末融资明显反弹，企业中长期贷款成为主要支撑，居民贷款接近均衡，社融增量也回升。',
    '**宏观关注**：信用扩张的结构比总量更重要：企业融资修复快于居民融资，说明政策性和生产性资金先行，但内需、房地产和居民资产负债表仍未完全同步改善。',
  ],
  '10 月': [
    '**金融条件**：新增贷款和居民、企业存款都转弱，社融再次回落；资金利率下行，流动性价格并未显示出明显收紧。',
    '**宏观关注**：M1-M2 剪刀差阶段性收窄不能单独等同于需求回暖，因为信用投放和存款变化同时偏弱。当前更值得关注的是低利率环境下资金是否能够形成有效投资和消费，而不是金融市场利率本身。',
  ],
  '11 月': [
    '**金融条件**：信用投放小幅恢复，主要由企业中长期贷款支撑；居民贷款仍处于净偿还，社融增量和存量增速都偏弱，资金利率仍明显低于上年。',
    '**宏观关注**：金融条件总体宽松，但信用传导呈现“企业先行、居民滞后”的结构。企业融资改善尚需观察是否转化为产能利用率和投资改善，居民持续偿还贷款则继续指向房地产和内需修复偏慢。',
  ],
};

const sections = months.slice().reverse().map((month) => {
  const index = months.indexOf(month);
  return [
    `## ${month}`,
    `### 单月数据（1 月至 ${month}）`,
    '',
    table(index),
    '',
    '> 注：表内只列当年单月值，不列累计值。带“约”或“*”的值为原数据中的推算或估算；利率数据从 7 月起有可比记录，未提供月份保留“—”。',
    '',
    '### 宏观关注',
    analysis[month].join('\n\n'),
  ].join('\n');
}).join('\n\n');

const output = [
  '# 货币与金融｜2026 年',
  '',
  `> 数据源： [monetary-finance.json](../../../../data/宏观/中国/货币与金融/monetary-finance.json)。当前 JSON 最新可用期为 ${months.at(-1)}；每一期表格只展示 1 月至该期的单月数据，分析聚焦金融变化对应的宏观关注点。`,
  '',
  sections,
  '',
].join('\n');

fs.writeFileSync(targetFile, output, 'utf8');
