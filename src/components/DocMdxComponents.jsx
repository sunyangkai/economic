import { createContext, useContext } from 'react';

/**
 * MDX 文档里可用的自定义标签（PascalCase 组件）。
 * 用法只给语义，不给样式——所有样式在 src/doc.css 里按标签/约定 class 定义：
 *
 *   <Note>口径：合并报表。</Note>
 *   <Note type="warn">风险提示……</Note>
 *
 * <Subsections> 将章内的 ## 标题作为当前 h3 的子项，同时保留目录入口。
 */

/** 提示 / 口径 / 风险块：源码 <Note type="tip|warn|info">…</Note> */
export function Note({ type = 'info', children }) {
  const cls = type === 'warn' ? 'doc-note doc-note-warn'
    : type === 'tip' ? 'doc-note doc-note-tip'
      : 'doc-note';
  return <aside className={cls}>{children}</aside>;
}

const InSubsections = createContext(false);

export function Subsections({ children }) {
  return <InSubsections.Provider value>{children}</InSubsections.Provider>;
}

function Heading2(props) {
  return useContext(InSubsections) ? <h4 {...props} data-toc="true" /> : <h2 {...props} />;
}

const components = { Note, Subsections, h2: Heading2 };

export default components;
