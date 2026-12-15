/**
 * 文档列表的分类规则（纯计算，不读取文件）。
 *
 * 页面按 doc/README.md 的「四层结构」组织，而不是把每篇文档所在目录直接拼成一条路径：
 *   方法层   估值理论 / 研报模板                       —— 怎么做（合同）
 *   知识库   宏观 / 社会 / 行业 / 会计基础 / 数据       —— 跨公司共享的事实与口径
 *   公司事实 知识库/公司/<一级>/<二级>/<公司>/<卡片>    —— 单公司事实底座
 *   研究报告 研报/公司/<一级>/<二级>/<公司>/             —— 主报告 + 财报跟踪
 *
 * 分类由 doc/ 路径自动推出，新增文档无需手工登记；与目录结构漂移时，
 * 只需要改这里一处。申万行业取自目录层（与 industry-map.json 的目录结构一致）。
 */

export const DOC_SECTIONS = [
  { id: 'method', title: '方法层', hint: '估值理论与研报模板：怎么做' },
  { id: 'knowledge', title: '知识库', hint: '宏观、社会、行业、会计基础：跨公司共享的事实与口径' },
  { id: 'company', title: '公司事实', hint: '单公司事实底座：事实卡 / 口径卡 / 来源索引' },
  { id: 'report', title: '研究报告', hint: '主报告与逐期财报跟踪' },
  { id: 'other', title: '其他', hint: '未归入四层结构的文档' },
];

const AREA_ORDER = {
  method: ['估值理论', '研报模板'],
  knowledge: ['宏观', '社会', '行业', '会计基础', '数据'],
};

const KIND_ORDER = {
  company: { 事实卡: 0, 口径卡: 1, 来源索引: 2 },
  report: { 主报告: 0, 财报跟踪: 1, 报告: 2 },
};

function industryTitle(primary, secondary) {
  return [primary, secondary].filter(Boolean).join(' · ');
}

/**
 * 把 doc/ 下的文档路径翻译成列表页的分类元数据。
 * @param {string} route 形如 `知识库/公司/计算机/计算机设备/海康威视/事实卡`
 */
export function classifyDoc(route) {
  const clean = String(route || '').replace(/\.mdx$/, '').replace(/^\/+|\/+$/g, '');
  const parts = clean.split('/').filter(Boolean);
  const name = parts[parts.length - 1] || '';
  const base = {
    route: clean,
    name,
    section: 'other',
    area: '',
    group: '',
    industry: '',
    company: '',
    kind: '',
    label: name,
  };

  // ── 方法层：估值理论 / 研报模板 ──────────────────────────
  if (parts[0] === '估值理论' && parts.length >= 2) {
    return { ...base, section: 'method', area: '估值理论' };
  }
  if (parts[0] === '研报' && parts[1] === '研报模板' && parts.length >= 3) {
    return { ...base, section: 'method', area: '研报模板' };
  }

  // ── 知识库（公司卡另归「公司事实」） ─────────────────────
  if (parts[0] === '知识库' && parts.length >= 2) {
    if (parts[1] === '公司' && parts.length >= 6) {
      const [, , industry1, industry2, company, ...rest] = parts;
      const label = rest.join(' / ') || name;
      const industry = industryTitle(industry1, industry2);
      return {
        ...base,
        section: 'company',
        area: industry,
        industry,
        group: company,
        company,
        kind: label,
        label,
      };
    }

    const area = parts[1];
    const dirs = parts.slice(2, -1).filter((d) => !/^\d{4}$/.test(d));
    // 宏观按「地区 · 指标」成组；其它知识按目录成组（行业文件夹 → 行业名）
    const group = area === '宏观' ? dirs.slice(0, 2).join(' · ') : dirs.join(' · ');
    return { ...base, section: 'knowledge', area, group, label: name };
  }

  // ── 研究报告：主报告 + 财报跟踪 ──────────────────────────
  if (parts[0] === '研报' && parts[1] === '公司' && parts.length >= 6) {
    const [, , industry1, industry2, company, ...rest] = parts;
    const industry = industryTitle(industry1, industry2);
    let kind = '报告';
    let label = rest.join(' / ') || name;
    if (rest[0] === '财报跟踪') {
      kind = '财报跟踪';
      label = rest.slice(1).join(' / ') || name;
    } else if (rest.length === 1 && rest[0] === company) {
      kind = '主报告';
      label = '主报告';
    }
    return {
      ...base,
      section: 'report',
      area: industry,
      industry,
      group: company,
      company,
      kind,
      label,
    };
  }

  // ── 其他：哲学理念等未归入四层的文档 ─────────────────────
  const area = parts[0] || '未分类';
  const group = parts.length > 2 ? parts.slice(1, -1).join(' · ') : '';
  return { ...base, section: 'other', area, group, label: name };
}

function areaRank(sectionId, title) {
  const order = AREA_ORDER[sectionId];
  const index = order ? order.indexOf(title) : -1;
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function sortDocs(a, b) {
  const order = KIND_ORDER[a.section];
  const rankDiff = (order?.[a.kind] ?? 99) - (order?.[b.kind] ?? 99);
  if (rankDiff) return rankDiff;
  return a.label.localeCompare(b.label, 'zh', { numeric: true });
}

/**
 * listDocs() 的结果 → { ...section, count, areas: [{ ...area, groups: [{ ...group, docs }] }] }
 * 分区按 DOC_SECTIONS 顺序；没有文档的分区也会返回（count = 0），由页面决定是否展示。
 */
export function buildDocIndex(rawDocs) {
  const sections = new Map(
    DOC_SECTIONS.map((section) => [section.id, { ...section, count: 0, areas: [] }]),
  );

  for (const raw of rawDocs) {
    const doc = classifyDoc(raw.route || raw);
    const section = sections.get(doc.section);
    if (!section) continue;
    section.count += 1;

    let area = section.areas.find((item) => item.key === doc.area);
    if (!area) {
      area = { key: doc.area, title: doc.area || '未分类', groups: [] };
      section.areas.push(area);
    }

    let group = area.groups.find((item) => item.key === doc.group);
    if (!group) {
      group = { key: doc.group, title: doc.group, docs: [] };
      area.groups.push(group);
    }
    group.docs.push(doc);
  }

  for (const section of sections.values()) {
    section.areas.sort((a, b) => {
      const rankDiff = areaRank(section.id, a.title) - areaRank(section.id, b.title);
      return rankDiff || a.title.localeCompare(b.title, 'zh');
    });
    for (const area of section.areas) {
      area.groups.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
      for (const group of area.groups) group.docs.sort(sortDocs);
    }
  }

  return [...sections.values()];
}

/** 列表页搜索的匹配文本（标题、路径、公司 / 行业、文档类型）。 */
export function docSearchText(route) {
  const doc = classifyDoc(route);
  return [doc.label, doc.name, doc.route, doc.area, doc.group, doc.industry, doc.company, doc.kind]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** 文档页的面包屑：方法层 / 估值理论 / 估值模型；公司事实 / 医药生物 · 医疗服务 / 药明康德 / 事实卡 */
export function docBreadcrumb(route) {
  const doc = classifyDoc(route);
  const section = DOC_SECTIONS.find((item) => item.id === doc.section);
  return [section?.title, doc.area, doc.group, doc.label].filter((item, index, all) => (
    item && item !== all[index - 1]
  ));
}
