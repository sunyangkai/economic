/**
 * MDX 文档里可用的自定义标签（PascalCase 组件）。
 * 用法只给语义，不给样式——所有样式在 src/doc.css 里按标签/约定 class 定义：
 *
 *   <Note>口径：合并报表。</Note>
 *   <Note type="warn">风险提示……</Note>
 *
 * 原生标签（h2/p/table/details/figure…）无需在这里注册，MDX 直接渲染。
 */

/** 提示 / 口径 / 风险块：源码 <Note type="tip|warn|info">…</Note> */
export function Note({ type = 'info', children }) {
  const cls = type === 'warn' ? 'doc-note doc-note-warn'
    : type === 'tip' ? 'doc-note doc-note-tip'
      : 'doc-note';
  return <aside className={cls}>{children}</aside>;
}

const components = { Note };

export default components;
