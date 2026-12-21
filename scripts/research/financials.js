import { getStockIncomeStatement, getStockBalanceSheet, getStockCashFlowStatement, stockCode } from '../../api/index.js';
import { collectPages } from '../../api/request.js';
import { analyze, shift, checkStatements } from '../../tools/finance.js';
import { today, validDate } from './materials.js';

const tables = { income: getStockIncomeStatement, balance: getStockBalanceSheet, cash: getStockCashFlowStatement };

export function periods(options) {
  const mode = options.mode || (options.quarters ? 'quarter' : 'fy');
  const annual = mode === 'fy';
  if (!['fy','quarter','ttm','ytd'].includes(mode) || (annual ? options.quarters : options.years)) {
    throw new Error('fy 用 --years，quarter/ytd/ttm 用 --quarters');
  }
  const count = annual ? options.years ?? 5 : options.quarters ?? 12;
  const asOf = validDate(options['as-of'] ?? today());
  const step = annual ? 4 : 1;
  let end = asOf.slice(0,4) + '-12-31';
  while (end > asOf) end = shift(end,-step);
  // 另取可能尚未披露的一期、同比基期和差分所需的上期。
  const extra = { fy: 2, quarter: 6, ytd: 6, ttm: 9 }[mode];
  const dates = Array.from({ length: count + extra }, (_,i) => shift(end,-i*step));
  const query = annual ? { years: dates.map(d => Number(d.slice(0,4))) } : { reportDates: dates };
  return { mode, count, asOf, dates, query };
}

export async function financials(company, kind, options) {
  const { mode, count, asOf, dates, query } = periods(options);
  const records = new Map(), warnings = [], rejected = new Set();
  const batches = await Promise.all(Object.entries(tables).map(async ([name, load]) =>
    [name, await collectPages(page => load(company.code,{ ...query, page }))]));
  for (const [name, rows] of batches) for (const row of rows) {
    const date = row.REPORT_DATE?.slice(0,10);
    if (stockCode(row.SECUCODE || row.SECURITY_CODE) !== company.code || !dates.includes(date)) {
      throw new Error(`${name} 主体或期间不匹配：${date}`);
    }
    const disclosed = row.NOTICE_DATE?.slice(0,10);
    if (disclosed > asOf) continue;
    if (!records.has(date)) records.set(date, {});
    const record = records.get(date);
    const updated = row.UPDATE_DATE?.slice(0,10);
    if (record[name] || row.CURRENCY !== 'CNY' || !disclosed || disclosed < date ||
        (asOf < today() && (!updated || updated > asOf))) {
      warnings.push(`${date} ${name} 重复、币种或披露版本无法核实，停用该期`);
      rejected.add(date);
    }
    record[name] = row;
  }
  const start = dates.findIndex(d => records.has(d));
  if (start < 0) throw new Error('未找到截止日前已披露的三表，请核实公告');
  const selected = dates.slice(start,start+count).reverse();
  if (start > 0) warnings.push(`${dates.slice(0,start).join('、')} 尚未取到披露数据，需核对公告`);
  if (selected.length < count) warnings.push('可查询期间不足');
  for (const date of dates.slice(start)) {
    const record = records.get(date);
    if (Object.keys(tables).some(k => !record?.[k])) {
      warnings.push(`${date} 三表不全，相关计算留空`);
      rejected.add(date);
      continue;
    }
    const check = checkStatements(record);
    warnings.push(...[...check.errors,...check.warnings].map(w => `${date} ${w}`));
    if (check.errors.length) rejected.add(date);
  }
  for (const date of rejected) records.delete(date);
  const special = /银行|非银金融/.test(company.sw_l1) || [...records.values()].some(({ income: i }) =>
    /银行|保险|证券/.test(i.ORG_TYPE) || i.EARNED_PREMIUM != null || i.FEE_COMMISSION_INCOME != null || i.INTEREST_INCOME != null);
  if (special) warnings.push('金融类报表只展示基础科目，不套用通用实业分析');
  const meta = { code: company.code, asOf, mode, special, units: '金额元，比例为小数，周转为天；空值包括不适用、缺项及分母不大于 0.01 元', warnings };
  if (options.view === 'raw') return { ...meta, mode: '原表累计及期末，含前置期', rows: [...records].map(([期间,r]) => ({ 期间,...r })) };
  return { ...meta, ...analyze(records,selected,mode,kind,special,options.view === 'detail') };
}
