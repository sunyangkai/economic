import { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

/**
 * 极简路由：用 hash 区分页面，避免为此引入 react-router。
 *   #/kline             → K 线行情（默认）
 *   #/volume            → 大盘分时量能对比（指数取上次选择）
 *   #/volume/<indexKey> → 直接打开指定指数，便于收藏 / 分享
 *   #/etf               → 国家队 ETF 持仓跟踪
 *   #/doc               → 文档研究列表
 *   #/doc/<路径>        → 文档页（doc/ 下的 .mdx，如 #/doc/估值理论/估值模型）
 *
 * 页面一律按路由懒加载（React.lazy + 动态 import）：三个页面各自带着自己的 ECharts 图表代码，
 * 全部打进主包会让首屏无谓地等国家队 / 量能页的图表代码。
 */

const KlinePage = lazy(() => import('./pages/KlinePage.jsx'));
const VolumeComparePage = lazy(() => import('./pages/VolumeComparePage.jsx'));
const EtfHoldingPage = lazy(() => import('./pages/EtfHoldingPage.jsx'));
const DocPage = lazy(() => import('./pages/DocPage.jsx'));

const DEFAULT_ROUTE = '#/kline';

function readRoute() {
  return window.location.hash || DEFAULT_ROUTE;
}

function useHashRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  return route;
}

/** 菜单栏图标（16px 线性 SVG，随文字颜色变化） */
function NavIcon({ kind }) {
  const common = {
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
  };
  if (kind === 'kline') {
    return (
      <svg {...common}>
        <path d="M5 2.5v15M3 7h4v4H3zM15 3.5v13M13 8h4v4h-4z" />
      </svg>
    );
  }
  if (kind === 'volume') {
    return (
      <svg {...common}>
        <path d="M4 16V9M10 16V4M16 16v-6" strokeWidth="2" />
      </svg>
    );
  }
  if (kind === 'doc') {
    return (
      <svg {...common}>
        <path d="M5 3h7l3 3v11H5z" />
        <path d="M8 9h5M8 12h5M8 15h3" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M10 2.5 17 6l-7 3.5L3 6z" />
      <path d="M3 10l7 3.5L17 10M3 14l7 3.5L17 14" />
    </svg>
  );
}

/**
 * 左侧菜单栏（2026-12-15 从顶部 tab 改为侧边栏）。
 * 桌面端固定贴左、纵向排布；≤900px 由 styles.css 收回为顶部横条。
 */
function Nav({ route }) {
  const tabs = [
    { hash: '#/kline', label: 'K 线行情', desc: '个股 K 线 · 分时', icon: 'kline' },
    { hash: '#/volume', label: '大盘量能对比', desc: '多指数同刻横比', icon: 'volume' },
    { hash: '#/etf', label: '国家队 ETF', desc: '持仓与份额追踪', icon: 'etf' },
    { hash: '#/doc', label: '文档研究', desc: '估值模型 · 公司报告', icon: 'doc' },
  ];
  return (
    <nav className="app-nav" aria-label="主导航">
      <div className="app-nav-brand">
        <span className="app-nav-mark" aria-hidden="true">◆</span>
        <span className="app-nav-brand-text">
          <span className="app-nav-name">数据站台</span>
          <span className="app-nav-tag">投研工作台</span>
        </span>
      </div>

      <div className="app-nav-group">
        <span className="app-nav-label">菜单</span>
        {tabs.map((t) => {
          const active = route.startsWith(t.hash);
          return (
            <a
              key={t.hash}
              href={t.hash}
              className={active ? 'active' : ''}
              aria-current={active ? 'page' : undefined}
              title={t.label}
            >
              <span className="app-nav-icon"><NavIcon kind={t.icon} /></span>
              <span className="app-nav-text">
                <span className="app-nav-title">{t.label}</span>
                <span className="app-nav-desc">{t.desc}</span>
              </span>
            </a>
          );
        })}
      </div>

      <div className="app-nav-foot">
        <span>数据仅供研究参考</span>
        <span>不构成投资建议</span>
      </div>
    </nav>
  );
}

/** 懒加载占位：与各页面自己的 loading 文案区分开，避免误以为是取数慢 */
function PageFallback() {
  return <div className="page-fallback">页面加载中…</div>;
}

function App() {
  const route = useHashRoute();
  const [, page, ...rest] = route.split('/');
  const segment = rest[0] || '';
  const docPath = rest.join('/');

  return (
    <div className="app-shell">
      <Nav route={route} />
      <div className="app-main">
        <Suspense fallback={<PageFallback />}>
          {page === 'doc' ? <DocPage docPath={docPath} />
            : page === 'volume' ? <VolumeComparePage indexKey={segment} />
              : page === 'etf' ? <EtfHoldingPage />
                : <KlinePage />}
        </Suspense>
      </div>
    </div>
  );
}

const container = document.getElementById('root');
createRoot(container).render(<App />);
