// Moonstride 移动驾驶舱 · 深色主题（夜态黑 + 透白 + 雾绿，与桌面端同族配色）
export const theme = {
  colors: {
    bg: '#070908',
    bgElevated: '#0c0f0e',
    card: '#101312',
    cardActive: '#161a18',
    border: 'rgba(255, 255, 255, 0.10)',
    borderSoft: 'rgba(255, 255, 255, 0.06)',
    text: 'rgba(255, 255, 255, 0.92)',
    textDim: 'rgba(255, 255, 255, 0.62)',
    textFaint: 'rgba(255, 255, 255, 0.42)',
    accent: '#8fbfa6',
    accentSoft: 'rgba(143, 191, 166, 0.16)',
    success: '#79ad90',
    successSoft: 'rgba(121, 173, 144, 0.14)',
    warn: '#b08f52',
    warnSoft: 'rgba(176, 143, 82, 0.14)',
    danger: '#c68a80',
    dangerSoft: 'rgba(198, 138, 128, 0.14)',
    userBubble: '#161a18',
    overlay: 'rgba(4, 6, 5, 0.66)',
  },
  radius: { sm: 10, md: 16, lg: 22, xl: 28, pill: 999 },
  space: (n: number): number => n * 4,
} as const;

export const FONT = {
  mono: undefined as string | undefined, // 平台等宽兜底由组件自行处理
};
