/**
 * 左侧栏（IA-A 重组版）：
 * 「新建任务」导航行 → 导航四项（定时面板 / 圆桌小组 / 插件技能 / 控制中心，
 * 运行记录已并入控制台）→ 工作区会话列表（满宽行，无编号；编号只在任务页头部）。
 * 左下角只留「设置」入口（用户中心由首页头像进入）。
 * 玻璃面板质感（唯一常驻大面积 blur 层之一）；FLIP 进出；导航指示条 transform 过渡。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useApp, type ViewName } from '../state/store';
import { workspaceName } from '../lib/kernel-config';
import { FlipGroup } from '../lib/flip';

const NAV: Array<{ id: ViewName; label: string; icon: ReactNode }> = [
  {
    id: 'schedule',
    label: '定时面板',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth={1.5} />
        <path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: 'groups',
    label: '圆桌小组',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="8.5" cy="10" r="3" fill="none" stroke="currentColor" strokeWidth={1.5} />
        <circle cx="15.5" cy="10" r="3" fill="none" stroke="currentColor" strokeWidth={1.5} />
        <path d="M4 18c0-2.2 2-4 4.5-4M20 18c0-2.2-2-4-4.5-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'skills',
    label: '插件技能',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4l1.8 4.4L18.5 10l-4.7 1.6L12 16l-1.8-4.4L5.5 10l4.7-1.6z" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: 'console',
    label: '控制中心',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth={1.5} />
        <path d="M7 9.5l3 2.5-3 2.5M12.5 15h4.5" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
];

const RECENT_COUNT = 10;

export function Sidebar() {
  const {
    view,
    setView,
    sessions,
    activeSessionId,
    selectSession,
    newSession,
    renameSession,
    deleteSession,
    archiveSession,
    pinSession,
    exportSession,
    branchSession,
    archivedIds,
    health,
    approvals,
  } = useApp();
  const [treeOpen, setTreeOpen] = useState(true);
  const [menuFor, setMenuFor] = useState<{
    id: string;
    x: number;
    y: number;
    right: number;
    top: number;
    bottom: number;
    title: string;
  } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  useEffect(() => {
    if (!menuFor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuFor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuFor]);

  const visible = useMemo(
    () => sessions.filter((x) => !archivedIds.includes(x.session_id)).slice(0, RECENT_COUNT),
    [sessions, archivedIds],
  );

  return (
    <aside className="sidebar glass">
      <div className="sidebar-new">
        <button className="nav-row sidebar-new-btn lift" onClick={() => void newSession()}>
          <span className="nav-indicator" aria-hidden="true" />
          <span className="nav-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
            </svg>
          </span>
          新建任务
        </button>
      </div>

      <nav className="sidebar-nav">
        {NAV.map((n) => (
          <button
            key={n.id}
            className={`nav-row ${view === n.id ? 'active' : ''}`}
            aria-current={view === n.id ? 'page' : undefined}
            onClick={() => setView(n.id)}
          >
            <span className="nav-indicator" aria-hidden="true" />
            <span className="nav-icon">{n.icon}</span>
            {n.label}
            {n.id === 'console' && approvals.length > 0 ? <span className="nav-badge">{approvals.length}</span> : null}
          </button>
        ))}
      </nav>

      <div className="session-list">
        <button className="sidebar-section-head sidebar-tree-head" onClick={() => setTreeOpen((v) => !v)}>
          <span className={`sidebar-tree-chevron ${treeOpen ? 'open' : ''}`}>▾</span>
          <span className="project-name">{workspaceName(health)}</span>
          <span className="sidebar-section-count mono num">{sessions.length}</span>
        </button>
        {treeOpen ? (
          visible.length === 0 ? (
            <div className="sidebar-empty">暂无会话——用上方「新建任务」开始。</div>
          ) : (
            <FlipGroup>
              {visible.map((s) => {
                                if (renamingId === s.session_id) {
                  return (
                    <div key={s.session_id} className="session-item session-item-sub renaming">
                      <input
                        className="session-rename-input"
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            renameSession(s.session_id, renameDraft);
                            setRenamingId(null);
                          } else if (e.key === 'Escape') {
                            setRenamingId(null);
                          }
                        }}
                        onBlur={() => {
                          renameSession(s.session_id, renameDraft);
                          setRenamingId(null);
                        }}
                      />
                    </div>
                  );
                }
                return (
                  <button
                    key={s.session_id}
                    data-flip-id={`s-${s.session_id}`}
                    className={`session-item session-item-sub lift ${s.session_id === activeSessionId ? 'active' : ''}`}
                    title={s.title || '未命名会话'}
                    onClick={() => selectSession(s.session_id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setMenuFor({
                        id: s.session_id,
                        x: e.clientX,
                        y: e.clientY,
                        right: rect.right,
                        top: rect.top,
                        bottom: rect.bottom,
                        title: s.title || '未命名会话',
                      });
                    }}
                  >
                    <span className="session-title">{s.title || '未命名会话'}</span>
                  </button>
                );
              })}
            </FlipGroup>
          )
        ) : null}
      </div>

      {menuFor
        ? createPortal(
            <>
              <div
                className="session-ctx-backdrop"
                onClick={() => setMenuFor(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuFor(null);
                }}
              />
              <div
                className="session-ctx-menu"
                role="menu"
                style={{
                  /* 随鼠标弹出，并夹在视口内 */
                  left: menuFor.x,
                  top: menuFor.y,
                  transform: `translate(${menuFor.x + 204 > window.innerWidth ? '-100%' : '0'}, ${
                    menuFor.y + 320 > window.innerHeight ? '-100%' : '0'
                  })`,
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item"
                  onClick={() => {
                    pinSession(menuFor.id);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <path d="M12 3l2 6h6l-5 4 2 7-5-4-5 4 2-7-5-4h6z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                  </svg>
                  <span className="ctx-label">置顶对话</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item"
                  onClick={() => {
                    setRenameDraft(menuFor.title);
                    setRenamingId(menuFor.id);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <path d="M4 20l4.5-1 10-10-3.5-3.5-10 10L4 20z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                    <path d="M13.5 6.5l3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  <span className="ctx-label">重命名对话</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item"
                  onClick={() => {
                    archiveSession(menuFor.id);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <rect x="4" y="5" width="16" height="4" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M5.5 9v9.5h13V9M9.5 13h5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
                  </svg>
                  <span className="ctx-label">归档对话</span>
                </button>

                <div className="session-ctx-sep" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item"
                  onClick={() => {
                    selectSession(menuFor.id);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <path d="M5 6.5h14v9H8l-3 2.5z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                    <path d="M9 10h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  <span className="ctx-label">打开侧边聊天</span>
                </button>

                <div className="session-ctx-item has-sub" role="menuitem" aria-haspopup="menu">
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <rect x="8" y="8" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M15 8V6.5A1.5 1.5 0 0013.5 5H6.5A1.5 1.5 0 005 6.5v7A1.5 1.5 0 006.5 15H8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                  </svg>
                  <span className="ctx-label">复制</span>
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-more">
                    <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <div className="session-ctx-sub" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="session-ctx-item"
                      onClick={() => {
                        void navigator.clipboard?.writeText(menuFor.title).catch(() => undefined);
                        setMenuFor(null);
                      }}
                    >
                      复制标题
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="session-ctx-item"
                      onClick={() => {
                        exportSession(menuFor.id, menuFor.title);
                        setMenuFor(null);
                      }}
                    >
                      复制记录
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item"
                  onClick={() => {
                    branchSession(menuFor.id, menuFor.title);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <circle cx="7" cy="6" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <circle cx="7" cy="18" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <circle cx="17" cy="10" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M7 8v8M7 12h5c2 0 3-1 3-2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  </svg>
                  <span className="ctx-label">分支</span>
                </button>

                <div className="session-ctx-sep" role="separator" />

                <button
                  type="button"
                  role="menuitem"
                  className="session-ctx-item danger"
                  onClick={() => {
                    deleteSession(menuFor.id);
                    setMenuFor(null);
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="ctx-ic">
                    <path d="M5 7h14M9 7V5.5h6V7M7.5 7l1 12h7l1-12M10 10.5v6M14 10.5v6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="ctx-label">删除对话</span>
                </button>
              </div>
            </>,
            document.body,
          )
        : null}

      <div className="sidebar-foot">
        <button
          className={`nav-row sidebar-settings-row ${view === 'settings' ? 'active' : ''}`}
          onClick={() => setView('settings')}
        >
          <span className="nav-indicator" aria-hidden="true" />
          <span className="nav-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth={1.5} />
              <path
                d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
              />
            </svg>
          </span>
          设置
        </button>
      </div>
    </aside>
  );
}
