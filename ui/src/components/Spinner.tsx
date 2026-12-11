/**
 * Spinner.tsx — 自研顺滑 spinner：braille/点阵帧 + 正弦缓动节奏。
 * 帧由 60ms 定时器驱动，速度随时间做缓动起伏，不阻塞事件循环。
 */
import {useEffect, useRef, useState} from 'react';
import type {FC} from 'react';
import {Text} from 'ink';
import {tone} from '../theme.js';

const DEFAULT_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const DOT_FRAMES = ['∙∙∙', '●∙∙', '∙●∙', '∙∙●', '∙∙∙', '∙∙●', '∙●∙', '●∙∙'];

export const Spinner: FC<{
  label?: string;
  frames?: string[];
  color?: typeof tone.primary;
}> = ({label, frames = DEFAULT_FRAMES, color = tone.primary}) => {
  const [idx, setIdx] = useState(0);
  const startRef = useRef(Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      const t = (Date.now() - startRef.current) / 1000;
      // 缓动：基础匀速 + 正弦调制，节奏有呼吸感
      const eased = t + 0.4 * Math.sin(t * 2.1);
      setIdx(((Math.floor(eased * 12) % frames.length) + frames.length) % frames.length);
    }, 60);
    return () => clearInterval(timer);
  }, [frames.length]);

  return (
    <Text color={color}>
      {frames[idx]}
      {label ? ` ${label}` : ''}
    </Text>
  );
};

/** 点阵三灯活动指示（StatusBar 用） */
export const DotPulse: FC<{color?: typeof tone.primary}> = ({color = tone.ok}) => {
  return <Spinner frames={DOT_FRAMES} color={color} />;
};
