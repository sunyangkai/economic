/**
 * 蓝筹成长估值模型：doc/估值理论/估值模型.mdx 第六章。
 * 利润、重大特别分红取归母口径，资本、债务、可用资金总额和投入取合并口径。
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FORECAST = 3;
const YEARS = 10;
const DEFAULT_MACRO = { nominalGdpGrowth: 4, equityRiskPremium: 0.068 };

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} 必须是正的有限数字`);
  return value;
}

function transition(start, end, year) {
  return start + (year - FORECAST) / (YEARS + 1 - FORECAST) * (end - start);
}

function resolveStart(choice, name, year3, initial, ending) {
  const { basis, reason } = choice ?? {};
  if (basis !== 'year3' && basis !== 'cagr') {
    throw new Error(`${name}.basis 必须选择 year3 或 cagr，不接受自定增速`);
  }
  if (typeof reason !== 'string' || !reason.trim()) throw new Error(`${name}.reason 须说明选择依据`);
  if ('rate' in choice) throw new Error(`${name}.rate 由模型计算，不接受自定增速`);
  const rate = basis === 'year3' ? year3 : (ending / initial) ** (1 / FORECAST) - 1;
  return { basis, reason: reason.trim(), rate };
}

function readPlan({ capex, da, deltaWc }) {
  const columns = [capex, da, deltaWc];
  if (!columns.every(Array.isArray) || capex.length < FORECAST || capex.length > YEARS ||
      !columns.every(col => col.length === capex.length)) {
    throw new Error('capex、da、deltaWc 必须是等长的 3 至 10 年数组');
  }
  return Array.from(capex, (c, i) => {
    const row = [c, da[i], deltaWc[i]];
    if (i >= FORECAST && row.every(x => x == null)) return null;
    if (!row.every(Number.isFinite) || c < 0 || da[i] < 0) {
      throw new Error(`T${i + 1} 须同时提供资本开支、折旧摊销和营运资本增量，前两项不能为负`);
    }
    return c - da[i] + deltaWc[i];
  });
}

// 已确定的重大特别分红在基期一次预留，按兑现年度折现，不能再用于扩张。
function readCash({ allowExpansionFunding, specialDividends = [] }, funds) {
  if (typeof allowExpansionFunding !== 'boolean') {
    throw new Error('allowExpansionFunding 须按前三年扩张依据明确填写 true 或 false');
  }
  if (!Array.isArray(specialDividends)) throw new Error('specialDividends 须为数组');
  const distributionPath = Array(YEARS).fill(0);
  for (const entry of specialDividends) {
    const { year, amount, evidence } = entry ?? {};
    if (!Number.isInteger(year) || year < 1 || year > YEARS) throw new Error('specialDividends.year 须为 1 至 10 的整数');
    if ('type' in entry) throw new Error('specialDividends 只接受已确定的重大特别分红，不接受现金用途 type');
    positive(amount, 'specialDividends.amount');
    if (typeof evidence !== 'string' || !evidence.trim()) throw new Error('specialDividends.evidence 须说明特别分红依据');
    distributionPath[year - 1] += amount;
  }
  const reserved = distributionPath.reduce((sum, amount) => sum + amount, 0);
  if (reserved > funds * (1 + 1e-12)) throw new Error('重大特别分红合计超过归母可用资金');
  const balance = Math.max(0, funds - reserved);
  return { distributionPath, expansionCash: allowExpansionFunding ? balance : 0, idleCash: allowExpansionFunding ? 0 : balance };
}

/** 每个情景独立计算。流量数组从 T1 开始，余额数组含 T0。 */
export function calculateValuation({ company = {}, macro = {} } = {}) {
  if ('cashPlan' in company) {
    throw new Error('不再接受 company.cashPlan，请改用 allowExpansionFunding，仅重大特别分红另填 specialDividends');
  }
  for (const key of ['roic', 'thetaX', 'expansionSpend', 'growthForecasts']) {
    if (key in company) throw new Error(`不再接受 company.${key}，请传 npForecasts 和合并口径的投入规划`);
  }
  if (company.transitionYears !== undefined && company.transitionYears !== YEARS - FORECAST) {
    throw new Error('过渡期固定为七年');
  }
  const { np0, npForecasts, ic0, debt0, capitalShare: q, availableFunds } = company;
  const { rf, nominalGdpGrowth, equityRiskPremium } = { ...DEFAULT_MACRO, ...macro };
  for (const [name, value] of Object.entries({ rf, nominalGdpGrowth, equityRiskPremium, debt0, availableFunds })) {
    if (!Number.isFinite(value)) throw new Error(`${name} 必须是有限数字`);
  }
  positive(np0, 'np0');
  positive(ic0, 'ic0');
  if (debt0 < 0 || debt0 >= ic0) throw new Error('debt0 必须非负且小于 ic0');
  if (!Number.isFinite(q) || q <= 0 || q > 1) throw new Error('capitalShare 必须大于 0 且不超过 1');
  if (availableFunds < 0) throw new Error('availableFunds 不能为负');
  if (!Array.isArray(npForecasts) || npForecasts.length !== FORECAST) {
    throw new Error('npForecasts 必须包含前三年调整后归母利润');
  }
  if (nominalGdpGrowth < 0) throw new Error('nominalGdpGrowth 不能为负');
  const R = rf + equityRiskPremium;
  const gInfinity = 0.04 * (0.35 * nominalGdpGrowth / (1 + 0.35 * nominalGdpGrowth));
  if (!Number.isFinite(R) || R <= gInfinity) throw new Error('折现率 R 必须大于终局增速 g∞');

  const plan = readPlan(company);
  const needsCapitalStart = plan.length < YEARS || plan.includes(null);
  const { distributionPath, expansionCash, idleCash } = readCash(company, q * availableFunds);
  const d = debt0 / ic0;
  const npPath = [], growthPath = [], iPath = [], borrowingPath = [];
  const ePath = [], pPath = [], dpPath = [];
  const icPath = [ic0], debtPath = [debt0], kPath = [q * (ic0 - debt0)], cashPath = [expansionCash];
  let profitStart, capitalStart = null;
  let pvExpansion = 0, pvCash = 0;
  for (let t = 1; t <= YEARS; t++) {
    const i = t - 1;
    const previous = i === 0 ? np0 : npPath[i - 1];
    const np = t <= FORECAST ? npForecasts[i] : previous * (1 + transition(profitStart.rate, gInfinity, t));
    npPath.push(positive(np, `T${t} 归母利润`));
    growthPath.push(np / previous - 1);

    // 完整规划只覆盖对应年度，不重置过渡曲线。
    let investment = plan[i];
    if (investment == null) {
      investment = icPath[i] * transition(capitalStart.rate, gInfinity, t);
      if (investment < 0) throw new Error(`T${t} 外推产生资本释放，须提供该年完整投入规划`);
    }
    const borrowing = d * investment;
    const e = q * (investment - borrowing);
    const paid = Math.min(Math.max(e, 0), cashPath[i]);
    const dp = np - (e - paid);
    iPath.push(investment);
    borrowingPath.push(borrowing);
    ePath.push(e);
    pPath.push(paid);
    dpPath.push(dp);
    icPath.push(positive(icPath[i] + investment, `T${t} 合并经营资本`));
    debtPath.push(debtPath[i] + borrowing);
    // 旧现金只替代利润出资，不减少实际形成的经营资本。
    kPath.push(positive(kPath[i] + e, `T${t} 归母经营权益资本`));
    cashPath.push(cashPath[i] - paid);
    pvExpansion += dp / (1 + R) ** t;
    pvCash += distributionPath[i] / (1 + R) ** t;

    if (t === FORECAST) {
      profitStart = resolveStart(company.profitStart, 'profitStart', growthPath[i], np0, np);
      if (needsCapitalStart) {
        capitalStart = resolveStart(company.capitalStart, 'capitalStart', investment / icPath[i], ic0, icPath[t]);
      }
    }
  }

  const k10 = kPath[YEARS];
  const np11 = positive(npPath.at(-1) * (1 + gInfinity), 'T11 归母利润');
  const e11 = gInfinity * k10;
  const dp11 = np11 - e11;
  if (dp11 <= 0) throw new Error('T11 可分派现金须为正，隐含终局回报率必须高于终局增速');
  const terminalValue = dp11 / (R - gInfinity);
  const pvTerminal = terminalValue / (1 + R) ** YEARS;
  const value = pvExpansion + pvTerminal + pvCash;
  const unspentExpansionCash = cashPath.at(-1);
  return {
    pe: value / np0, value, pvExpansion, pvTerminal, pvCash, terminalValue,
    profitStart, capitalStart, allowExpansionFunding: company.allowExpansionFunding,
    distributionPath, idleCash, unspentExpansionCash,
    R, gInfinity, d, k10, np11, e11, dp11, roic: np11 / k10, thetaX: dp11 / np11,
    npPath, growthPath, iPath, borrowingPath, ePath, pPath, dpPath,
    icPath, debtPath, kPath, cashPath,
  };
}

/** 表级输入可由行覆盖；两类表都从经营输入重新推导终局回报率。 */
export function renderScenarioTables(spec) {
  return (spec.tables || []).map(table => {
    const { title, kind = 'growth', rows, currentPrice, epsLabel = '基年 EPS', epsTtm } = table;
    if (kind !== 'growth' && kind !== 'capital') {
      throw new Error('情景表仅支持 growth 和 capital；不能按终局回报率分档');
    }
    const headers = [kind === 'growth' ? '情景（三年归母增速）' : '情景', epsLabel, '利润起点', '资本起点', '允许垫付', '特别分红现值', '终局回报率', '兑现比例', '内在 PE'];
    if (epsTtm != null) headers.push('内在 TTM PE');
    headers.push('每股价值');
    if (currentPrice != null) headers.push(`相对现价 ${currentPrice} 元`);
    const line = cells => `| ${cells.join(' | ')} |`;
    const fmtPct = x => `${(x * 100).toFixed(1).replace(/\.0$/, '')}%`;
    const fmtStart = start => start ? `${start.basis === 'year3' ? '第三年' : '三年复合'} ${fmtPct(start.rate)}` : '完整规划';
    const body = rows.map(row => {
      const company = { capitalShare: spec.capitalShare, ...table, ...row };
      const { pe, growthPath, roic, thetaX, profitStart, capitalStart, pvCash } = calculateValuation({ company, macro: spec.macro });
      const eps = positive(company.eps, '基年 EPS');
      const price = pe * eps;
      const label = kind === 'growth' ? `${row.name}（${growthPath.slice(0, FORECAST).map(fmtPct).join(', ')}）` : row.name;
      const cells = [label, eps, fmtStart(profitStart), fmtStart(capitalStart), company.allowExpansionFunding ? '是' : '否',
        pvCash.toFixed(2), fmtPct(roic), fmtPct(thetaX), `${pe.toFixed(1)}x`];
      if (epsTtm != null) cells.push(`${(price / positive(epsTtm, 'epsTtm')).toFixed(1)}x`);
      cells.push(`${price.toFixed(2)} 元`);
      if (currentPrice != null) cells.push(fmtPct(price / positive(currentPrice, 'currentPrice') - 1));
      return line(cells);
    });
    return [`**${title}**`, '', line(headers), line(headers.map((_, i) => i ? '---:' : '---')), ...body].join('\n');
  }).join('\n\n---\n\n');
}

const USAGE = `用法:
  node tools/valuation.js --help        # 本说明
  node tools/valuation.js <spec.json>   # 输出 Markdown 情景表
  node tools/valuation.js               # 运行内置示例

spec 包含 macro（必填 rf）与 tables 数组。每张表包含 kind（growth 或 capital）、title、
基年 eps、公司输入和 rows；行内填 name，并可覆盖公司输入。可选 currentPrice、epsTtm。
公司输入：np0、npForecasts（三年归母利润）、ic0、debt0、capitalShare、availableFunds、
capex、da、deltaWc（三列合并口径，前三年必填，后七年可选）。
profitStart 和 capitalStart 分别传 { basis: 'year3' 或 'cagr', reason: '经营依据' }。
十年投入规划完整时无需 capitalStart。allowExpansionFunding 必填 true 或 false，
按前三年经营依据判断一次，在研报说明理由；允许时前十年按需垫付，余额跨年结转。
已确定的重大特别分红可选填 specialDividends: [{ year, amount, evidence }]，
year 为 1 至 10，amount 为归母金额，程序从归母可用资金中预留，availableFunds 不预扣该项。
归母投入、终局回报率和兑现比例自动计算。详见 doc/估值理论/估值模型.mdx 第六章。`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg] = process.argv.slice(2);
  if (arg === '--help' || arg === '-h') {
    console.log(USAGE);
  } else if (arg) {
    console.log(renderScenarioTables(JSON.parse(readFileSync(arg, 'utf-8'))));
  } else {
    const company = {
      np0: 100, npForecasts: [112, 123.2, 133.056], ic0: 1000, debt0: 250,
      capitalShare: 0.8, availableFunds: 100,
      capex: [160, 155, 150], da: [60, 65, 70], deltaWc: [20, 20, 20],
      profitStart: { basis: 'year3', reason: '渠道接近饱和，新增订单逐年放缓' },
      capitalStart: { basis: 'year3', reason: '扩产收尾，设备支出逐年回落' },
      allowExpansionFunding: true, // 新增订单所需的两期扩产已计入前三年盈利预测。
    };
    const { roic, thetaX, pe } = calculateValuation({ company, macro: { rf: 0.0165 } });
    console.log(`终局回报率 ${(roic * 100).toFixed(2)}%，兑现比例 ${(thetaX * 100).toFixed(2)}%，内在 PE ${pe.toFixed(2)} 倍`);
  }
}
