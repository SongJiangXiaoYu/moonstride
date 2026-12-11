/**
 * StatusBar.tsx — provider/model、token 用量、成本、记忆数、活动指示灯。
 */
import type {FC} from 'react';
import {Box, Text} from 'ink';
import {boxGlyphs, tone} from '../theme.js';
import {Spinner} from './Spinner.js';

export const StatusBar: FC<{
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  memoryCount: number;
  statusText: string;
  width: number;
}> = ({provider, model, inputTokens, outputTokens, costUsd, memoryCount, statusText, width}) => {
  void width;
  return (
    <Box>
      <Text color={tone.primary} bold>
        {boxGlyphs.diamond} {provider}/{model}
      </Text>
      <Text dimColor>
        {'  '}
        {boxGlyphs.v} {'  '}⇅ {inputTokens}/{outputTokens} tok
      </Text>
      <Text dimColor>
        {'  '}
        {boxGlyphs.v} {'  '}$ {costUsd.toFixed(4)}
      </Text>
      <Text dimColor>
        {'  '}
        {boxGlyphs.v} {'  '}⌘ {memoryCount} 记忆
      </Text>
      <Box flexGrow={1} justifyContent="flex-end">
        {statusText ? (
          <Spinner label={statusText} />
        ) : (
          <Text dimColor>{boxGlyphs.stream} 空闲</Text>
        )}
      </Box>
    </Box>
  );
};
