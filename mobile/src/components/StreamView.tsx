// 会话事件流渲染：流式文本逐块揭示 + 紧凑工具卡（点开详情）
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';

import type { StreamItem } from '../state/store';
import { theme } from '../theme';
import { PressableScale } from './PressableScale';

const itemLayout = LinearTransition.springify().damping(18).stiffness(160);

function UserBubble({ item }: { item: Extract<StreamItem, { type: 'user' }> }): React.ReactElement {
  return (
    <Animated.View entering={FadeInDown.duration(220)} layout={itemLayout} style={styles.userWrap}>
      <View style={styles.userBubble}>
        <Text style={styles.userText}>{item.text}</Text>
      </View>
    </Animated.View>
  );
}

function StreamingText({ item }: { item: Extract<StreamItem, { type: 'text' }> }): React.ReactElement {
  return (
    <Animated.View entering={FadeIn.duration(200)} layout={itemLayout} style={styles.assistantWrap}>
      <View style={styles.streamRow}>
        {item.chunks.map((chunk, i) => (
          <Animated.Text
            key={`${item.id}-${i}`}
            entering={FadeInDown.duration(160)}
            style={styles.assistantText}
          >
            {chunk}
          </Animated.Text>
        ))}
        {!item.done ? <View style={styles.caret} /> : null}
      </View>
    </Animated.View>
  );
}

function ToolCard({ item }: { item: Extract<StreamItem, { type: 'tool' }> }): React.ReactElement {
  const [expanded, setExpanded] = useState(false);
  const statusColor = item.running ? theme.colors.accent : item.ok ? theme.colors.success : theme.colors.danger;
  const statusLabel = item.running ? '运行中' : item.ok ? '完成' : '失败';

  return (
    <Animated.View entering={FadeInDown.duration(220)} layout={itemLayout}>
      <PressableScale style={styles.toolCard} onPress={() => setExpanded((v) => !v)} scaleTo={0.985}>
        <View style={styles.toolHeader}>
          <View style={[styles.toolDot, { backgroundColor: statusColor }]} />
          <Text style={styles.toolName} numberOfLines={1}>
            {item.tool}
          </Text>
          <View style={[styles.toolChip, { backgroundColor: `${statusColor}22` }]}>
            <Text style={[styles.toolChipText, { color: statusColor }]}>{statusLabel}</Text>
          </View>
        </View>
        <Text style={styles.toolArgs} numberOfLines={expanded ? undefined : 2}>
          {item.argsPreview || '（无参数）'}
        </Text>
        {expanded ? (
          <Animated.View entering={FadeIn.duration(180)} style={styles.toolDetail}>
            <View style={styles.divider} />
            <Text style={styles.toolDetailLabel}>结果</Text>
            <Text style={styles.toolDetailText}>{item.resultPreview || '（暂无）'}</Text>
            {item.durationMs !== null ? (
              <Text style={styles.toolMeta}>耗时 {item.durationMs} ms</Text>
            ) : null}
            <Text style={styles.toolMeta}>call_id: {item.callId}</Text>
          </Animated.View>
        ) : (
          <Text style={styles.toolExpandHint}>点按查看详情</Text>
        )}
      </PressableScale>
    </Animated.View>
  );
}

function StatusItem({ item }: { item: Extract<StreamItem, { type: 'status' }> }): React.ReactElement {
  return (
    <Animated.View entering={FadeIn.duration(200)} layout={itemLayout} style={styles.statusWrap}>
      <Text style={styles.statusText}>{item.text}</Text>
    </Animated.View>
  );
}

function MemoryItemRow({
  item,
}: {
  item: Extract<StreamItem, { type: 'memory' }>;
}): React.ReactElement {
  return (
    <Animated.View entering={FadeInDown.duration(240)} layout={itemLayout} style={styles.memoryWrap}>
      <Text style={styles.memoryBadge}>记忆落库</Text>
      <Text style={styles.memoryText} numberOfLines={2}>
        #{item.memoryId} · {item.memType} · {item.summary || '（无摘要）'}
      </Text>
    </Animated.View>
  );
}

function ErrorItem({ item }: { item: Extract<StreamItem, { type: 'error' }> }): React.ReactElement {
  return (
    <Animated.View entering={FadeInDown.duration(220)} layout={itemLayout} style={styles.errorWrap}>
      <Text style={styles.errorText}>⚠ {item.message}</Text>
    </Animated.View>
  );
}

export function StreamRow({ item }: { item: StreamItem }): React.ReactElement {
  switch (item.type) {
    case 'user':
      return <UserBubble item={item} />;
    case 'text':
      return <StreamingText item={item} />;
    case 'tool':
      return <ToolCard item={item} />;
    case 'status':
      return <StatusItem item={item} />;
    case 'memory':
      return <MemoryItemRow item={item} />;
    case 'error':
      return <ErrorItem item={item} />;
    default:
      return <View />;
  }
}

const styles = StyleSheet.create({
  userWrap: { alignItems: 'flex-end', marginTop: theme.space(3) },
  userBubble: {
    backgroundColor: theme.colors.userBubble,
    borderRadius: theme.radius.lg,
    borderBottomRightRadius: theme.radius.sm,
    paddingHorizontal: 14,
    paddingVertical: 10,
    maxWidth: '86%',
  },
  userText: { color: theme.colors.text, fontSize: 15, lineHeight: 22 },
  assistantWrap: { marginTop: theme.space(3) },
  streamRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline' },
  assistantText: { color: theme.colors.text, fontSize: 15.5, lineHeight: 24 },
  caret: {
    width: 2,
    height: 18,
    borderRadius: 1,
    backgroundColor: theme.colors.accent,
    marginLeft: 3,
    opacity: 0.9,
  },
  toolCard: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    padding: 12,
    marginTop: theme.space(3),
  },
  toolHeader: { flexDirection: 'row', alignItems: 'center' },
  toolDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 },
  toolName: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  toolChip: {
    marginLeft: 'auto',
    borderRadius: theme.radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  toolChipText: { fontSize: 11, fontWeight: '600' },
  toolArgs: {
    color: theme.colors.textDim,
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 6,
    fontFamily: 'monospace',
  },
  toolExpandHint: { color: theme.colors.textFaint, fontSize: 11, marginTop: 8 },
  toolDetail: { marginTop: 8 },
  divider: { height: 1, backgroundColor: theme.colors.borderSoft, marginBottom: 8 },
  toolDetailLabel: { color: theme.colors.textFaint, fontSize: 11, marginBottom: 4 },
  toolDetailText: { color: theme.colors.textDim, fontSize: 12.5, lineHeight: 19 },
  toolMeta: { color: theme.colors.textFaint, fontSize: 11, marginTop: 6 },
  statusWrap: { marginTop: theme.space(2.5), paddingLeft: 2 },
  statusText: { color: theme.colors.textFaint, fontSize: 12.5 },
  memoryWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.successSoft,
    borderRadius: theme.radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: theme.space(3),
  },
  memoryBadge: { color: theme.colors.success, fontSize: 11, fontWeight: '700', marginRight: 8 },
  memoryText: { color: theme.colors.textDim, fontSize: 12, flexShrink: 1 },
  errorWrap: {
    backgroundColor: theme.colors.dangerSoft,
    borderRadius: theme.radius.md,
    padding: 12,
    marginTop: theme.space(3),
  },
  errorText: { color: theme.colors.danger, fontSize: 13, lineHeight: 19 },
});
