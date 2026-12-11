/**
 * ToolCallCard.tsx — 工具调用卡片：
 * 一行摘要（工具名 + 参数摘要），展开看结果；折叠/展开带 ~150ms 帧动画
 * （3 帧 × 50ms，结果按帧逐段揭示）。
 */
import {useEffect, useState} from 'react';
import type {FC} from 'react';
import {Box, Text} from 'ink';
import {boxGlyphs, tone, truncate, wrapCount} from '../theme.js';

export interface ToolCardData {
  callId: string;
  tool: string;
  argsPreview: string;
  ok?: boolean;
  resultPreview?: string;
  durationMs?: number;
  open: boolean;
}

const ANIM_MS = 50;
const ANIM_FRAMES = 3;

export const ToolCallCard: FC<{
  data: ToolCardData;
  width: number;
  onToggle: () => void;
}> = ({data, width, onToggle}) => {
  const [frame, setFrame] = useState(0);
  const target = data.open ? ANIM_FRAMES : 0;

  // 折叠/展开帧动画：每 50ms 走一帧，共 150ms
  useEffect(() => {
    if (frame === target) return;
    const dir = target > frame ? 1 : -1;
    const timer = setTimeout(() => setFrame((f) => f + dir), ANIM_MS);
    return () => clearTimeout(timer);
  }, [frame, target]);

  const running = data.ok === undefined;
  const statusGlyph = running
    ? boxGlyphs.gear
    : data.ok
      ? boxGlyphs.check
      : boxGlyphs.cross;
  const statusColor = running ? tone.info : data.ok ? tone.ok : tone.danger;

  const inner = Math.max(16, width - 6);
  const resultLines = [
    `参数 ${data.argsPreview}`,
    data.resultPreview ? `结果 ${data.resultPreview}` : '结果 (进行中…)',
    data.durationMs !== undefined ? `耗时 ${data.durationMs}ms` : '耗时 …',
  ];
  const revealCount = Math.ceil((resultLines.length * frame) / ANIM_FRAMES);

  return (
    <Box flexDirection="column">
      <Box>
        <Text color={statusColor} bold>
          {statusGlyph}{' '}
        </Text>
        <Text bold color={tone.info}>
          {data.tool}{' '}
        </Text>
        <Text dimColor>{truncate(data.argsPreview, Math.max(12, inner - data.tool.length))}</Text>
        <Text color={tone.muted}>
          {' '}
          {frame > 0 ? boxGlyphs.arrowDown : boxGlyphs.arrowRight}
        </Text>
      </Box>
      {frame > 0 ? (
        <Box flexDirection="column" borderStyle="round" borderColor={data.ok === false ? tone.danger : tone.muted} paddingX={1}>
          {resultLines.slice(0, revealCount).map((line, i) => (
            <Text key={i} dimColor={!line.startsWith('结果') || running}>
              {truncate(line, inner + 2)}
            </Text>
          ))}
          {revealCount >= resultLines.length && data.ok === false ? (
            <Text color={tone.danger}>调用失败，已按策略回退</Text>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
};

/** 估算卡片渲染高度（滚动窗口用） */
export function toolCardHeight(data: ToolCardData, width: number): number {
  const inner = Math.max(16, width - 6);
  if (!data.open) return 2;
  return (
    2 +
    3 +
    wrapCount(`结果 ${data.resultPreview ?? ''}`, inner) +
    (data.ok === false ? 1 : 0)
  );
}

/** 供外部切换展开状态（Tab 快捷键） */
export function toggleCard(data: ToolCardData): ToolCardData {
  return {...data, open: !data.open};
}
