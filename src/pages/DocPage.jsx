import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import docComponents from '../components/DocMdxComponents.jsx';
import { findDoc, listDocs, hasDoc, resolveDocHref } from '../utils/docDocs.js';
import { buildDocIndex, docBreadcrumb, docSearchText } from '../utils/docTaxonomy.js';
import '../doc.css';
import 'katex/dist/katex.min.css';

/** 取路由里可读的文档路径：去掉末尾 .mdx、还原百分号编码 */
function prettyPath(docPath) {
  return decodeURIComponent(String(docPath || '')).replace(/\.mdx$/, '');
}

/**
 * 文档正文里的链接：
 *   · 站内相对链接（如 `财报跟踪/2026中报.mdx`、`../药明康德.mdx`）→ 解析成 `#/doc/…`；
 *   · 指向目录的链接（如 `财报跟踪/`）→ 页面没有目录页，渲染成普通文字，避免死链；
 *   · 外链 → 新窗口打开。
 */
function renderDocLink(route) {
  return function DocLink({ href, children, ...rest }) {
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(href)) {
      const external = /^https?:/i.test(href || '');
      return (
        <a
          href={href}
          {...rest}
          {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
        >
          {children}
        </a>
      );
    }
    const target = resolveDocHref(href, route);
    if (!target || !target.startsWith('#/doc/')) return <span>{children}</span>;
    const docRoute = decodeURIComponent(target.slice('#/doc/'.length));
    if (!hasDoc(docRoute)) return <span>{children}</span>;
    return <a href={target} {...rest}>{children}</a>;
  };
}

/** 右侧目录：从正文里已渲染的 h2 / h3 抽（锚点由构建期的 rehype-slug 生成） */
function DocContent({ Content, route, linkRoute }) {
  const bodyRef = useRef(null);
  const [toc, setToc] = useState([]);
  // 链接解析用「已解码」的路径当基准（路由里的中文是百分号编码的）
  const linkComponents = useMemo(() => ({ ...docComponents, a: renderDocLink(linkRoute) }), [linkRoute]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    const items = [...root.querySelectorAll('h2, h3')]
      .filter((el) => el.id)
      // KaTeX 在每个公式里同时放了 MathML（无障碍）与 HTML 渲染两份，直接取 textContent
      // 会得到「θxθx」这样的重复；目录里只取 HTML 那份的文字
      .map((el) => {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('.katex-mathml').forEach((m) => m.remove());
        return {
          id: el.id,
          text: clone.textContent.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim(),
          level: Number(el.tagName.slice(1)),
        };
      });
    setToc(items);
  }, [Content]);

  const jump = (e, id) => {
    e.preventDefault();
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <article className="doc" ref={bodyRef}>
        <Content components={linkComponents} />
      </article>
      {toc.length > 0 && (
        <nav className="doc-toc" aria-label="目录">
          <span className="doc-toc-title">目录</span>
          {toc.map((t) => (
            <a
              key={t.id}
              href={`#/doc/${route}`}
              className={t.level === 3 ? 'lv3' : undefined}
              onClick={(e) => jump(e, t.id)}
            >
              {t.text}
            </a>
          ))}
        </nav>
      )}
    </>
  );
}

/**
 * 文档列表（#/doc）：当前只列已迁移为 MDX 的文档。
 * 不按物理目录平铺，而是按 doc/README 的四层结构分类：
 * 方法层 / 知识库 / 公司事实 / 研究报告 / 其他；分类规则见 utils/docTaxonomy.js。
 */
function DocIndex() {
  const allDocs = useMemo(() => listDocs(), []);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('all');

  const keyword = query.trim().toLowerCase();
  const filtered = useMemo(() => (
    keyword
      ? allDocs.filter((doc) => docSearchText(doc.route).includes(keyword))
      : allDocs
  ), [allDocs, keyword]);
  const sections = useMemo(() => buildDocIndex(filtered), [filtered]);

  const tabs = [
    { id: 'all', title: '全部', count: filtered.length },
    ...sections
      .filter((section) => section.id !== 'other' || section.count > 0 || active === 'other')
      .map(({ id, title, count }) => ({ id, title, count })),
  ];
  const visibleSections = active === 'all'
    ? sections.filter((section) => section.count > 0)
    : sections.filter((section) => section.id === active);

  return (
    <div className="app doc-index">
      <header className="app-header">
        <h1>文档研究</h1>
        <span className="app-header-note">
          按 doc/README 四层结构分类 · 已迁移为 .mdx 的文档 {allDocs.length} 篇
        </span>
      </header>

      <div className="doc-index-bar">
        <div className="doc-tabs" role="tablist" aria-label="文档分类">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active === tab.id}
              className={active === tab.id ? 'active' : undefined}
              onClick={() => setActive(tab.id)}
            >
              {tab.title}
              <span className="doc-tab-count">{tab.count}</span>
            </button>
          ))}
        </div>
        <input
          className="doc-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索文档、公司或行业"
          aria-label="搜索文档、公司或行业"
        />
      </div>

      {visibleSections.length === 0 && (
        <p className="doc-index-empty">
          {keyword ? `没有匹配「${query.trim()}」的文档。` : '还没有迁移为 MDX 的文档。'}
        </p>
      )}

      {visibleSections.map((section) => (
        <section key={section.id} className="doc-section">
          <div className="doc-section-head">
            <h2>{section.title}</h2>
            <span className="doc-section-hint">{section.hint}</span>
            <span className="doc-section-count">{section.count} 篇</span>
          </div>

          {section.count === 0 ? (
            <p className="doc-index-empty">
              {keyword ? `该分类下没有匹配「${query.trim()}」的文档。` : '该分类暂无已迁移为 MDX 的文档。'}
            </p>
          ) : (
            section.areas.map((area) => (
              <div key={area.key} className="doc-area">
                <h3 className="doc-area-title">{area.title}</h3>
                <div className="doc-buckets">
                  {area.groups.map((group) => (
                    <div key={group.key} className="doc-bucket">
                      {group.title && <h4 className="doc-bucket-title">{group.title}</h4>}
                      <ul className="doc-doc-list">
                        {group.docs.map((doc) => (
                          <li key={doc.route}>
                            <a href={`#/doc/${doc.route.split('/').map(encodeURIComponent).join('/')}`}>
                              {doc.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </section>
      ))}

      <p className="doc-index-foot">
        仅列出已迁移为 <code>.mdx</code> 的文档；分类按 <code>doc/README.md</code> 的四层结构由路径自动归并。
        其余文档仍以 Markdown 存在，尚未迁移。
      </p>
    </div>
  );
}

/**
 * 文档页（#/doc/<路径>）：正文是 doc/ 下的 .mdx，构建期编译成 React 组件，按路由懒加载。
 * 正文只写 Markdown 与少量原生语义标签（details / figure / mark / kbd …），
 * 样式全部在 src/doc.css —— 文档里不写 style，也不产出 HTML 副本。
 */
export default function DocPage({ docPath }) {
  const found = useMemo(() => findDoc(docPath), [docPath]);
  const route = prettyPath(docPath);
  const encodedRoute = route.split('/').map(encodeURIComponent).join('/');
  const crumbs = useMemo(() => docBreadcrumb(route), [route]);

  // 每个文档一个有独立 chunk 的 MDX 组件；路由变化时 lazy 会重新创建
  const Content = useMemo(() => (found ? lazy(found.load) : null), [found]);

  // 切文档时回到顶部（文档很长，不回到顶部会让人以为没切成功）
  useEffect(() => { window.scrollTo(0, 0); }, [docPath]);

  if (!docPath) return <DocIndex />;

  if (!found) {
    return (
      <div className="app">
        <header className="app-header">
          <h1>文档未找到</h1>
          <span className="app-header-note">{route}</span>
        </header>
        <p>
          该文档尚未迁移为 MDX，或路径有误。
          <a href="#/doc">返回文档列表</a>
        </p>
      </div>
    );
  }

  return (
    <div className="app doc-page">
      <div className="doc-crumb">
        <a href="#/doc">文档研究</a>
        {crumbs.map((crumb, index) => (
          <Fragment key={`${index}-${crumb}`}>
            <span>/</span>
            <span>{crumb}</span>
          </Fragment>
        ))}
      </div>
      <Suspense fallback={<div className="page-fallback">文档加载中…</div>}>
        <DocContent Content={Content} route={encodedRoute} linkRoute={route} />
      </Suspense>
    </div>
  );
}
