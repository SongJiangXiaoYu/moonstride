/**
 * ApprovalPrompt.tsx — 危险操作审批：
 * y=批准 / n=拒绝 / e=加备注（备注附加到响应后仍需 y/n 确认）。
 * 调用 approval/respond。
 */
import {useState} from 'react';
import type {FC} from 'react';
import {Box, Text, useInput} from 'ink';
import {boxGlyphs, tone, truncate} from '../theme.js';

export interface ApprovalData {
  callId: string;
  tool: string;
  argsPreview: string;
  reason: string;
}

export const ApprovalPrompt: FC<{
  approval: ApprovalData;
  width: number;
  onRespond: (approved: boolean, note?: string) => void;
}> = ({approval, width, onRespond}) => {
  const [mode, setMode] = useState<'choice' | 'note'>('choice');
  const [note, setNote] = useState('');

  useInput((input, key) => {
    if (mode === 'note') {
      if (key.return) {
        if (note.trim()) setMode('choice');
        return;
      }
      if (key.escape) {
        setNote('');
        setMode('choice');
        return;
      }
      if (key.backspace || key.delete) {
        setNote((n) => n.slice(0, -1));
        return;
      }
      if (input && input >= ' ') setNote((n) => n + input);
      return;
    }
    const ch = input.toLowerCase();
    if (ch === 'y') onRespond(true, note.trim() || undefined);
    else if (ch === 'n') onRespond(false, note.trim() || undefined);
    else if (ch === 'e') setMode('note');
  });

  const inner = Math.max(16, width - 6);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={tone.warn} paddingX={1}>
      <Text color={tone.warn} bold>
        {boxGlyphs.warn} 需要审批 · {approval.tool}
      </Text>
      <Text dimColor>{truncate(`参数 ${approval.argsPreview}`, inner + 2)}</Text>
      {approval.reason ? (
        <Text dimColor>{truncate(`原因 ${approval.reason}`, inner + 2)}</Text>
      ) : null}
      {note ? (
        <Text color={tone.info}>
          备注 {truncate(note, inner - 2)}
        </Text>
      ) : null}
      {mode === 'note' ? (
        <Text>
          <Text color={tone.accent} bold>
            备注输入中{' '}
          </Text>
          {note}
          <Text backgroundColor={tone.text} color="black">
            {' '}
          </Text>
          <Text dimColor>（Enter 确认备注，Esc 取消）</Text>
        </Text>
      ) : (
        <Text>
          <Text color={tone.ok} bold>
            [y] 批准
          </Text>
          {'  '}
          <Text color={tone.danger} bold>
            [n] 拒绝
          </Text>
          {'  '}
          <Text color={tone.info} bold>
            [e] 加备注
          </Text>
        </Text>
      )}
    </Box>
  );
};
