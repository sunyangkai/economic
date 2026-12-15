/**
 * 文档正文（doc/ 下的 .mdx）加载层。
 *
 * 约定（2026-12-15 定案）：唯一源文件是 .mdx，不产出、不提交编译后的 HTML 副本；
 * 用 webpack 的 import.meta.webpackContext 惰性收集 doc/ 下全部 .mdx，每篇一个有独立
 * chunk 的 MDX 组件——打开哪篇才加载哪篇；样式一律由 src/doc.css 按标签给。
 *
 * 路由里允许两种写法：`估值理论/估值模型` 与 `估值理论/估值模型.mdx`。
 */

const ctx = import.meta.webpackContext('../../doc', {
  recursive: true,
  regExp: /\.mdx$/,
  mode: 'lazy',
});

/** doc/ 下已迁移为 .mdx 的文档（供列表页用；目录名当作分组） */
export function listDocs() {
  return ctx
    .keys()
    .filter((k) => !k.endsWith('/README.mdx'))
    .map((k) => {
      const route = k.replace(/^\.\//, '').replace(/\.mdx$/, '');
      const parts = route.split('/');
      return {
        route,
        dir: parts.slice(0, -1).join('/'),
        name: parts[parts.length - 1],
      };
    })
    .sort((a, b) => a.route.localeCompare(b.route, 'zh'));
}

/** 路由 → { key, load }；找不到返回 null */
export function findDoc(routePath) {
  const clean = decodeURIComponent(String(routePath || ''))
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.mdx$/, '');
  if (!clean) return null;
  const keys = ctx.keys();
  const want = `./${clean}.mdx`;
  const key = keys.find((k) => k === want) || keys.find((k) => k.toLowerCase() === want.toLowerCase());
  if (!key) return null;
  return { key, load: () => ctx(key) };
}
