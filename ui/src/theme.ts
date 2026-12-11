/**
 * theme.ts — 设计 token：ANSI 调色板、间距、线框字符、ASCII logo。
 * 尊重 NO_COLOR / TERM=dumb：禁用颜色时所有 painter 原样返回文本。
 */

const noColor =
  Boolean(process.env.NO_COLOR) ||
  process.env.TERM === 'dumb' ||
  process.env.ANSI_COLORS_DISABLED === '1';

export const isColorEnabled = !noColor;

function sgr(codes: string): (text: string) => string {
  return (text: string) => (noColor ? text : `\u001b[${codes}m${text}\u001b[0m`);
}

/** 纯文本输出（非 TTY fallback）用的 ANSI painter */
export const paint = {
  bold: sgr('1'),
  dim: sgr('2'),
  italic: sgr('3'),
  underline: sgr('4'),
  cyan: sgr('36'),
  magenta: sgr('35'),
  green: sgr('32'),
  red: sgr('31'),
  yellow: sgr('33'),
  blue: sgr('34'),
  white: sgr('37'),
  gray: sgr('90'),
};

/** Ink <Text color> 用的色名 token；NO_COLOR 时为 undefined */
export type Tone =
  | 'cyan'
  | 'magenta'
  | 'green'
  | 'red'
  | 'yellow'
  | 'blue'
  | 'white'
  | 'gray'
  | undefined;

const t = (name: Exclude<Tone, undefined>): Tone => (noColor ? undefined : name);

export const tone = {
  primary: t('cyan'),
  accent: t('magenta'),
  ok: t('green'),
  danger: t('red'),
  warn: t('yellow'),
  info: t('blue'),
  muted: t('gray'),
  text: t('white'),
};

export const spacing = {
  padX: 1,
  gutter: 2,
  gap: 1,
};

export const boxGlyphs = {
  h: '─',
  v: '│',
  tl: '╭',
  tr: '╮',
  bl: '╰',
  br: '╯',
  bullet: '•',
  arrowRight: '▸',
  arrowDown: '▾',
  check: '✓',
  cross: '✗',
  warn: '⚠',
  gear: '⚙',
  spark: '✦',
  diamond: '◆',
  stream: '▌',
};

export const VERSION = '0.1.0';
export const PROTOCOL_VERSION = 'RPC v0.1';

/** 块状字母 logo：MOONSTRIDE（5 行） */
const GLYPHS: Record<string, string[]> = {
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  O: [' ███ ', '█   █', '█   █', '█   █', ' ███ '],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  S: [' ████', '█    ', ' ███ ', '    █', '████ '],
  T: ['█████', '  █  ', '  █  ', '  █  ', '  █  '],
  R: ['████ ', '█   █', '████ ', '█  █ ', '█   █'],
  I: ['███', ' █ ', ' █ ', ' █ ', '███'],
  D: ['████ ', '█   █', '█   █', '█   █', '████ '],
  E: ['████', '█   ', '███ ', '█   ', '████'],
};

export const logoArt: string[] = (() => {
  const rows: string[] = [];
  for (let r = 0; r < 5; r++) {
    rows.push('MOONSTRIDE'.split('').map((ch) => (GLYPHS[ch] ? GLYPHS[ch][r] : ' ')).join(' '));
  }
  return rows;
})();

export function truncate(text: string, max: number): string {
  if (max <= 1) return '';
  return text.length <= max ? text : text.slice(0, Math.max(1, max - 1)) + '…';
}

const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

/** 估算文本按宽度折行后的行数（用于滚动窗口） */
export function wrapCount(text: string, width: number): number {
  const w = Math.max(8, width);
  return stripAnsi(text)
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / w)), 0);
}

export function rule(width: number, char: string = boxGlyphs.h): string {
  return char.repeat(Math.max(4, width));
}
