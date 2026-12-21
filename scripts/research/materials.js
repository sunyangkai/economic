import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { companyNotices, eventWindow, fetchAnnualPdf, getQuote, stockCode } from '../../api/index.js';
import { annualIdentity } from '../../tools/annual.js';
import { loadMap } from '../../tools/swIndustry.js';

export const today = () => new Date(Date.now() + 28800000).toISOString().slice(0, 10);
export function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date > today()) throw new Error(`无效日期 ${date}`);
  return date;
}
export function yearsBefore(date, years) {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  if (date.endsWith('02-29') && d.getUTCMonth() === 2) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

export async function identify(input) {
  const companies = loadMap().companies;
  const byName = companies.filter(c => c.name === input);
  if (byName.length > 1) throw new Error('简称不唯一，请使用证券代码');
  if (byName.length) return { ...byName[0], code: stockCode(byName[0].code) };
  if (/^[A-Za-z.\d]+$/.test(input)) {
    const code = stockCode(input);
    const known = companies.find(c => c.code === code);
    if (known) return known;
    const quote = await getQuote(code);
    if (quote.code !== code.slice(0, 6) || !quote.name) throw new Error('无法核对证券身份');
    return { code, name: quote.name };
  }
  const { searchAnnouncements } = await import('../../api/cninfo.js');
  const result = await searchAnnouncements(input, { pageSize: 50 });
  const ids = new Set(result.announcements.filter(r => r.secName === input && /^\d{6}$/.test(r.secCode)).map(r => r.secCode));
  if (ids.size !== 1) throw new Error('未能唯一匹配，请提供 A 股代码');
  const company = await identify([...ids][0]);
  if (company.name !== input) throw new Error('简称与行情不一致，请核对代码');
  return company;
}

export const annualPath = c => `data/公司/${stockCode(c.code)}/年度报告.pdf`;
const eventPath = c => `data/公司/${stockCode(c.code)}/重大事件.json`;

function replace(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, bytes, { flag: 'wx' });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

export async function annualStatus(company, asOf, save = false, year) {
  const file = annualPath(company);
  const local = existsSync(file) ? await annualIdentity(file, company).catch(e => ({ error: e.message })) : null;
  const { rows, warnings } = await companyNotices(company, yearsBefore(asOf, 2), asOf);
  const candidates = rows.flatMap(r => {
    const title = r.title.replace(/\s/g, '');
    const match = title.match(/(20\d{2})年(?:年度报告|度报告|报)(?:全文)?(?:[（(][^）)]*(?:修订|更正|更新)[^）)]*[）)])?$/);
    if (!match || /摘要|英文|提示|关于|公告|取消|问询|说明会/.test(title) || !r.pdfUrl) return [];
    return [{ ...r, year: match[1] }];
  }).sort((a,b) => b.year - a.year || b.time - a.time);
  const target = candidates[0];
  if (!target || (year && year !== target.year) || local?.year > target.year) warnings.push('无法确认最新年度，请核对官方披露');
  const status = { file, local, target, warnings };
  if (!save || warnings.length) return status;
  if (asOf !== today()) throw new Error('历史查询不得替换最新年报');
  const bytes = await fetchAnnualPdf(target.pdfUrl);
  if (local && readFileSync(file).equals(bytes)) return { ...status, updated: false };
  const verified = await annualIdentity(bytes, company, target.year);
  replace(file, bytes);
  return { ...status, local: verified, updated: true };
}

function archive(company) {
  const file = eventPath(company);
  if (!existsSync(file)) return { code: company.code, name: company.name, through: {}, events: [] };
  const previous = JSON.parse(readFileSync(file, 'utf8'));
  if (previous.code !== company.code || !Array.isArray(previous.events)) throw new Error('事件资料格式或主体异常');
  return previous;
}

function startDate(through, asOf) {
  if (!through) return yearsBefore(asOf, 5);
  return new Date(Date.parse(validDate(through)) - 7 * 86400000).toISOString().slice(0, 10);
}

// 复核时只重查获确认的来源。摘要绑定候选批次，避免审核后数据变化仍跳过新公告。
async function candidates(company, previous, source, asOf) {
  const from = startDate(previous.through[source], asOf);
  if (source === 'web') return { from, to: asOf, note: '由研究者联网补查；仅记录查找日期，不保证穷尽' };
  const load = source === 'notices' ? companyNotices : eventWindow;
  try {
    const { rows, warnings } = await load(company, from, asOf);
    const digest = warnings.length ? null : createHash('sha256').update(JSON.stringify([company.code, source, from, asOf, rows])).digest('hex');
    return { from, to: asOf, digest, rows, warnings };
  } catch (e) { return { from, to: asOf, warnings: [e.message] }; }
}

export async function scanEvents(company) {
  const prior = archive(company);
  const date = today();
  const [notices, events, web] = await Promise.all(['notices','events','web'].map(s => candidates(company, prior, s, date)));
  return { code: company.code, open: prior.events.filter(e => e.status === '进行中'), notices, events, web };
}

export async function mergeEvents(company, input) {
  const old = archive(company);
  if (input.code !== company.code || input.date !== today() || !Array.isArray(input.events)) throw new Error('请提交当日本公司已核实的事件批次');
  const next = structuredClone(old);
  for (const [source, proof] of Object.entries(input.reviewed || {})) {
    if (!['notices','events','web'].includes(source)) throw new Error(`未知事件来源 ${source}`);
    const batch = await candidates(company, old, source, input.date);
    if (source === 'web' ? proof !== true : !batch.digest || batch.digest !== proof) {
      throw new Error(`${source} 资料变动或不完整，去掉该来源的确认再提交`);
    }
    next.through[source] = input.date;
  }
  for (const event of input.events) {
    const { id, title, category, status, updates } = event;
    if (![id,title,category].every(s => typeof s === 'string' && s.trim()) || !['进行中','已完成','已终止'].includes(status) || !Array.isArray(updates) || !updates.length) throw new Error('事件字段不完整');
    let existing = next.events.find(e => e.id === id);
    if (!existing) {
      existing = { id, title, category, status, updates: [] };
      next.events.push(existing);
    }
    Object.assign(existing, { title, category, status });
    for (const u of updates) {
      const url = new URL(u.url);
      url.hash = '';
      if (!['http:','https:'].includes(url.protocol) || !u.fact?.trim() || !u.source?.trim()) throw new Error('请提供事实、来源标题及原文链接');
      const item = { date: validDate(u.date), publishedAt: validDate(u.publishedAt), fact: u.fact, source: u.source, url: url.href };
      const index = existing.updates.findIndex(x => x.url === item.url && x.date === item.date);
      if (index < 0) existing.updates.push(item);
      else existing.updates[index] = item;
    }
    existing.updates.sort((a,b) => a.date.localeCompare(b.date));
  }
  if (JSON.stringify(archive(company)) !== JSON.stringify(old)) throw new Error('本地记录已变化，请重新读取');
  const updated = JSON.stringify(old) !== JSON.stringify(next);
  if (updated) replace(eventPath(company), JSON.stringify(next, null, 2) + '\n');
  return { updated, through: next.through, count: next.events.length };
}
