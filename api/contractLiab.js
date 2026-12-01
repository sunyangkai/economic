/**
 * 全市场「合同负债」批量数据层（东方财富 F10 资产负债表批量口径）
 *
 * 端点: GET https://datacenter.eastmoney.com/securities/api/data/get
 * 类型: type=RPT_F10_FINANCE_GBALANCE & sty=F10_FINANCE_GBALANCE
 * 过滤: (REPORT_DATE='2026-09-30')  ← 按**报告期**批量取全市场，不是按单只股票
 *
 * ── 为什么用这个口径 ─────────────────────────────────────────────
 * 单只股票接口（api/balanceSheet.js）一次只能查一家，全市场要发 5000+ 次请求；
 * 本模块用「按报告期过滤」的批量口径，单个报告期约 6800 条记录（含北交所与新上市），
 * 每次请求 500 条、十几页即可覆盖全市场，且字段与单只接口完全一致
 * （2026-11-30 实测：茅台 600519 的 2026-09-30 合同负债两口径均为 2,084,485,744.75 元）。
 *
 * ⚠ 与 api/balanceSheet.js 的区别（勿混用）：
 * - api/balanceSheet.js：**单只股票**、多报告期（reportDates / years），每月/季报期一条记录；
 * - 本模块：**单一报告期**、全市场，用于横截面筛选。
 *
 * ── 覆盖与口径提醒 ───────────────────────────────────────────────
 * - 沪深 A 股约 5,150 家有记录；银行 / 保险 / 证券 / 多元金融（约 97 家）资产负债表
 *   不设「合同负债」科目，本报表中该字段为 null 或无记录——**不是缺失，是口径不适用**，
 *   筛选时应连同金融业一并说明，不能当作"增长为零"。
 * - 新上市公司上年同期可能无记录，同比不可算（脚本里标记为"—"）。
 * - 同一报告期若部分公司改过报表（同一控制下合并追溯调整），同比可能失真，
 *   脚本用「总资产同比」做旁证（资产暴增 = 并表为主，预收增长的信号强度要打折）。
 */

import { fetchDataCenter, fetchReportDataWeb } from './request.js';

/** 沪深 A 股代码：6 开头沪市，0/3 开头深市（排除北交所 4/8/9） */
export function isHsACode(code) {
  return /^(6|0|3)\d{5}$/.test(code);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 批量拉取某一报告期全市场的资产负债表关键科目
 * @param {string} reportDate 报告期截止日，如 "2026-09-30"
 * @param {object} [options]
 * @param {number} [options.pageSize=500] 每页条数（东财实测上限 500）
 * @param {number} [options.retries=3] 单页失败重试次数
 * @param {boolean} [options.onlyHsA=true] 只保留沪深 A 股
 * @returns {Promise<Array<object>>} [{ code, name, reportDate, contractLiab, totalAssets,
 *   inventory, accountsRece, contractAsset, advanceRece, noticeDate }]
 */
export async function fetchBalanceSheetBatch(reportDate, { pageSize = 500, retries = 3, onlyHsA = true } = {}) {
  const rows = [];
  let page = 1;
  let pages = 1;

  do {
    let result = null;
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        result = await fetchDataCenter('RPT_F10_FINANCE_GBALANCE', 'F10_FINANCE_GBALANCE', {
          filter: `(REPORT_DATE='${reportDate}')`,
          p: String(page),
          ps: String(pageSize),
          sr: '-1',
          st: 'SECURITY_CODE',
        });
        break;
      } catch (err) {
        if (attempt === retries) throw new Error(`合同负债批量取数失败（${reportDate} 第 ${page} 页）: ${err.message}`);
        await sleep(400 * attempt);
      }
    }
    pages = result.pages || 1;
    for (const r of result.data || []) {
      const code = r.SECURITY_CODE;
      if (onlyHsA && !isHsACode(code)) continue;
      rows.push({
        code,
        name: r.SECURITY_NAME_ABBR,
        reportDate: (r.REPORT_DATE || '').slice(0, 10),
        contractLiab: r.CONTRACT_LIAB,
        totalAssets: r.TOTAL_ASSETS,
        inventory: r.INVENTORY,
        accountsRece: r.ACCOUNTS_RECE,
        contractAsset: r.CONTRACT_ASSET ?? null,
        advanceRece: r.ADVANCE_RECEIVABLES,
        noticeDate: (r.NOTICE_DATE || '').slice(0, 10),
      });
    }
    page += 1;
  } while (page <= pages);

  return rows;
}

/**
 * 全市场行业名（东财行业分类，非申万口径，仅用于分组参考）
 * 取自业绩报表口径 RPT_DMSK_FN_BALANCE 的 INDUSTRY_NAME 字段
 * @param {string} reportDate 报告期截止日
 * @returns {Promise<Map<string, string>>} code -> 行业名
 */
export async function fetchIndustryNameMap(reportDate, { pageSize = 500 } = {}) {
  const map = new Map();
  let page = 1;
  let pages = 1;

  do {
    const result = await fetchReportDataWeb('RPT_DMSK_FN_BALANCE', 'SECURITY_CODE,INDUSTRY_NAME', {
      filter: `(REPORT_DATE='${reportDate}')`,
      pageNumber: String(page),
      pageSize: String(pageSize),
      sortColumns: 'SECURITY_CODE',
      sortTypes: '1',
    });
    pages = result?.pages || 1;
    for (const r of result?.data || []) {
      if (r.SECURITY_CODE && r.INDUSTRY_NAME) map.set(r.SECURITY_CODE, r.INDUSTRY_NAME);
    }
    page += 1;
  } while (page <= pages);

  return map;
}

/**
 * 全市场「业绩报表」（营收 / 净利润 / 同比）
 * 端点 RPT_LICO_FN_CPD，一次覆盖全部 A 股，用于把预收增长与收入端交叉验证
 * @param {string} reportDate 报告期截止日
 * @returns {Promise<Map<string, object>>} code -> { revenue, revYoy, netProfit, npYoy, noticeDate }
 */
export async function fetchPerformanceMap(reportDate, { pageSize = 500 } = {}) {
  const map = new Map();
  let page = 1;
  let pages = 1;

  do {
    const result = await fetchReportDataWeb(
      'RPT_LICO_FN_CPD',
      'SECURITY_CODE,TOTAL_OPERATE_INCOME,YSTZ,PARENT_NETPROFIT,SJLTZ,NOTICE_DATE',
      {
        filter: `(REPORTDATE='${reportDate}')(SECURITY_TYPE="A股")`,
        pageNumber: String(page),
        pageSize: String(pageSize),
        sortColumns: 'SECURITY_CODE',
        sortTypes: '1',
      }
    );
    pages = result?.pages || 1;
    for (const r of result?.data || []) {
      map.set(r.SECURITY_CODE, {
        revenue: r.TOTAL_OPERATE_INCOME,
        revYoy: r.YSTZ,
        netProfit: r.PARENT_NETPROFIT,
        npYoy: r.SJLTZ,
        noticeDate: (r.NOTICE_DATE || '').slice(0, 10),
      });
    }
    page += 1;
  } while (page <= pages);

  return map;
}
