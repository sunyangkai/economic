import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateValuation, renderScenarioTables } from './valuation.js';

const macro = { rf: 0.0165 };
const company = {
  np0: 100, npForecasts: [112, 123.2, 133.056],
  ic0: 1000, debt0: 250, capitalShare: 0.8, availableFunds: 100,
  capex: [160, 155, 150], da: [60, 65, 70], deltaWc: [20, 20, 20],
};
const run = changes => calculateValuation({ company: { ...company, ...changes }, macro });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('十年规划：按融资比例分摊投入，直接从第十一年利润扣除再投资', () => {
  const v = run({
    capex: [160, 155, 150, 148, 146, 144, 142, 140, 138, 138],
    da: [60, 65, 70, 75, 80, 85, 90, 95, 100, 105],
    deltaWc: [20, 20, 20, 18, 16, 14, 12, 10, 8, 6],
  });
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
  near(v.k10, 1139.56967587446);
  near(v.pe, 18.9237439837242);
  near(v.growthPath[3], 0.08 + (v.gInfinity - 0.08) / 8);
  near(v.iPath[3], 1330 * (100 / 1230 + (v.gInfinity - 100 / 1230) / 8));
  const lower = run({ npForecasts: [112, 123.2, 120] });
  assert.deepEqual(lower.iPath, v.iPath);
  assert.ok(lower.roic < v.roic && lower.thetaX < v.thetaX);
});

test('中间缺规划按曲线过渡，零投入年份保留，后续使用更新后的余额', () => {
  const v = run({
    capex: [160, 155, 150, null, 0], da: [60, 65, 70, null, 0], deltaWc: [20, 20, 20, null, 0],
  });
  near(v.iPath[3], run().iPath[3]);
  near(v.iPath[4], 0);
  near(v.iPath[5], v.icPath[4] * (100 / 1230 + 3 / 8 * (v.gInfinity - 100 / 1230)));
});

test('旧现金只垫付正投入，不减少资本或进入终值，负分派不抹零', () => {
  const v = run();
  near(v.cashPath[0], 80);
  near(v.pPath[0], 72);
  near(v.pPath[1], 8);
  near(v.dpPath[1], 65.2);
  const rich = run({ availableFunds: 2000 });
  assert.ok(rich.cashPath[10] > 0);
  assert.deepEqual(rich.kPath, v.kPath);
  near(rich.pvTerminal, v.pvTerminal);
  near(rich.value, run({ availableFunds: 3000 }).value);
  const gap = run({ availableFunds: 0, capex: [260, 155, 150] });
  near(gap.dpPath[0], -20);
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
    rows: [{ name: '基准' }, { name: '压力', npForecasts: [112, 123.2, 120] }] };
  const render = kind => renderScenarioTables({ macro, tables: [{ ...table, kind }] });
  assert.match(render('growth'), /基准（12%, 10%, 8%）.*17%.*37.85 元/);
  assert.match(render('capital'), /基准.*18.9x/);
  assert.throws(() => render('theta'), /不能按终局回报率分档/);
});
