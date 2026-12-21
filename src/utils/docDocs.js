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

/** 路由（编码或未编码、带不带 .mdx）→ 文档是否可以打开 */
export function hasDoc(routePath) {
  return Boolean(findDoc(routePath));
}

// 已分享的旧地址仍可访问，面包屑与正文相对链接统一使用新路径。
const methodAliases = new Map([
  ['投研方法/主报告规范', '投研方法/公司研究方法'],
  ['投研方法/行业研究框架', '投研方法/行业研究方法'],
  ['投研方法/财报跟踪规范', '投研方法/跟踪报告写作方法'],
  ['投研方法/财报跟踪与复盘', '投研方法/跟踪报告写作方法'],
  ['投研方法/README', '投研方法/研报通用规范'],
  ['投研方法/成稿自检清单', '投研方法/研报数据复核清单'],
]);

export function normalizeDocRoute(routePath) {
  const route = decodeURIComponent(String(routePath || ''))
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.mdx?$/, '')
    .replace(/^研报\/研报模板\//, '投研方法/');
  return methodAliases.get(route) || route;
}

/** 路由 → { key, load }；找不到返回 null */
export function findDoc(routePath) {
  const clean = normalizeDocRoute(routePath);
  if (!clean) return null;
  const keys = ctx.keys();
  const want = `./${clean}.mdx`;
  const key = keys.find((k) => k === want) || keys.find((k) => k.toLowerCase() === want.toLowerCase());
  if (!key) return null;
  return { key, load: () => ctx(key) };
}

/**
 * 把文档源码里的站内相对链接解析成页面路由。
 * 文档按源码目录互相引用（如 `财报跟踪/2026中报.mdx`），
 * 这些路径在页面上要变成 `#/doc/<文档路径>`；目录链接（如 `财报跟踪/`）指向目录页。
 */
export function resolveDocHref(href, currentRoute = '') {
  const raw = String(href || '');
  if (!raw) return raw;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) return raw; // 外链 / 协议链接 / 本页锚点
  // mdast 会把 URL 里的中文百分号编码；这里先解码再按目录解析，最后统一编码一次
  let noFragment;
  try {
    noFragment = decodeURIComponent(raw.split('#')[0].split('?')[0]);
  } catch {
    noFragment = raw.split('#')[0].split('?')[0];
  }
  if (!noFragment) return raw;

  let segments;
  if (noFragment.startsWith('doc/')) {
    segments = noFragment.slice(4).split('/');
  } else if (noFragment.startsWith('/')) {
    segments = noFragment.slice(1).split('/');
  } else {
    const base = currentRoute.split('/').filter(Boolean);
    base.pop(); // 当前文档所在目录
    segments = [...base, ...noFragment.split('/')];
  }

  const stack = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }

  const target = stack.join('/').replace(/\.(?:mdx?|html)$/i, '');
  if (!target) return raw;
  return `#/doc/${target.split('/').map(encodeURIComponent).join('/')}`;
}
