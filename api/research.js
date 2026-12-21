import { buildFilter, collectPages, fetchReportData, fetchReportDataWeb, fetchWithRetry } from './request.js';
import { companyNotices } from './cninfo.js';
import { getCompanyEvents } from './companyEvents.js';

export function stockCode(value) {
  const m = String(value).trim().toUpperCase().match(/^(SH|SZ|BJ)?(\d{6})(?:\.(SH|SZ|BJ))?$/);
  if (!m) throw new Error(`无效的 A 股代码：${value}`);
  const code = m[2];
  const market = /^6/.test(code) ? 'SH' : /^(00|30)/.test(code) ? 'SZ' : /^(4|8|92)/.test(code) ? 'BJ' : null;
  if (!market || [m[1], m[3]].some(x => x && x !== market)) throw new Error(`非 A 股或市场不匹配：${value}`);
  return `${code}.${market}`;
}

async function f10(company, section) {
  const [code, market] = stockCode(company.code).split('.');
  const base = `https://emweb.securities.eastmoney.com/PC_HSF10/${section}/`;
  const r = await fetchWithRetry(`${base}PageAjax?code=${market}${code}`, { headers: { Referer: base } });
  if (!r.ok) throw new Error(`东财 ${section}: HTTP ${r.status}`);
  return r.json();
}

function verify(rows, company) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('未返回明细，需查年报或公告');
  for (const row of rows) {
    const id = row.SECUCODE || row.SECURITY_CODE;
    if (!id || stockCode(id) !== company.code) throw new Error('返回资料的证券身份无法核对');
  }
  return rows;
}

export async function getCompanyProfile(company) {
  const data = await f10(company, 'CompanySurvey');
  return verify(data.jbzl, company)[0];
}

export async function getSegments(company) {
  const data = await f10(company, 'BusinessAnalysis');
  return verify(data.zygcfx, company);
}

const history = {
  dividend: ['RPT_SHAREBONUS_DET', 'REPORT_DATE'],
  buyback: ['RPTA_WEB_GETHGLIST_NEW', 'DIM_DATE'],
  shares: ['RPT_F10_EH_EQUITY', 'END_DATE', fetchReportData],
  valuation: ['RPT_VALUEANALYSIS_DET', 'TRADE_DATE'],
};

export async function getHistory(company, kind, from, to) {
  const [report, dateKey, load = fetchReportDataWeb] = history[kind];
  const code = stockCode(company.code).slice(0, 6);
  const filter = buildFilter({ SECURITY_CODE: code });
  const rows = await collectPages(pageNumber => load(report, 'ALL', {
    filter, sortColumns: dateKey, sortTypes: '-1', pageNumber, pageSize: 500,
    ...(load === fetchReportDataWeb ? { source: 'WEB', client: 'WEB' } : {}),
  }));
  return verify(rows, company).filter(row => {
    const date = row[dateKey]?.slice(0, 10);
    if (!date) throw new Error(`${report} 缺 ${dateKey}，请核查原始披露`);
    return date >= from && date <= to;
  });
}

// 融资采用交易所披露清单，发行方案、发行结果与募集资金使用不得相加。
export async function getFinancing(company, from, to) {
  const { rows, warnings } = await companyNotices(company, from, to);
  const types = [ ['首发', /首次公开发行|招股说明书/], ['配股', /配股/], ['可转债', /可转债|可转换公司债/],
    ['再融资', /增发|向特定对象发行|非公开发行|募集资金/], ['债券', /公司债|中期票据|融资券/] ];
  return { warnings, rows: rows.flatMap(r => {
    const type = types.find(([, re]) => re.test(r.title));
    if (!type) return [];
    return [{ ...r, type: type[0], stage: /结果|上市公告|发行情况/.test(r.title) ? '结果待核' : '披露待核' }];
  }) };
}

export async function eventWindow(company, from, to) {
  const rows = new Map();
  const warnings = [];
  // 分组内日期不代表整页的截止日期。只有最后一页能证实翻页完成。
  for (let page = 1; page <= 80; page++) {
    const data = await getCompanyEvents(company.code, { page });
    const batch = data.data?.flat();
    if (!batch?.length || ![true,false,0,1,'0','1'].includes(data.hasNext)) throw new Error('大事分页为空或缺少结束标记');
    for (const r of batch) {
      const date = r.NOTICE_DATE?.slice(0, 10);
      if (!date) throw new Error('大事缺少日期');
      if (date < from || date > to) continue;
      const key = [date, r.EVENT_TYPE, r.SPECIFIC_EVENTTYPE, r.INFO_CODE, r.LEVEL1_CONTENT, r.LEVEL2_CONTENT].join('|');
      rows.set(key, r);
    }
    if (!Number(data.hasNext)) {
      if (!rows.size) warnings.push('区间内无大事，需复核');
      return { rows: [...rows.values()], warnings };
    }
  }
  return { rows: [...rows.values()], warnings: ['大事检索达到分页上限，不推进检索日期'] };
}
