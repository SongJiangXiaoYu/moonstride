/**
 * App shell：布局、快捷键、浮层、主题 + 外观应用。
 * v5：窗口背景 = 夜态近黑 / 展态雾白底 + 雾绿/透白柔焦光晕层（大半径、低饱和）；页面切换 8px 上移
 * 淡入（弹簧缓动，transform/opacity only）；尊重 prefers-reduced-motion / 动效开关。
 */
import { useEffect, useRef, useState } from 'react';
import { themes, themeToCssVars, type ThemeTokens } from '@moonstride/shared';
import { AppProvider, useApp } from './state/store';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { StatusBar } from './components/StatusBar';
import { HomePage } from './components/HomePage';
import { ConsolePage } from './components/ConsolePage';
import { ChatView } from './components/ChatView';
import { GroupsPage } from './components/GroupsPage';
import { SchedulePage, AgentsPage } from './components/IntroPages';
import { SkillsPage } from './components/SkillsPage';
import { SettingsPage } from './components/SettingsPage';
import { UserCenterPage } from './components/UserCenterPage';
import { ApprovalCenter } from './components/ApprovalCenter';
import { CommandPalette } from './components/CommandPalette';
import { PairPanel } from './components/PairPanel';
import { RightRail } from './components/RightRail';

function applyTheme(name: 'dark' | 'light'): void {
  const root = document.documentElement;
  const vars = themeToCssVars(themes[name]);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.theme = name;
}

/**
 * 外观偏好应用：
 * - 字号：按 fontScale 运行时覆盖 --ms-font-size-*（theme.ts 的 token 值不变，仅缩放覆盖）
 * - 密度：data-density=compact|cozy，CSS 调整间距
 * - 动效：data-motion=on|off，off 时 CSS 将过渡压到 1ms、玻璃降纯色
 */
function applyAppearance(fontScale: number, density: 'compact' | 'cozy', motion: boolean, theme: ThemeTokens): void {
  const root = document.documentElement;
  const font = theme.font;
  for (const key of ['sizeXs', 'sizeSm', 'sizeMd', 'sizeLg', 'sizeXl', 'size2xl'] as const) {
    root.style.setProperty(`--ms-font-${key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}`, `${Math.round(font[key] * fontScale)}px`);
  }
  root.dataset.density = density;
  root.dataset.motion = motion ? 'on' : 'off';
}

function Shell() {
  const {
    view,
    theme,
    appearance,
    paletteOpen,
    setPaletteOpen,
    pairOpen,
    approvalCenterOpen,
    setApprovalCenterOpen,
    newSession,
  } = useApp();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [railCollapsed, setRailCollapsed] = useState(true);
  const [pageKey, setPageKey] = useState(0);
  const prevView = useRef(view);
  const firstTheme = useRef(true);

  useEffect(() => {
    applyTheme(theme);
    applyAppearance(appearance.fontScale, appearance.density, appearance.motion, themes[theme]);
    // 主题切换过渡（300ms 全站 background/color 渐变）；尊重动效开关与 reduced-motion
    if (firstTheme.current) {
      firstTheme.current = false;
      return;
    }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!appearance.motion || reduce) return;
    const root = document.documentElement;
    root.classList.add('theme-transition');
    const t = window.setTimeout(() => root.classList.remove('theme-transition'), 340);
    return () => window.clearTimeout(t);
  }, [theme, appearance.fontScale, appearance.density, appearance.motion]);

  // 视图切换：触发一次进场动画（页面级共享动效）
  useEffect(() => {
    if (prevView.current !== view) {
      prevView.current = view;
      setPageKey((k) => k + 1);
    }
  }, [view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void newSession();
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setApprovalCenterOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const page =
    view === 'home' ? (
      <HomePage />
    ) : view === 'console' || view === 'runs' ? (
      <ConsolePage />
    ) : view === 'chat' ? (
      <ChatView />
    ) : view === 'groups' ? (
      <GroupsPage />
    ) : view === 'skills' ? (
      <SkillsPage />
    ) : view === 'schedule' ? (
      <SchedulePage />
    ) : view === 'agents' ? (
      <AgentsPage />
    ) : view === 'user' ? (
      <UserCenterPage />
    ) : (
      /* settings / memory / remote 均进入设置页 */
      <SettingsPage />
    );

  return (
    <div className="app-frame">
      {/* 柔焦光晕层：雾绿/透白、大半径、低饱和（装饰性，禁霓虹） */}
      <div className="ambient" aria-hidden="true">
        <div className="ambient-glow ambient-glow-teal" />
        <div className="ambient-glow ambient-glow-gold" />
      </div>

      <TitleBar sidebarCollapsed={sidebarCollapsed} onToggleSidebar={() => setSidebarCollapsed((c) => !c)} railCollapsed={railCollapsed} onToggleRail={() => setRailCollapsed((c) => !c)} />
      <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${railCollapsed ? 'rail-collapsed' : ''}`}>
        <Sidebar />
        <div className="main-col">
          <main className="main-content">
            <div className="page-stage" key={pageKey}>
              {page}
            </div>
          </main>
          <StatusBar />
        </div>
        <RightRail />
      </div>

      {approvalCenterOpen ? <ApprovalCenter /> : null}
      {paletteOpen ? <CommandPalette /> : null}
      {pairOpen ? <PairPanel /> : null}
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
