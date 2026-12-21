// 只计算历史合并报表；所有金额保持原精度，到展示时才换单位。
const finite = Number.isFinite;
const sum = (...values) => values.every(finite) ? values.reduce((a,b) => a+b, 0) : null;
const sub = (a,b) => finite(a) && finite(b) ? a-b : null;
const ratio = (a,b) => finite(a) && finite(b) && b > 0.01 ? a/b : null;
const mean = (a,b) => finite(a) && finite(b) ? (a+b)/2 : null;
const days = (a,b,n) => ratio(a,b) == null ? null : a/b*n;
const growth = (a,b) => a >= 0 && finite(a) && b > 0 ? ratio(a-b,b) : null;

export const quarterEnds = ['03-31','06-30','09-30','12-31'];
export function shift(date, quarters) {
  const index = Number(date.slice(0,4))*4 + quarterEnds.indexOf(date.slice(5)) + quarters;
  return `${Math.floor(index/4)}-${quarterEnds[index%4]}`;
}

export function checkStatements({ income: i, cash: c, balance: b }) {
  const errors = [], warnings = [];
  function check(name, actual, ...values) {
    const expected = sum(...values);
    if (!finite(actual) || !finite(expected)) warnings.push(`${name} 缺项，未核`);
    else if (Math.abs(actual-expected) > Math.max(0.05, Math.abs(actual)*1e-10)) {
      errors.push(`${name} 差额 ${actual-expected} 元`);
    }
  }
  check('资产与负债权益', b.TOTAL_ASSETS, b.TOTAL_LIABILITIES, b.TOTAL_EQUITY);
  check('利润归属', i.NETPROFIT, i.PARENT_NETPROFIT, i.MINORITY_INTEREST);
  check('现金首尾', c.END_CCE, c.BEGIN_CCE, c.CCE_ADD);
  check('现金净变动', c.CCE_ADD, c.NETCASH_OPERATE, c.NETCASH_INVEST, c.NETCASH_FINANCE, c.RATE_CHANGE_EFFECT);
  return { errors, warnings };
}

const incomeFields = `TOTAL_OPERATE_INCOME OPERATE_INCOME OPERATE_COST OPERATE_TAX_ADD SALE_EXPENSE MANAGE_EXPENSE RESEARCH_EXPENSE FINANCE_EXPENSE
  CREDIT_IMPAIRMENT_INCOME ASSET_IMPAIRMENT_INCOME FAIRVALUE_CHANGE_INCOME INVEST_INCOME OTHER_INCOME ASSET_DISPOSAL_INCOME
  OPERATE_PROFIT NONBUSINESS_INCOME NONBUSINESS_EXPENSE TOTAL_PROFIT INCOME_TAX NETPROFIT PARENT_NETPROFIT MINORITY_INTEREST DEDUCT_PARENT_NETPROFIT`.split(/\s+/);
const cashFields = `NETCASH_OPERATE NETCASH_INVEST NETCASH_FINANCE CONSTRUCT_LONG_ASSET SALES_SERVICES FA_IR_DEPR IA_AMORTIZE
  LPE_AMORTIZE USERIGHT_ASSET_AMORTIZE RECEIVE_LOAN_CASH PAY_DEBT_CASH ACCEPT_INVEST_CASH INVEST_PAY_CASH OBTAIN_SUBSIDIARY_OTHER`.split(/\s+/);

// 只对可加总流量差分。EPS、余额、累计百分比、同比字段不参与。
function flows(records, date, mode) {
  const current = records.get(date);
  const q = quarterEnds.indexOf(date.slice(5));
  const single = mode === 'quarter' && q !== 0;
  const rolling = mode === 'ttm' && q !== 3;
  const prior = records.get(shift(date, single ? -1 : -4));
  const annual = records.get(shift(date, -q-1));
  function fields(table, keys) {
    return Object.fromEntries(keys.map(k => {
      const value = current[table][k];
      const before = prior?.[table][k];
      const result = single ? sub(value,before) : rolling ? sum(sub(value,before),annual?.[table][k]) : value;
      return [k, finite(result) ? result : null];
    }));
  }
  return { i: fields('income',incomeFields), c: fields('cash',cashFields) };
}

function workingCapital(b) {
  return sub(sum(b.ACCOUNTS_RECE,b.INVENTORY),sum(b.ACCOUNTS_PAYABLE,b.CONTRACT_LIAB));
}

function capital(b) {
  return sum(b.FIXED_ASSET,b.CIP,workingCapital(b));
}

function metrics(records, date, mode, special) {
  const { i,c } = flows(records,date,mode);
  const b = records.get(date).balance;
  const n = mode === 'quarter' ? 1 : mode === 'ytd' ? quarterEnds.indexOf(date.slice(5))+1 : 4;
  const opening = shift(date,-n);
  const prev = records.get(opening)?.balance || {};
  const span = (Date.parse(date)-Date.parse(opening))/86400000;
  const net = i.NETPROFIT, parent = i.PARENT_NETPROFIT, cf = c.NETCASH_OPERATE;
  const revenue = special ? i.TOTAL_OPERATE_INCOME ?? i.OPERATE_INCOME : i.OPERATE_INCOME;
  const base = { 期间: date, 营收: revenue, 合并净利: net, 归母: parent, 扣非归母: i.DEDUCT_PARENT_NETPROFIT,
    总资产: b.TOTAL_ASSETS, 总负债: b.TOTAL_LIABILITIES, 归母权益: b.TOTAL_PARENT_EQUITY,
    期间ROE: ratio(parent,mean(b.TOTAL_PARENT_EQUITY,prev.TOTAL_PARENT_EQUITY)),
    经营现金流: cf, 投资现金流: c.NETCASH_INVEST, 筹资现金流: c.NETCASH_FINANCE };
  if (special) return base;
  const cost = i.OPERATE_COST, gross = sub(revenue,cost), capex = c.CONSTRUCT_LONG_ASSET;
  const ar = days(mean(b.ACCOUNTS_RECE,prev.ACCOUNTS_RECE),revenue,span);
  const inv = days(mean(b.INVENTORY,prev.INVENTORY),cost,span);
  const ap = days(mean(b.ACCOUNTS_PAYABLE,prev.ACCOUNTS_PAYABLE),cost,span);
  const tax = ratio(i.INCOME_TAX,i.TOTAL_PROFIT);
  const ebit = sum(i.OPERATE_PROFIT,i.FINANCE_EXPENSE);
  const nopat = finite(tax) && tax >= 0 && tax <= 1 && finite(ebit) ? ebit*(1-tax) : null;
  const debt = sum(b.SHORT_LOAN,b.NONCURRENT_LIAB_1YEAR,b.LONG_LOAN,b.BOND_PAYABLE);
  return { ...base, 营业成本: cost, 毛利: gross, 毛利率: ratio(gross,revenue), 归母净利率: ratio(parent,revenue),
    营业利润: i.OPERATE_PROFIT, 所得税: i.INCOME_TAX, 有效税率: tax, 少数股东损益: i.MINORITY_INTEREST,
    销售费用: i.SALE_EXPENSE, 管理费用: i.MANAGE_EXPENSE, 研发费用: i.RESEARCH_EXPENSE, 财务费用: i.FINANCE_EXPENSE,
    销售费率: ratio(i.SALE_EXPENSE,revenue), 管理费率: ratio(i.MANAGE_EXPENSE,revenue),
    研发费率: ratio(i.RESEARCH_EXPENSE,revenue), 财务费率: ratio(i.FINANCE_EXPENSE,revenue), 非经常损益: sub(parent,i.DEDUCT_PARENT_NETPROFIT),
    货币资金: b.MONETARYFUNDS, 应收: b.ACCOUNTS_RECE, 存货: b.INVENTORY, 应付: b.ACCOUNTS_PAYABLE, 合同负债: b.CONTRACT_LIAB,
    固定资产: b.FIXED_ASSET, 在建: b.CIP, 商誉: b.GOODWILL, 有息债务估算: debt, 资产负债率: ratio(b.TOTAL_LIABILITIES,b.TOTAL_ASSETS),
    流动比率: ratio(b.TOTAL_CURRENT_ASSETS,b.TOTAL_CURRENT_LIAB), 速动比率: ratio(sub(b.TOTAL_CURRENT_ASSETS,b.INVENTORY),b.TOTAL_CURRENT_LIAB),
    回款天数: ar, 存货天数: inv, 应付天数: ap, 现金周期天数: sub(sum(ar,inv),ap),
    营运资本: workingCapital(b), 营运资本增量: sub(workingCapital(b),workingCapital(prev)),
    收现比: ratio(c.SALES_SERVICES,revenue), 净现比: ratio(cf,net), 资本开支: capex, 自由现金流: sub(cf,capex),
    折旧摊销: sum(c.FA_IR_DEPR,c.IA_AMORTIZE,c.LPE_AMORTIZE,c.USERIGHT_ASSET_AMORTIZE), 资本开支强度: ratio(capex,revenue),
    投资支付: c.INVEST_PAY_CASH, 并购支付: c.OBTAIN_SUBSIDIARY_OTHER, 吸收投资: c.ACCEPT_INVEST_CASH,
    借款流入: c.RECEIVE_LOAN_CASH, 偿债支付: c.PAY_DEBT_CASH, 股本账面额: b.SHARE_CAPITAL,
    经营资本简式: capital(b), NOPAT估算: nopat, 期间经营ROIC估算: ratio(nopat,mean(capital(b),capital(prev))) };
}

function profitBridge(i, past) {
  const result = { 上期归母: past.PARENT_NETPROFIT };
  const delta = k => sub(i[k],past[k]);
  result.毛利影响 = sub(delta('OPERATE_INCOME'),delta('OPERATE_COST'));
  for (const [label,key,sign] of [
    ['税金','OPERATE_TAX_ADD',-1],['销售','SALE_EXPENSE',-1],['管理','MANAGE_EXPENSE',-1],
    ['研发','RESEARCH_EXPENSE',-1],['财务','FINANCE_EXPENSE',-1],['信用减值','CREDIT_IMPAIRMENT_INCOME',1],
    ['资产减值','ASSET_IMPAIRMENT_INCOME',1],['投资','INVEST_INCOME',1],['公允价值','FAIRVALUE_CHANGE_INCOME',1],
    ['其他收益','OTHER_INCOME',1],['资产处置','ASSET_DISPOSAL_INCOME',1],['营业外收入','NONBUSINESS_INCOME',1],
    ['营业外支出','NONBUSINESS_EXPENSE',-1],['所得税','INCOME_TAX',-1],['少数股东','MINORITY_INTEREST',-1],
  ]) {
    const value = delta(key);
    result[label+'影响'] = finite(value) ? sign*value : null;
  }
  result.未解释差额 = finite(result.上期归母) ? sub(i.PARENT_NETPROFIT,sum(...Object.values(result).filter(finite))) : null;
  return { ...result, 本期归母: i.PARENT_NETPROFIT };
}

const fields = {
  overview: '营收 营收同比 归母 归母同比 扣非归母 毛利率 期间ROE 经营现金流 净现比 资本开支 自由现金流 总资产 总负债 营运资本 期间经营ROIC估算',
  quarterly: '营收 营收同比 营收环比 毛利率 归母 归母同比 归母环比 扣非归母 经营现金流 应收 存货 合同负债',
  profitability: '营收 营收同比 营业成本 毛利 毛利率 销售费用 管理费用 研发费用 财务费用 销售费率 管理费率 研发费率 财务费率 营业利润 所得税 有效税率 合并净利 少数股东损益 归母 归母净利率 扣非归母 非经常损益',
  balance: '总资产 货币资金 应收 存货 固定资产 在建 商誉 总负债 应付 合同负债 有息债务估算 资产负债率 流动比率 速动比率 归母权益',
  working: '应收 应收同比 存货 存货同比 应付 合同负债 回款天数 存货天数 应付天数 现金周期天数 营运资本 营运资本增量',
  cashflow: '经营现金流 投资现金流 筹资现金流 收现比 净现比 资本开支 折旧摊销 资本开支强度 自由现金流',
  returns: '期间ROE NOPAT估算 经营资本简式 期间经营ROIC估算 ROIIC估算',
  allocation: '经营现金流 资本开支 投资支付 并购支付 自由现金流 吸收投资 借款流入 偿债支付 股本账面额',
  alerts: '营收同比 应收同比 存货同比 净现比 归母 扣非归母 复核线索',
};
export const analysisNames = [...Object.keys(fields),'profit-bridge'];

export function analyze(records, dates, mode, kind, special, detail) {
  const get = date => records.has(date) ? metrics(records,date,mode,special) : {};
  const full = dates.map(date => {
    const r = get(date), prior = get(shift(date,-4));
    if (!r.期间) return { 期间: date, 状态: '不可用' };
    if (kind === 'profit-bridge' && !special) {
      return prior.期间 ? { 期间: date, ...profitBridge(flows(records,date,mode).i, flows(records,prior.期间,mode).i) } : { 期间: date, 状态: '缺可比期' };
    }
    for (const key of ['营收','归母','应收','存货']) {
      if (!(key in r)) continue;
      r[key+'同比'] = growth(r[key],prior[key]);
      r[key+'同比增减额'] = sub(r[key],prior[key]);
      if (mode === 'quarter') r[key+'环比'] = growth(r[key],get(shift(date,-1))[key]);
    }
    if (special) return r;
    const reasons = [];
    if (finite(r.营收同比)) for (const k of ['应收','存货']) {
      if (finite(r[k+'同比']) && r[k+'同比'] > r.营收同比) reasons.push(`${k}增速高于营收`);
    }
    if (finite(r.净现比) && r.净现比 < 1) reasons.push('经营现金流低于合并利润');
    if (finite(r.自由现金流) && r.自由现金流 < 0) reasons.push('自由现金流为负');
    r.复核线索 = reasons.join('；');
    const start = get(dates[0]);
    if (mode === 'fy' && start.期间 && +date.slice(0,4)-Number(start.期间.slice(0,4)) >= 3) {
      r.ROIIC估算 = ratio(sub(r.NOPAT估算,start.NOPAT估算),sub(r.经营资本简式,start.经营资本简式));
    }
    return r;
  });
  const first = full[0], last = full.at(-1);
  const totals = {};
  if (mode === 'fy' && full.length > 1 && !special && kind !== 'profit-bridge') {
    for (const k of ['营收','归母']) {
      const factor = ratio(last[k],first[k]);
      totals[k+'CAGR'] = factor > 0 ? factor ** (1/(full.length-1))-1 : null;
    }
    for (const k of ['合并净利','经营现金流','资本开支','自由现金流']) totals[k] = sum(...full.map(x => x[k]));
    totals.累计净现比 = ratio(totals.经营现金流,totals.合并净利);
  }
  const rows = full.map(r => {
    if (detail || special || !fields[kind] || r.状态) return r;
    const keys = ['期间', ...fields[kind].split(' '), '复核线索'];
    for (const key of ['营收','归母']) if (r[key+'同比'] == null && r[key+'同比增减额'] != null) keys.push(key+'同比增减额');
    return Object.fromEntries(keys.filter(k => k in r).map(k => [k,r[k]]));
  });
  return { rows, totals };
}

export function compare(results) {
  const rows = [];
  for (const first of results[0].rows) {
    const peers = results.map(x => x.rows.find(r => r.期间 === first.期间 && !r.状态));
    if (peers.some(r => !r)) continue;
    const total = key => sum(...peers.map(r => r[key]));
    const margins = peers.map(r => ratio(r.归母,r.营收)).filter(finite).sort((a,b) => a-b);
    const mid = Math.floor(margins.length/2);
    rows.push({ 期间: first.期间, 样本数: peers.length, 营收合计: total('营收'), 归母合计: total('归母'),
      整体归母净利率: ratio(total('归母'),total('营收')),
      净利率中位数: margins.length !== peers.length ? null : margins.length%2 ? margins[mid] : mean(margins[mid-1],margins[mid]) });
  }
  return rows;
}
