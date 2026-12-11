/**
 * MemoryBadge.tsx — memory_written 事件触发的小徽标弹出动画。
 * 弹出帧由 80ms 定时器驱动（∙→○→◎→●），约 2.4s 后自动消失。
 */
import {useCallback, useEffect, useState} from 'react';
import type {FC} from 'react';
import {Box, Text} from 'ink';
import {boxGlyphs, tone, truncate} from '../theme.js';

export interface BadgeData {
  id: number;
  type: string;
  summary: string;
}

const POP_FRAMES = ['·', '∙', '○', '◎', '●', '◉'];

export const MemoryBadge: FC<{
  badge: BadgeData;
  width: number;
  onDone: () => void;
}> = ({badge, width, onDone}) => {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const iv = setInterval(() => {
      setFrame((f) => Math.min(POP_FRAMES.length - 1, f + 1));
    }, 80);
    const done = setTimeout(onDone, 2400);
    return () => {
      clearInterval(iv);
      clearTimeout(done);
    };
  }, [onDone]);

  const glyph = POP_FRAMES[frame];

  return (
    <Box justifyContent="flex-end">
      <Text color={tone.warn}>
        {glyph} {boxGlyphs.spark} 记忆已写入{' '}
      </Text>
      <Text dimColor>
        #{badge.id} [{badge.type}] {truncate(badge.summary, Math.max(12, width - 26))}
      </Text>
    </Box>
  );
};

/** 稳定引用的 onDone，避免动画 effect 重置 */
export function useBadgeDismiss(clear: () => void): () => void {
  return useCallback(() => clear(), [clear]);
}
