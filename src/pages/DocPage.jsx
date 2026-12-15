import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import docComponents from '../components/DocMdxComponents.jsx';
import { findDoc, listDocs } from '../utils/docDocs.js';
import '../doc.css';
import 'katex/dist/katex.min.css';

/** 取路由里可读的文档路径：去掉末尾 .mdx、还原百分号编码 */
function prettyPath(docPath) {
  return decodeURIComponent(String(docPath || '')).replace(/\.mdx$/, '');
}

/** 右侧目录：从正文里已渲染的 h2 / h3 抽（锚点由构建期的 rehype-slug 生成） */
function DocContent({ Content, route }) {
  const bodyRef = useRef(null);
  const [toc, setToc] = useState([]);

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
        <Content components={docComponents} />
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

/** 文档列表（#/doc）：当前只列已迁移为 MDX 的文档，按目录分组 */
function DocIndex() {
  const groups = useMemo(() => {
    const map = new Map();
    for (const it of listDocs()) {
      if (!map.has(it.dir)) map.set(it.dir, []);
      map.get(it.dir).push(it);
    }
    return [...map.entries()];
  }, []);

  return (
    <div className="app doc-index">
      <header className="app-header">
        <h1>文档研究</h1>
        <span className="app-header-note">已迁移为 MDX 的文档 ｜ 样式由 src/doc.css 统一管理，正文不带样式</span>
      </header>

      {groups.length === 0 && <p className="doc-index-empty">还没有迁移为 MDX 的文档。</p>}
      {groups.map(([dir, items]) => (
        <section key={dir} className="doc-group">
          <h2>{dir}</h2>
          <ul>
            {items.map((it) => (
              <li key={it.route}>
                <a href={`#/doc/${it.route}`}>{it.name}</a>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <p className="doc-index-foot">
        其余文档仍以 Markdown 存在，尚未迁移；写新文档的做法见 <code>AGENTS.md</code> 与 <code>doc/README.md</code>。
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
        <span>/</span>
        <span>{route}</span>
      </div>
      <Suspense fallback={<div className="page-fallback">文档加载中…</div>}>
        <DocContent Content={Content} route={encodedRoute} />
      </Suspense>
    </div>
  );
}
