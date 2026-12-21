import { withPdf, pageRange, pageText } from './pdf2text.js';

const topics = {
  business: '主要业务|业务概述|业务回顾', industry: '行业情况|行业格局', model: '经营模式|盈利模式',
  advantage: '竞争优势|核心竞争力', operation: '经营情况|主营业务分析|管理层讨论', product: '分产品|产品结构',
  production: '产能|产量|销量', customer: '主要客户|前五名客户', supplier: '主要供应商|前五名供应商',
  rd: '研发投入|研发项目', outlook: '未来发展|展望', plan: '经营计划|经营目标', risk: '风险因素|主要风险|面临的风险',
  governance: '公司治理', management: '高级管理人员|薪酬', dividend: '利润分配|现金分红', audit: '审计意见|关键审计事项',
  accounting: '会计政策|收入确认', segment: '分部信息|报告分部',
};

export async function annualIdentity(source, company, expectedYear) {
  return withPdf(source, async pdf => {
    let text = '';
    for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
      text += await pageText(pdf, i);
      if (text.includes(company.code.slice(0,6)) && text.includes(company.name) && /财务报告|财务报表/.test(text) && /20\d{2}年(?:年度报告|度报告|报)/.test(text)) break;
    }
    const compact = text.replace(/\s/g, '');
    const year = compact.match(/(20\d{2})年(?:年度报告|度报告|报)/)?.[1];
    if (!year || (expectedYear && year !== expectedYear) || pdf.numPages < 20 ||
        !compact.includes(company.code.slice(0, 6)) || !compact.includes(company.name) ||
        !/财务报告|财务报表/.test(compact) || /年度报告摘要/.test(compact.slice(0, 200))) {
      throw new Error('无法确认公司、年度或中文全文，保留原件并人工核对');
    }
    return { year, pages: pdf.numPages };
  });
}

async function bookmarks(pdf, items, result = []) {
  for (const item of items || []) {
    try {
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      if (dest) {
        const ix = Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]);
        result.push({ page: ix + 1, title: item.title, via: '书签' });
      }
    } catch { /* 单个损坏的书签不阻断正文定位 */ }
    await bookmarks(pdf, item.items, result);
  }
  return result;
}

const compact = s => s.replace(/\s+/g, '');
const heading = /^第[一二三四五六七八九十百\d]+[章节][^。；]{2,42}$/;

export async function readAnnual(file, action, arg, { pages, limit = 12, context = 140 } = {}) {
  return withPdf(file, async pdf => {
    const labels = await pdf.getPageLabels();
    const result = { file, pages: pdf.numPages, rows: [], warnings: [] };
    const [start, end] = pageRange(action === 'pages' ? arg : pages, pdf.numPages);
    const toc = await bookmarks(pdf, await pdf.getOutline().catch(() => []));
    const terms = (action === 'pages' ? '' : arg || '').split(/[,，]/).map(compact).filter(Boolean);
    if (['search','read'].includes(action) && !terms.length) throw new Error('请提供关键词或主题');
    const hits = terms.map(term => ({ term, words: action === 'read' && Object.hasOwn(topics, term) ? topics[term].split('|') : [term], count: 0 }));
    const printedToc = new Map();
    let chapter = '';
    for (let page = start; page <= end; page++) {
      const text = await pageText(pdf, page);
      if (!text) result.warnings.push(`PDF 第 ${page} 页无文本层，请查看原页`);
      const lines = text.split('\n').map(compact).filter(Boolean);
      if (page <= 25) for (const line of lines) {
        const m = line.match(/^(第.+?[章节].+?)[.…]{2,}(\d+)$/);
        if (m) printedToc.set(m[1], m[2]);
      }
      const title = lines.slice(0, 9).find(s => heading.test(s) && !/[.…]{2,}/.test(s));
      const mark = toc.find(t => t.page === page);
      if (title || mark) chapter = title || mark.title;
      const printed = printedToc.get(title) || labels?.[page - 1] || lines.slice(0, 3).find(s => /^\d{1,3}$/.test(s));
      const location = { page, printed, chapter };
      if (title && !toc.some(t => t.page === page && compact(t.title) === title)) {
        toc.push({ page, printed, title, via: printedToc.has(title) ? '目录+正文' : '正文' });
      }
      if (action === 'pages') result.rows.push({ ...location, text });
      if (hits.length) {
        // 仅在匹配时剔除空白；展示原始片段，避免合并表格相邻数值。
        const offsets = [];
        const flat = text.replace(/\s|\S/g, (ch, i) => {
          if (/\s/.test(ch)) return '';
          offsets.push(i);
          return ch;
        });
        for (const hit of hits) for (const word of hit.words) {
          for (let at = flat.indexOf(word); at >= 0; at = flat.indexOf(word, at + word.length)) {
            if (++hit.count <= limit) result.rows.push({ ...location, term: hit.term, word,
              text: text.slice(Math.max(0, offsets[at] - context), offsets[at + word.length - 1] + 1 + context) });
          }
        }
      }
    }
    if (action === 'toc') {
      result.rows = toc.sort((a,b) => a.page - b.page);
      if (!toc.length) result.warnings.push('章节未定位，请使用 search 搜索正文');
    }
    if (hits.length) result.matches = Object.fromEntries(hits.map(h => [h.term,h.count]));
    if (hits.some(h => !h.count)) result.warnings.push('未匹配不表示未披露，请更换关键词或查看原页');
    return result;
  });
}

export async function renderPage(file, number) {
  return withPdf(file, async pdf => {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: 2 });
    const target = pdf.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    try {
      await page.render({ canvasContext: target.context, viewport }).promise;
      return target.canvas.toBuffer('image/png');
    } finally { pdf.canvasFactory.destroy(target); }
  });
}
