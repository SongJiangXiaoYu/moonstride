/**
 * Design tokens for Moonstride (shared across desktop web UI and future mobile).
 * Visual direction: 黑色 + 透白 + 一点点雾绿 —
 * 夜态（主展态）近纯黑带一丝绿灰底 + 透白玻璃层级；展态（浅色）雾白底
 * （带绿灰调）+ 透白玻璃 + 深墨字。强调色为低饱和雾绿，只做点睛
 * （选中态 / 开关开启 / 链接 / 焦点环 / 进度点缀），绝不大面积铺；
 * 警示金降饱和保留。玻璃质感（glass）：侧栏 / 浮层 / 命令栏使用玻璃面板
 * + 背景模糊；窗口背景光晕为雾绿 / 透白低饱和柔焦（大半径，禁霓虹）。
 *
 * Motion budget: 140–280ms transitions, cubic-bezier easing（进场用轻微
 * overshoot 弹簧），只动 transform/opacity, no flashing, no layout jumps.
 */

export interface MotionTokens {
  /** ms */
  durationFast: number;
  durationBase: number;
  durationSlow: number;
  easingStandard: string;
  easingDecelerate: string;
  easingAccelerate: string;
  /** 弹簧感进场（轻微 overshoot，幅度克制：位移 ≤8px / 缩放 ≤2%） */
  easingSpring: string;
}

/** 玻璃质感 token（v5）：面板半透明 + blur + 亮边框 + 柔影 + 光晕色。 */
export interface GlassTokens {
  /** 玻璃面板底色（透白半透明，透明度 ≤0.85 保证可读性） */
  panelBg: string;
  /** 动效降级 / reduced-motion 时的纯色替代（blur 关闭） */
  panelSolid: string;
  /** 1px 半透明亮边框 */
  border: string;
  /** 外侧 hairline（0.5–1px 暗边，增强玻璃边缘层次） */
  edge: string;
  /** backdrop-filter blur 半径 px（18–24） */
  blurPx: number;
  saturate: number;
  /** 柔影 */
  shadow: string;
  /** 背景光晕（雾绿）— 低饱和、大半径模糊用 */
  glowTeal: string;
  /** 背景光晕（透白） */
  glowGold: string;
}

export interface ThemeTokens {
  name: 'dark' | 'light';
  color: {
    bgBase: string;
    bgElevated: string;
    bgPanel: string;
    bgOverlay: string;
    surfaceGlass: string;
    surfaceHover: string;
    surfaceActive: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    border: string;
    borderStrong: string;
    accent: string;
    accentHover: string;
    accentSoft: string;
    accentText: string;
    success: string;
    warning: string;
    danger: string;
    info: string;
    codeBg: string;
    shadowColor: string;
  };
  glass: GlassTokens;
  space: { xs: number; sm: number; md: number; lg: number; xl: number; xxl: number };
  radius: { sm: number; md: number; lg: number; xl: number; full: number };
  font: {
    serif: string;
    sans: string;
    mono: string;
    sizeXs: number;
    sizeSm: number;
    sizeMd: number;
    sizeLg: number;
    sizeXl: number;
    size2xl: number;
    weightRegular: number;
    weightMedium: number;
    weightSemibold: number;
    lineHeight: number;
  };
  shadow: { sm: string; md: string; lg: string };
  motion: MotionTokens;
}

export const motion: MotionTokens = {
  durationFast: 160,
  durationBase: 280,
  durationSlow: 420,
  easingStandard: 'cubic-bezier(0.22, 1, 0.36, 1)',
  easingDecelerate: 'cubic-bezier(0.16, 1, 0.3, 1)',
  easingAccelerate: 'cubic-bezier(0.4, 0, 1, 1)',
  easingSpring: 'cubic-bezier(0.34, 1.45, 0.64, 1)',
};

const shared = {
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 },
  radius: { sm: 6, md: 10, lg: 14, xl: 20, full: 999 },
  font: {
    serif: "'New York', 'Iowan Old Style', 'Palatino Linotype', Georgia, 'Songti SC', serif",
    sans: "'OpenMono', system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    mono: "'OpenMono', 'SF Mono', 'JetBrains Mono', Consolas, ui-monospace, monospace",
    sizeXs: 11,
    sizeSm: 13,
    sizeMd: 15,
    sizeLg: 16,
    sizeXl: 22,
    size2xl: 30,
    weightRegular: 400,
    weightMedium: 500,
    weightSemibold: 600,
    lineHeight: 1.7,
  },
  motion,
} as const;

export const darkTheme: ThemeTokens = {
  name: 'dark',
  color: {
    /** 夜态：近纯黑底，带一丝绿灰 */
    bgBase: '#070908',
    bgElevated: '#0c0f0e',
    bgPanel: '#101312',
    bgOverlay: 'rgba(4, 6, 5, 0.62)',
    /** 层级表面 = 透白玻璃（微透明度白） */
    surfaceGlass: 'rgba(255, 255, 255, 0.045)',
    surfaceHover: 'rgba(255, 255, 255, 0.07)',
    surfaceActive: 'rgba(255, 255, 255, 0.11)',
    /** 透白文字阶：主 0.92 / 次 0.62 / 弱 0.42 */
    textPrimary: 'rgba(255, 255, 255, 0.92)',
    textSecondary: 'rgba(255, 255, 255, 0.62)',
    textMuted: 'rgba(255, 255, 255, 0.42)',
    /** hairline 描边 0.08–0.12 */
    border: 'rgba(255, 255, 255, 0.10)',
    borderStrong: 'rgba(255, 255, 255, 0.20)',
    /** 雾绿：低饱和柔绿，只做点睛（选中/开关/链接/焦点环/进度） */
    accent: '#8fbfa6',
    accentHover: '#a3cdb7',
    accentSoft: 'rgba(143, 191, 166, 0.16)',
    accentText: '#0b100d',
    success: '#79ad90',
    /** 警示金：保留金色相，降饱和 */
    warning: '#b08f52',
    danger: '#c68a80',
    info: '#8aa6bf',
    codeBg: 'rgba(255, 255, 255, 0.05)',
    shadowColor: 'rgba(0, 0, 0, 0.45)',
  },
  glass: {
    /** 夜态透白玻璃：白 0.04–0.08 + blur，底层光晕可透过来 */
    panelBg: 'rgba(255, 255, 255, 0.06)',
    panelSolid: '#0e1210',
    border: 'rgba(255, 255, 255, 0.12)',
    edge: 'rgba(0, 0, 0, 0.38)',
    blurPx: 28,
    saturate: 1.2,
    shadow: '0 18px 48px rgba(0, 0, 0, 0.34), 0 2px 8px rgba(0, 0, 0, 0.2)',
    /** 背景光晕（雾绿）— 低饱和、大半径模糊用 */
    glowTeal: 'rgba(143, 191, 166, 0.30)',
    /** 背景光晕（透白） */
    glowGold: 'rgba(255, 255, 255, 0.22)',
  },
  shadow: {
    sm: '0 1px 2px rgba(0, 0, 0, 0.28)',
    md: '0 6px 20px rgba(0, 0, 0, 0.32)',
    lg: '0 16px 44px rgba(0, 0, 0, 0.40)',
  },
  ...shared,
};

export const lightTheme: ThemeTokens = {
  name: 'light',
  color: {
    /** 展态：雾白底（带绿灰调） */
    bgBase: '#eef1ee',
    bgElevated: '#f7f9f7',
    bgPanel: '#e7ebe7',
    bgOverlay: 'rgba(18, 22, 20, 0.42)',
    /** 透白玻璃 */
    surfaceGlass: 'rgba(255, 255, 255, 0.5)',
    surfaceHover: 'rgba(20, 24, 26, 0.05)',
    surfaceActive: 'rgba(20, 24, 26, 0.09)',
    /** 深墨字阶：主 #14181a / 次 0.62 / 弱 0.42 */
    textPrimary: '#14181a',
    textSecondary: 'rgba(20, 24, 26, 0.62)',
    textMuted: 'rgba(20, 24, 26, 0.42)',
    border: 'rgba(20, 24, 26, 0.12)',
    borderStrong: 'rgba(20, 24, 26, 0.22)',
    /** 雾绿加深 */
    accent: '#4f7a66',
    accentHover: '#3f6653',
    accentSoft: 'rgba(79, 122, 102, 0.14)',
    accentText: '#ffffff',
    success: '#4e8766',
    /** 警示金：保留金色相，降饱和 */
    warning: '#a07e3e',
    danger: '#a85a50',
    info: '#577492',
    codeBg: 'rgba(20, 24, 26, 0.05)',
    shadowColor: 'rgba(20, 24, 26, 0.12)',
  },
  glass: {
    /** 展态透白玻璃 */
    panelBg: 'rgba(255, 255, 255, 0.5)',
    panelSolid: '#f2f5f2',
    border: 'rgba(255, 255, 255, 0.72)',
    edge: 'rgba(20, 24, 26, 0.10)',
    blurPx: 28,
    saturate: 1.2,
    shadow: '0 18px 50px rgba(20, 24, 26, 0.12), 0 2px 10px rgba(20, 24, 26, 0.06)',
    /** 背景光晕（雾绿） */
    glowTeal: 'rgba(143, 191, 166, 0.32)',
    /** 背景光晕（透白） */
    glowGold: 'rgba(255, 255, 255, 0.60)',
  },
  shadow: {
    sm: '0 1px 2px rgba(20, 24, 26, 0.06)',
    md: '0 6px 20px rgba(20, 24, 26, 0.08)',
    lg: '0 16px 44px rgba(20, 24, 26, 0.12)',
  },
  ...shared,
};

export const themes = { dark: darkTheme, light: lightTheme } as const;
export type ThemeName = keyof typeof themes;

/** Flatten a theme into `--ms-*` CSS custom properties (desktop consumption). */
export function themeToCssVars(theme: ThemeTokens): Record<string, string> {
  const vars: Record<string, string> = {};
  const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  const walk = (obj: Record<string, unknown>, prefix: string, pxKeys?: (key: string) => boolean) => {
    for (const [key, value] of Object.entries(obj)) {
      const name = kebab(key);
      if (typeof value === 'number') {
        vars[`--ms-${prefix}-${name}`] = pxKeys && pxKeys(key) ? `${value}px` : String(value);
      } else if (typeof value === 'string' && name !== 'name') {
        vars[`--ms-${prefix}-${name}`] = value;
      }
    }
  };
  walk(theme.color as unknown as Record<string, unknown>, 'color');
  walk(theme.glass as unknown as Record<string, unknown>, 'glass', (k) => k === 'blurPx');
  walk(theme.space as unknown as Record<string, unknown>, 'space', () => true);
  walk(theme.radius as unknown as Record<string, unknown>, 'radius', () => true);
  walk(theme.font as unknown as Record<string, unknown>, 'font', (k) => k.startsWith('size'));
  walk(theme.motion as unknown as Record<string, unknown>, 'motion', () => false);
  for (const [k, v] of Object.entries(theme.shadow)) vars[`--ms-shadow-${k}`] = v;
  return vars;
}
