/**
 * Input.tsx — 单行输入 + 占位提示 + 快捷键提示，Enter 发送。
 * 支持光标左右移动、退格删除、↑/↓ 历史命令回溯。
 */
import {useRef, useState} from 'react';
import type {FC} from 'react';
import {Box, Text, useInput} from 'ink';
import {tone, truncate} from '../theme.js';

export const InputLine: FC<{
  onSubmit: (text: string) => void;
  width: number;
  disabled?: boolean;
  placeholder?: string;
}> = ({onSubmit, width, disabled = false, placeholder = '输入消息… (/help 查看命令，Enter 发送)'}) => {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [flash, setFlash] = useState(false);
  const historyRef = useRef<string[]>([]);
  const [histPos, setHistPos] = useState(-1);

  useInput(
    (input, key) => {
      if (key.return) {
        const text = value;
        if (text.trim()) {
          historyRef.current.push(text);
          if (historyRef.current.length > 100) historyRef.current.shift();
        }
        setValue('');
        setCursor(0);
        setHistPos(-1);
        setFlash(true);
        setTimeout(() => setFlash(false), 120);
        onSubmit(text);
        return;
      }
      if (key.backspace || key.delete) {
        if (cursor > 0) {
          setValue((v) => v.slice(0, cursor - 1) + v.slice(cursor));
          setCursor((c) => c - 1);
        }
        return;
      }
      if (key.leftArrow) {
        setCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((c) => Math.min(value.length, c + 1));
        return;
      }
      if (key.upArrow) {
        const h = historyRef.current;
        if (h.length === 0) return;
        const next = histPos < 0 ? h.length - 1 : Math.max(0, histPos - 1);
        setHistPos(next);
        setValue(h[next]);
        setCursor(h[next].length);
        return;
      }
      if (key.downArrow) {
        const h = historyRef.current;
        if (histPos < 0) return;
        const next = histPos + 1;
        if (next >= h.length) {
          setHistPos(-1);
          setValue('');
          setCursor(0);
        } else {
          setHistPos(next);
          setValue(h[next]);
          setCursor(h[next].length);
        }
        return;
      }
      if (key.tab || key.escape || key.ctrl || key.meta) return;
      if (input && input >= ' ') {
        setValue((v) => v.slice(0, cursor) + input + v.slice(cursor));
        setCursor((c) => c + input.length);
      }
    },
    {isActive: !disabled},
  );

  const before = value.slice(0, cursor);
  const at = value[cursor] ?? ' ';
  const after = value.slice(cursor + 1);

  return (
    <Box>
      <Text color={flash ? tone.ok : tone.accent} bold>
        ❯{' '}
      </Text>
      {value.length === 0 ? (
        <Text dimColor>{truncate(placeholder, Math.max(10, width - 4))}</Text>
      ) : (
        <Text>
          {before}
          <Text backgroundColor={tone.text} color="black">
            {at === ' ' ? ' ' : at}
          </Text>
          {after}
        </Text>
      )}
    </Box>
  );
};
