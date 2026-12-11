/**
 * AssistantMessage.tsx — 流式揭示 + markdown-lite 渲染。
 * 支持：**粗体**、`行内码`、```代码块```、# 标题、- 列表。
 * 流式期间末尾显示块状光标，文本随 delta 逐块增长。
 */
import type {FC, ReactNode} from 'react';
import {Box, Text} from 'ink';
import {boxGlyphs, tone, truncate} from '../theme.js';

type Block =
  | {type: 'code'; text: string}
  | {type: 'h'; text: string; level: number}
  | {type: 'li'; text: string}
  | {type: 'p'; text: string};

function parseBlocks(src: string): Block[] {
  const lines = src.split('\n');
  const blocks: Block[] = [];
  let code: string[] | null = null;
  let para: string[] = [];

  const flushPara = (): void => {
    if (para.length > 0) {
      blocks.push({type: 'p', text: para.join(' ')});
      para = [];
    }
  };

  for (const line of lines) {
    if (/^```/.test(line)) {
      if (code) {
        blocks.push({type: 'code', text: code.join('\n')});
        code = null;
      } else {
        flushPara();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      blocks.push({type: 'h', text: h[2], level: h[1].length});
      continue;
    }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) {
      flushPara();
      blocks.push({type: 'li', text: li[1]});
      continue;
    }
    if (line.trim() === '') {
      flushPara();
      continue;
    }
    para.push(line.trim());
  }
  // 流式期间未闭合的 ``` 代码块按已到达内容渲染
  if (code) blocks.push({type: 'code', text: code.join('\n')});
  flushPara();
  return blocks;
}

/** 行内：**粗体**、`行内码` */
function renderInline(text: string, keyBase: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) {
      nodes.push(
        <Text key={`${keyBase}-${i}`} bold color={tone.text}>
          {tok.slice(2, -2)}
        </Text>,
      );
    } else {
      nodes.push(
        <Text key={`${keyBase}-${i}`} backgroundColor={tone.muted} color={tone.warn}>
          {tok.slice(1, -1)}
        </Text>,
      );
    }
    last = m.index + tok.length;
    i += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export const AssistantMessage: FC<{
  text: string;
  streaming?: boolean;
  width: number;
  showCursor?: boolean;
}> = ({text, streaming = false, width, showCursor = true}) => {
  const blocks = parseBlocks(text);
  const inner = Math.max(16, width - 4);

  return (
    <Box flexDirection="column">
      {blocks.map((block, i) => {
        switch (block.type) {
          case 'h':
            return (
              <Box key={i}>
                <Text bold color={tone.accent}>
                  {'▍'}
                </Text>
                <Text bold color={tone.accent}>
                  {' '}
                  {block.text}
                </Text>
              </Box>
            );
          case 'li':
            return (
              <Box key={i}>
                <Text color={tone.primary}>{boxGlyphs.bullet} </Text>
                <Box flexDirection="column" flexGrow={1}>
                  <Text>{renderInline(block.text, `li-${i}`)}</Text>
                </Box>
              </Box>
            );
          case 'code':
            return (
              <Box key={i} flexDirection="column" borderStyle="single" borderColor={tone.muted} paddingX={1}>
                {block.text.split('\n').map((line, j) => (
                  <Text key={j} color={tone.ok}>
                    {truncate(line, inner + 2)}
                  </Text>
                ))}
              </Box>
            );
          default:
            return (
              <Box key={i}>
                <Text>{renderInline(block.text, `p-${i}`)}</Text>
              </Box>
            );
        }
      })}
      {streaming && showCursor ? (
        <Box>
          <Text color={tone.primary} bold>
            {boxGlyphs.stream}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
};
