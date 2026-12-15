import { Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

/**
 * 极简路由：用 hash 区分页面，避免为此引入 react-router。
 *   #/kline             → K 线行情（默认）
 *   #/volume            → 大盘分时量能对比（指数取上次选择）
 *   #/volume/<indexKey> → 直接打开指定指数，便于收藏 / 分享
 *   #/etf               → 国家队 ETF 持仓跟踪
 *
 * 页面一律按路由懒加载（React.lazy + 动态 import）：三个页面各自带着自己的 ECharts 图表代码，
 * 全部打进主包会让首屏无谓地等国家队 / 量能页的图表代码。
 */

const KlinePage = lazy(() => import('./pages/KlinePage.jsx'));
const VolumeComparePage = lazy(() => import('./pages/VolumeComparePage.jsx'));
const EtfHoldingPage = lazy(() => import('./pages/EtfHoldingPage.jsx'));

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

function Nav({ route }) {
  const tabs = [
    { hash: '#/kline', label: 'K 线行情' },
    { hash: '#/volume', label: '大盘量能对比' },
    { hash: '#/etf', label: '国家队 ETF' },
  ];
  return (
    <nav className="app-nav">
      <span className="app-nav-brand">数据站台</span>
      {tabs.map((t) => (
        <a key={t.hash} href={t.hash} className={route.startsWith(t.hash) ? 'active' : ''}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}

/** 懒加载占位：与各页面自己的 loading 文案区分开，避免误以为是取数慢 */
function PageFallback() {
  return <div className="page-fallback">页面加载中…</div>;
}

function App() {
  const route = useHashRoute();
  const [, page, segment] = route.split('/');

  return (
    <>
      <Nav route={route} />
      <Suspense fallback={<PageFallback />}>
        {page === 'volume' ? <VolumeComparePage indexKey={segment} />
          : page === 'etf' ? <EtfHoldingPage />
            : <KlinePage />}
      </Suspense>
    </>
  );
}

const container = document.getElementById('root');
createRoot(container).render(<App />);
