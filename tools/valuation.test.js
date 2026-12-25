import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateValuation, renderScenarioTables } from './valuation.js';

const macro = { rf: 0.0165 };
const company = {
  np0: 100, npForecasts: [112, 123.2, 133.056],
  ic0: 1000, debt0: 250, capitalShare: 0.8, availableFunds: 100,
  capex: [160, 155, 150], da: [60, 65, 70], deltaWc: [20, 20, 20],
  profitStart: { basis: 'year3', reason: '渠道接近饱和，新增订单逐年放缓' },
  capitalStart: { basis: 'year3', reason: '扩产收尾，设备支出逐年回落' },
  allowExpansionFunding: true,
};
const profitCagr = { basis: 'cagr', reason: '项目验收跨年，单年同比失真' };
const capitalCagr = { basis: 'cagr', reason: '设备批次付款不均' };
const run = changes => calculateValuation({ company: { ...company, ...changes }, macro });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('十年规划：按融资比例分摊投入，直接从第十一年利润扣除再投资', () => {
  const v = run({
    capitalStart: undefined,
    capex: [160, 155, 150, 148, 146, 144, 142, 140, 138, 138],
    da: [60, 65, 70, 75, 80, 85, 90, 95, 100, 105],
    deltaWc: [20, 20, 20, 18, 16, 14, 12, 10, 8, 6],
  });
  assert.equal(v.capitalStart, null);
  assert.deepEqual(v.npPath.slice(0, 3), company.npForecasts);
  assert.equal(v.npPath.length, 10);
  assert.equal(v.kPath.length, 11);
  for (let t = 0; t <= 10; t++) {
    near(v.debtPath[t], v.icPath[t] * 0.25);
    near(v.kPath[t], 0.8 * (v.icPath[t] - v.debtPath[t]));
  }
  near(v.k10, 1068);
  near(v.e11, 24.92);
  near(v.dp11, v.np11 - 24.92);
  near(v.roic, 0.1812805565944358);
  near(v.thetaX, 0.8712860674543542);
  near(v.pvExpansion, 718.7744400591386);
  near(v.pvTerminal, 1225.3858770861716);
  near(v.pe, 19.441603171453103);
});

test('三年规划：利润、资本各自过渡，改变利润不倒推投入', () => {
  const v = run();
  near(v.profitStart.rate, 0.08);
  near(v.capitalStart.rate, 100 / 1230);
  near(v.k10, 1139.56967587446);
  near(v.pe, 18.9237439837242);
  near(v.growthPath[3], 0.08 + (v.gInfinity - 0.08) / 8);
  near(v.iPath[3], 1330 * (100 / 1230 + (v.gInfinity - 100 / 1230) / 8));
  const lower = run({ npForecasts: [112, 123.2, 120] });
  assert.deepEqual(lower.iPath, v.iPath);
  assert.ok(lower.roic < v.roic && lower.thetaX < v.thetaX);
});

test('利润与资本各自选择过渡起点，不改单年实绩或相互覆盖', () => {
  const base = run();
  const profit = run({ profitStart: profitCagr });
  const capital = run({ capitalStart: capitalCagr });
  const both = run({ profitStart: profitCagr, capitalStart: capitalCagr });
  near(profit.profitStart.rate, Math.cbrt(133.056 / 100) - 1);
  near(capital.capitalStart.rate, Math.cbrt(1330 / 1000) - 1);
  near(profit.growthPath[2], 0.08);
  near(profit.growthPath[3], (7 * profit.profitStart.rate + profit.gInfinity) / 8);
  near(capital.iPath[3], 1330 * (7 * capital.capitalStart.rate + capital.gInfinity) / 8);
  assert.deepEqual(profit.iPath, base.iPath);
  assert.deepEqual(capital.npPath, base.npPath);
  assert.deepEqual(both.npPath, profit.npPath);
  assert.deepEqual(both.iPath, capital.iPath);
  const shifted = run({ profitStart: profitCagr, capitalStart: capitalCagr,
    npForecasts: [112, 117.04, 133.056], capex: [160, 135, 170] });
  assert.deepEqual(shifted.npPath.slice(3), both.npPath.slice(3));
  assert.deepEqual(shifted.iPath.slice(3), both.iPath.slice(3));
});

test('过渡须选口径、给理由，不接受自由输入增速', () => {
  for (const key of ['profitStart', 'capitalStart']) {
    for (const invalid of [undefined, 0.1, { basis: 'average' }, { basis: 'year3', reason: ' ' }, { ...profitCagr, rate: 0.1 }]) {
      assert.throws(() => run({ [key]: invalid }), new RegExp(key));
    }
  }
});

test('中间缺规划按曲线过渡，零投入年份保留，后续使用更新后的余额', () => {
  const v = run({
    capex: [160, 155, 150, null, 0], da: [60, 65, 70, null, 0], deltaWc: [20, 20, 20, null, 0],
  });
  near(v.iPath[3], run().iPath[3]);
  near(v.iPath[4], 0);
  near(v.iPath[5], v.icPath[4] * (100 / 1230 + 3 / 8 * (v.gInfinity - 100 / 1230)));
});

test('存量现金按需跨年垫付，耗尽后当年利润承担剩余投入，负分派不抹零', () => {
  const v = run();
  near(v.cashPath[0], 80);
  near(v.pPath[0], 72);
  near(v.pPath[1], 8);
  near(v.dpPath[1], 65.2);
  assert.ok(v.pPath.slice(2).every(x => x === 0));
  near(v.cashPath[2], 0);
  const gap = run({ availableFunds: 0, capex: [260, 155, 150] });
  near(gap.dpPath[0], -20);
});

test('允许垫付时覆盖全部七年推演投入，T10 剩余现金不加回也不影响终值', () => {
  const rich = run({ availableFunds: 1000 });
  const empty = run({ availableFunds: 0 });
  assert.deepEqual(rich.pPath, rich.ePath);
  assert.deepEqual(rich.dpPath, rich.npPath);
  near(rich.idleCash, 0);
  near(rich.unspentExpansionCash, 800 - (rich.k10 - rich.kPath[0]));
  assert.ok(rich.unspentExpansionCash > 0);
  assert.deepEqual(rich.kPath, empty.kPath);
  near(rich.pvTerminal, empty.pvTerminal);
  near(rich.value, run({ availableFunds: 3000 }).value);
});

test('无扩张依据时，明确规划或向终局增速过渡产生的正投入都不能触发垫付', () => {
  const idle = run({ allowExpansionFunding: false });
  near(idle.value, run({ availableFunds: 0 }).value);
  near(idle.idleCash, 80);
  near(idle.unspentExpansionCash, 0);
  near(idle.pvCash, 0);
  assert.ok(idle.pPath.every(x => x === 0));
  const mature = {
    npForecasts: [100, 100, 100], debt0: 0, capitalShare: 1, availableFunds: 200,
    capex: [10, 10, 10], da: [10, 10, 10], deltaWc: [0, 0, 0], allowExpansionFunding: false,
  };
  const v = run(mature);
  near(v.k10 - v.kPath[0], 84.45502678308617);
  assert.ok(v.pPath.every(x => x === 0));
  near(v.idleCash, 200);
  near(v.value, run({ ...mature, availableFunds: 0 }).value);
});

test('重大特别分红先预留，剩余现金可以垫付至推演年份，不重复计价', () => {
  const specialDividends = [{ year: 1, amount: 20, evidence: '特别分红决议' }];
  const v = run({ availableFunds: 325, capitalStart: capitalCagr, specialDividends });
  const without = run({ availableFunds: 300, capitalStart: capitalCagr });
  assert.deepEqual(v.cashPath.slice(0, 5), [240, 168, 102, 42, 0]);
  assert.deepEqual(v.pPath.slice(0, 5), [72, 66, 60, 42, 0]);
  assert.deepEqual(v.dpPath, without.dpPath);
  near(v.pvCash, 20 / (1 + v.R));
  near(v.value - without.value, v.pvCash);
  near(v.value, v.pvExpansion + v.pvTerminal + v.pvCash);
  near(v.value, 1982.9138116632269);
  const later = run({ specialDividends: [{ ...specialDividends[0], year: 2 }] });
  near(later.pPath[0], 60);
  near(later.pvCash, 20 / (1 + later.R) ** 2);
});

test('不垫付时仍可计入已确定的特别分红，但不能抵消资金缺口', () => {
  const specialDividends = [{ year: 1, amount: 20, evidence: '特别分红决议' }];
  const gap = run({ allowExpansionFunding: false, specialDividends, capex: [260, 155, 150] });
  near(gap.dpPath[0], -20);
  near(gap.idleCash, 60);
  near(gap.pvCash, 20 / (1 + gap.R));
  assert.ok(gap.pPath.every(x => x === 0));
});

test('必须明确判断是否垫付，拒绝旧用途表、超额或无依据的特别分红', () => {
  for (const allowExpansionFunding of [undefined, null, 1, 'false']) {
    assert.throws(() => run({ allowExpansionFunding }), /allowExpansionFunding/);
  }
  assert.throws(() => run({ cashPlan: [] }), /cashPlan/);
  const item = { year: 1, amount: 50, evidence: '特别分红决议' };
  assert.throws(() => run({ specialDividends: item }), /specialDividends/);
  for (const patch of [{ type: 'buyback' }, { type: 'dividend' }, { amount: -1 }, { year: 11 }, { year: 1.5 }, { evidence: ' ' }]) {
    assert.throws(() => run({ specialDividends: [{ ...item, ...patch }] }), /specialDividends/);
  }
  assert.throws(() => run({ specialDividends: [item, { ...item, year: 2 }] }), /超过归母/);
});

test('明确规划允许资本释放，按比例还债，不补充旧现金', () => {
  const v = run({ capex: [0, 155, 150] });
  near(v.borrowingPath[0], -10);
  near(v.dpPath[0], 136);
  near(v.cashPath[1], 80);
});

test('拒绝旧参数、缺失规划、无依据的资本释放和无效终值', () => {
  for (const key of ['roic', 'expansionSpend', 'thetaX', 'growthForecasts']) {
    assert.throws(() => run({ [key]: 1 }), new RegExp(key));
  }
  assert.throws(() => run({ debt0: 1000 }), /debt0/);
  assert.throws(() => run({ npForecasts: [112, 0, 120] }), /T2/);
  assert.throws(() => run({ capex: [160, 155] }), /等长/);
  assert.throws(() => run({ capex: [160, null, 150] }), /T2/);
  assert.throws(() => run({ capex: [160, 155, 0] }), /T4.*资本释放/);
  assert.throws(() => run({ ic0: 50000 }), /终局回报率/);
  assert.throws(() => calculateValuation({ company }), /rf/);
  assert.throws(() => calculateValuation({ company, macro: { rf: -0.05 } }), /折现率/);
});

test('情景表按行重算，不允许按终局回报率分档', () => {
  const table = { ...company, title: '利润情景', eps: 2, currentPrice: 40,
    rows: [{ name: '基准' }, { name: '压力', allowExpansionFunding: false, npForecasts: [112, 123.2, 120] }] };
  const render = kind => renderScenarioTables({ macro, tables: [{ ...table, kind }] });
  assert.match(render('growth'), /基准（12%, 10%, 8%）.*17%.*37.85 元/);
  assert.match(render('growth'), /第三年 8%.*第三年 8.1%/);
  assert.match(render('growth'), /允许垫付.*特别分红现值/);
  assert.match(render('growth'), /压力.*否/);
  assert.match(render('capital'), /基准.*18.9x/);
  assert.throws(() => render('theta'), /不能按终局回报率分档/);
});
