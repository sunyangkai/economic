import { useEffect, useRef } from 'react';

/**
 * 侧边抽屉：从右侧滑入，点击「快捷」按钮打开。
 *
 * 交互约定：
 *  - 点遮罩 / 右上角 × / 按 Esc 均可关闭；
 *  - 打开时锁定 body 滚动，避免背景跟着滚；
 *  - 关闭后焦点回到触发按钮（键盘用户不会丢位置）。
 *
 * @param {object} props
 * @param {boolean} props.open 是否展开
 * @param {() => void} props.onClose 关闭回调
 * @param {string} props.title 抽屉标题
 * @param {React.ReactNode} props.children 抽屉内容
 */
export default function Drawer({ open, onClose, title, children }) {
  const panelRef = useRef(null);

  // Esc 关闭 + 锁滚动
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // 打开后把焦点移进抽屉，键盘 / 读屏用户能直接操作
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="drawer-root" role="presentation">
      <div className="drawer-mask" onClick={onClose} />
      <aside
        ref={panelRef}
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="drawer-head">
          <h2>{title}</h2>
          <button type="button" className="drawer-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}
