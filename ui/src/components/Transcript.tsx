/**
 * Transcript.tsx — 消息列表。
 * - 自动跟随滚动；用户上翻后暂停跟随（锚定绝对索引），回到底部恢复
 * - PageUp/PageDown 滚动
 * - 新消息入场微动画（左槽标记 ▚→▎→▏→消失，70ms/帧）
 */
import {useEffect, useState} from 'react';
import type {FC, ReactNode} from 'react';
import {Box, Text, useInput} from 'ink';
import {tone, wrapCount} from '../theme.js';
import {AssistantMessage} from './AssistantMessage.js';
import {ToolCallCard, toolCardHeight, type ToolCardData} from './ToolCallCard.js';

export type Item =
  | {kind: 'user'; id: number; text: string; born: number}
  | {kind: 'assistant'; id: number; text: string; streaming: boolean; born: number}
  | {kind: 'tool'; id: number; born: number; data: ToolCardData}
  | {kind: 'system'; id: number; text: string; tone?: 'info' | 'error' | 'success'; born: number}
  | {kind: 'turn'; id: number; text: string; born: number};

/** 联合类型上的分配式 Omit：Item 草稿（id/born 由 mkItem 生成） */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ItemDraft = DistributiveOmit<Item, 'id' | 'born'>;

function estimateHeight(item: Item, width: number): number {
  const inner = Math.max(12, width - 6);
  switch (item.kind) {
    case 'user':
      return wrapCount(`> ${item.text}`, inner) + 2;
    case 'assistant':
      return wrapCount(item.text, inner) + item.text.split('\n').length + (item.streaming ? 2 : 1);
    case 'tool':
      return toolCardHeight(item.data, width) + 1;
    case 'system':
      return wrapCount(item.text, inner) + 2;
    case 'turn':
      return 2;
  }
}

const GUTTER_FRAMES = ['▚', '▎', '▏', ''];
const ENTRANCE_MS = 70;

export const Transcript: FC<{
  items: Item[];
  height: number;
  width: number;
  onToggleTool: (id: number) => void;
}> = ({items, height, width, onToggleTool}) => {
  // 跟随锚点：null=跟随底部；数字=窗口末尾的绝对索引（上翻后暂停跟随）
  const [anchorEnd, setAnchorEnd] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  // 入场动画帧时钟（90ms 一帧，非阻塞定时器）
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 90);
    return () => clearInterval(timer);
  }, []);

  useInput((_input, key) => {
    if (key.pageUp) {
      setAnchorEnd((a) => {
        const cur = a ?? items.length;
        return Math.max(1, cur - 3);
      });
    } else if (key.pageDown) {
      setAnchorEnd((a) => {
        if (a === null) return null;
        const next = a + 3;
        return next >= items.length ? null : next;
      });
    }
  });

  // 集合收缩时防止锚点越界
  useEffect(() => {
    setAnchorEnd((a) => (a !== null && a > items.length ? Math.max(1, items.length) : a));
  }, [items.length]);

  const end = Math.min(anchorEnd ?? items.length, items.length);
  const windowItems: Item[] = [];
  let used = 0;
  for (let i = end - 1; i >= 0 && windowItems.length < 80; i--) {
    const h = estimateHeight(items[i], width);
    if (used + h > height && windowItems.length > 0) break;
    used += h;
    windowItems.unshift(items[i]);
  }
  const paused = anchorEnd !== null && anchorEnd < items.length;

  void tick; // tick 变化驱动入场动画重渲染

  return (
    <Box flexDirection="column" height={height}>
      {windowItems.map((item) => {
        const phase = Math.min(3, Math.floor((Date.now() - item.born) / ENTRANCE_MS));
        const gutter = GUTTER_FRAMES[phase] ?? '';
        return (
          <Box key={item.id}>
            <Text color={tone.accent} bold>
              {gutter ? `${gutter} ` : '  '}
            </Text>
            <Box flexDirection="column" flexGrow={1}>
              {renderItem(item, width, onToggleTool)}
            </Box>
          </Box>
        );
      })}
      <Box flexGrow={1} />
      {paused ? (
        <Box justifyContent="flex-end">
          <Text dimColor>
            ▲ 历史查看中（{items.length - end} 条新消息）· PageDown 回到底部
          </Text>
        </Box>
      ) : null}
    </Box>
  );
};

function renderItem(item: Item, width: number, onToggleTool: (id: number) => void): ReactNode {
  switch (item.kind) {
    case 'user':
      return (
        <Box>
          <Text color={tone.ok} bold>
            {'> '}
          </Text>
          <Text bold>{item.text}</Text>
        </Box>
      );
    case 'assistant':
      return <AssistantMessage text={item.text} streaming={item.streaming} width={width} />;
    case 'tool':
      return <ToolCallCard data={item.data} width={width} onToggle={() => onToggleTool(item.id)} />;
    case 'system': {
      const color = item.tone === 'error' ? tone.danger : item.tone === 'success' ? tone.ok : tone.muted;
      return (
        <Text color={color} dimColor={item.tone === undefined}>
          {item.text}
        </Text>
      );
    }
    case 'turn':
      return (
        <Text dimColor>
          ── {item.text} ──
        </Text>
      );
    default:
      return null;
  }
}
