import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAP_PATH = 'data/industry-map.json';
const INDEX_PATH = 'doc/研报/README.md';

/** 2026-09-10 已逐家核实（同花顺 F10）的行业名；出现新值只告警，提示回核申万口径 */
const VERIFIED_L1 = [
  '传媒', '电力设备', '电子', '非银金融', '计算机', '交通运输',
  '家用电器', '机械设备', '汽车', '商贸零售', '食品饮料', '医药生物',
  '社会服务', // 2026-11-25 新增携程集团（港股，申万一级含"社会服务 — 旅游及景区"）
];
const VERIFIED_L2 = [
  '白酒Ⅱ', '保险Ⅱ', '电池', '电网设备', '工程机械', '航运港口', '化学制药',
  '计算机设备', '旅游零售Ⅱ', '生物制品', '数字媒体', '消费电子', '医疗器械',
  '医疗服务', '饮料乳品', '证券Ⅱ', '自动化设备', '乘用车', '白色家电',
  '汽车零部件', // 2026-09-22 新增潍柴动力时经同花顺 F10 核实（basic.10jqka.com.cn/000338）
  '物流', // 2026-10-17 新增顺丰控股时经同花顺 F10 核实（basic.10jqka.com.cn/002352 → "交通运输 — 物流"）
  '一般零售', // 2026-10-22 新增小商品城时经同花顺 F10 核实（basic.10jqka.com.cn/600415 → "商贸零售 — 一般零售"）
  '航空机场', // 2026-11-13 新增上海机场时经同花顺 F10 核实（basic.10jqka.com.cn/600009 → "交通运输 — 航空机场"）
  '旅游及景区', // 2026-11-25 新增携程集团（09961.HK）；港股无同花顺 F10 申万归属，按主业归入申万"社会服务 — 旅游及景区"
  '互联网电商', // 2026-11-25 新增阿里巴巴（09988.HK）；港股无同花顺 F10 申万归属，按主业（电商平台 + 云计算）归入申万"商贸零售 — 互联网电商"
];

export function loadMap(root = '.') {
  return JSON.parse(readFileSync(`${root}/${MAP_PATH}`, 'utf8'));
}

export function pathsOf(c) {
  return { report: `doc/研报/公司/${c.sw_l1}/${c.sw_l2}/${c.name}`, originals: `data/公司/${c.code}` };
}

function files(root, path) {
  if (!existsSync(join(root,path))) return [];
  return readdirSync(join(root,path),{ withFileTypes: true }).flatMap(e => {
    if (e.name.startsWith('.') || e.isSymbolicLink()) return [];
    const child = `${path}/${e.name}`;
    return e.isDirectory() ? files(root,child) : [child];
  });
}

function inventory(root,map) {
  const company = files(root,'doc/研报/公司');
  const industry = files(root,'doc/研报/行业').filter(f => f.endsWith('.mdx') && !f.endsWith('/README.mdx'));
  const covered = map.companies.flatMap(c => {
    const { report } = pathsOf(c);
    const main = `${report}/${c.name}.mdx`;
    if (!company.includes(main)) return [];
    return [{ ...c, main, tracks: company.filter(f => f.startsWith(`${report}/财报跟踪/`) && f.endsWith('.mdx')).sort() }];
  });
  return { company,industry,covered };
}

export function renderIndex(root = '.') {
  const { covered,industry } = inventory(root,loadMap(root));
  const href = file => posix.relative(posix.dirname(INDEX_PATH),file);
  const lines = ['# 研究报告','', '> 由 `node tools/swIndustry.js --index` 按现有成稿生成。登记分类不代表已覆盖。', '',
    `## 公司研究（${covered.length} 家）`, ''];
  for (const c of covered) {
    const tracks = c.tracks.map(f => `[${f.split('/').pop().slice(0,-4)}](${href(f)})`).join('、');
    lines.push(`- ${c.sw_l1} / ${c.sw_l2} · [${c.name}（${c.code}）](${href(c.main)})${tracks ? '：' + tracks : ''}`);
  }
  if (!covered.length) lines.push('暂无公司主报告。');
  lines.push('', `## 行业研究（${industry.length} 篇）`, '');
  for (const f of industry) lines.push(`- [${f.slice('doc/研报/行业/'.length,-4)}](${href(f)})`);
  if (!industry.length) lines.push('暂无独立行业报告。');
  return lines.join('\n')+'\n';
}

function checkLinks(root,errors) {
  let count = 0;
  for (const f of ['README.md','AGENTS.md',...files(root,'doc'),...files(root,'scripts/research')]) {
    if (!/\.mdx?$/.test(f) || !existsSync(join(root,f))) continue;
    const text = readFileSync(join(root,f),'utf8').replace(/```[\s\S]*?```/g,'');
    const targets = new Set();
    function record(target,base) {
      if (/^(?:[a-z]+:|#|\/\/)/i.test(target)) return;
      const path = target.split(/[?#]/)[0];
      if (!path || /[<>…*]|\.\.\.|\s/.test(path)) return;
      targets.add(join(base,path));
    }
    // 行内代码按项目根解析；普通 Markdown 链接从当前文档起算，MDX 另支持站内 doc/ 路由。
    for (const [,target] of text.matchAll(/`((?:doc|data)\/[^`\n]+)`/g)) record(target,'');
    for (const [,target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      record(target, f.endsWith('.mdx') && target.startsWith('doc/') ? '' : dirname(f));
    }
    for (const [,path] of text.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)) record(path,/^(doc|data)\//.test(path) ? '' : dirname(f));
    for (const path of targets) {
      count++;
      if (!existsSync(join(root,path))) errors.push(`路径不存在：${f} → ${path}`);
    }
  }
  return count;
}

export function check(root = '.') {
  const map = loadMap(root);
  const errors = [], warnings = [], names = new Set(), codes = new Set(), parents = new Map();
  for (const { name,code,sw_l1:l1,sw_l2:l2 } of map.companies) {
    if (!name || !code || !l1 || !l2 || names.has(name) || codes.has(code)) errors.push(`映射重复或不完整：${name} ${code}`);
    names.add(name);
    codes.add(code);
    if (parents.has(l2) && parents.get(l2) !== l1) errors.push(`二级行业归属冲突：${l2}`);
    parents.set(l2,l1);
    if (!VERIFIED_L1.includes(l1) || !VERIFIED_L2.includes(l2)) warnings.push(`待确认申万分类：${l1}/${l2}`);
  }
  const {company,covered,industry} = inventory(root,map);
  const allowed = new Set(covered.flatMap(c => [c.main,...c.tracks.filter(f => /\/财报跟踪\/\d{4}(中报|三季报)\.mdx$/.test(f))]));
  for (const f of company) if (!allowed.has(f)) errors.push(`公司分类、主报告或跟踪文件名异常：${f}`);
  for (const f of files(root,'data/公司')) {
    const [, ,code,name,...rest] = f.split('/');
    if (!codes.has(code) || rest.length || !['年度报告.pdf','重大事件.json'].includes(name)) errors.push(`资料路径异常：${f}`);
    else if (name.endsWith('.json') && JSON.parse(readFileSync(join(root,f))).code !== code) errors.push(`事件主体不符：${f}`);
  }
  for (const spec of files(root,'doc/知识库').filter(f => f.endsWith('.spec.json'))) {
    const { output } = JSON.parse(readFileSync(join(root,spec)));
    if (!output?.endsWith('.png') || !existsSync(join(root,output))) errors.push(`图表输出缺失：${spec}`);
  }
  if (!existsSync(join(root,INDEX_PATH)) || readFileSync(join(root,INDEX_PATH),'utf8') !== renderIndex(root)) errors.push('请重新生成研报索引');
  const stats = { companies: names.size, reports: covered.length, industry: industry.length, checkedPaths: checkLinks(root,errors) };
  return { errors,warnings,stats,map };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action,...args] = process.argv.slice(2);
  if (action === '--index') {
    const index = renderIndex();
    if (args.includes('--dry')) process.stdout.write(index);
    else {
      mkdirSync(dirname(INDEX_PATH),{ recursive: true });
      writeFileSync(INDEX_PATH,index);
    }
  } else if (action === '--check') {
    const { errors,warnings,stats } = check();
    console.log({errors,warnings,stats});
    if (errors.length) process.exitCode = 1;
  } else if (action === '--list') console.table(loadMap().companies);
  else if (action === '--new') {
    const flag = key => args.includes(key) ? args[args.indexOf(key)+1] : undefined;
    const c = loadMap().companies.find(x => x.name === args[0] || x.code === args[0]) ??
      { name: args[0], code: flag('--code') || '<证券代码>', sw_l1: flag('--l1'), sw_l2: flag('--l2') };
    if (!c.name || !c.sw_l1 || !c.sw_l2) throw new Error(`请先在 ${MAP_PATH} 中核实分类或传 --l1 和 --l2`);
    console.log(pathsOf(c));
  } else {
    console.log('node tools/swIndustry.js --index [--dry] | --check | --list | --new 公司 [--l1 一级 --l2 二级 --code 代码]');
    if (action && action !== '--help') process.exitCode = 1;
  }
}
