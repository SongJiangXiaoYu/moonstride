import logoMark from '../assets/logo-mark.png';
/**
 * 自绘标题栏（tauri.conf.json decorations:false）：
 * 品牌行（月 logo + serif Moonstride + 侧栏折叠 + 搜索/命令面板）+
 * 主题切换 + 自绘窗口按钮（最小化/最大化-还原/关闭）。
 * 整栏 data-tauri-drag-region 可拖动；非 Tauri 环境隐藏窗口按钮，保留品牌行。
 */
import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../state/store';

function isTauriEnv(): boolean {
  return Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

interface TitleBarProps {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  railCollapsed: boolean;
  onToggleRail: () => void;
}

export function TitleBar({ sidebarCollapsed, onToggleSidebar, railCollapsed, onToggleRail }: TitleBarProps) {
  const { theme, toggleTheme, setPaletteOpen } = useApp();
  const [maximized, setMaximized] = useState(false);
  const tauri = isTauriEnv();

  // 最大化状态感知（isMaximized 切换图标）
  useEffect(() => {
    if (!tauri) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        setMaximized(await win.isMaximized());
        const un = await win.onResized(() => {
          void win
            .isMaximized()
            .then(setMaximized)
            .catch(() => undefined);
        });
        if (disposed) un();
        else unlisten = un;
      } catch {
        /* 非 Tauri 或事件不可用：图标停在初始态 */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [tauri]);

  const windowAction = useCallback(async (action: 'minimize' | 'toggleMaximize' | 'close') => {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      if (action === 'minimize') await win.minimize();
      else if (action === 'toggleMaximize') await win.toggleMaximize();
      else await win.close();
    } catch {
      /* ignore */
    }
  }, []);

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" data-tauri-drag-region>
        <span className="titlebar-logo" data-tauri-drag-region>
          <img src={logoMark} alt="" width={22} height={22} draggable={false} />
        </span>
        <span className="titlebar-name" data-tauri-drag-region>
          Moonstride
        </span>
        <button
          className="icon-btn"
          title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          onClick={onToggleSidebar}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth={1.6} />
            <path d="M9 4v16" stroke="currentColor" strokeWidth={1.6} />
            {sidebarCollapsed ? <path d="M13 9l3 3-3 3" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" /> : null}
          </svg>
        </button>
        <button className="icon-btn" title="搜索 / 命令面板 (Ctrl+K)" aria-label="搜索 / 命令面板" onClick={() => setPaletteOpen(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth={1.6} />
            <path d="M15.5 15.5L20 20" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="titlebar-spacer" data-tauri-drag-region />

      <div className="titlebar-right">
        <button
          className={`icon-btn ${railCollapsed ? '' : 'active'}`}
          title={railCollapsed ? '展开活动栏' : '收起活动栏'}
          aria-label={railCollapsed ? '展开活动栏' : '收起活动栏'}
          aria-pressed={!railCollapsed}
          onClick={onToggleRail}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M7 3.5h7.5L19 8v12.5H7z"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinejoin="round"
            />
            <path d="M14 3.5V8h5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
            <path d="M10 13h6M10 16.5h6" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
          </svg>
        </button>
        <button className="icon-btn" title="切换深色/浅色" aria-label="切换深色/浅色" onClick={toggleTheme}>
          {theme === 'dark' ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth={1.6} />
              <path
                d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M20 13.5A8 8 0 1 1 10.5 4a6.5 6.5 0 0 0 9.5 9.5z"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>

        {tauri ? (
          <div className="titlebar-win">
            <button className="win-btn" title="最小化" aria-label="最小化" onClick={() => void windowAction('minimize')}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3 8h10" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" />
              </svg>
            </button>
            <button
              className="win-btn"
              title={maximized ? '还原' : '最大化'}
              aria-label={maximized ? '还原' : '最大化'}
              onClick={() => void windowAction('toggleMaximize')}
            >
              {maximized ? (
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="3" y="5.5" width="7.5" height="7.5" rx="1" fill="none" stroke="currentColor" strokeWidth={1.2} />
                  <path d="M5.5 5.5V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1.5" fill="none" stroke="currentColor" strokeWidth={1.2} />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth={1.2} />
                </svg>
              )}
            </button>
            <button className="win-btn win-btn-close" title="关闭" aria-label="关闭" onClick={() => void windowAction('close')}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" />
              </svg>
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
