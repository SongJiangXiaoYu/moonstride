// 顶部连接状态 + 状态行（token / 成本）
import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  Easing,
} from 'react-native-reanimated';

import type { Stats } from '../state/store';
import type { ConnectionInfo, LinkState } from '../transport/client';
import { theme } from '../theme';
import { PressableScale } from './PressableScale';

function linkLabel(state: LinkState | null): { text: string; color: string } {
  switch (state) {
    case 'open':
      return { text: '已连接', color: theme.colors.success };
    case 'connecting':
      return { text: '连接中…', color: theme.colors.warn };
    case 'reconnecting':
      return { text: '断线重连中…', color: theme.colors.danger };
    default:
      return { text: '未连接', color: theme.colors.textFaint };
  }
}

interface HeaderProps {
  conn: ConnectionInfo | null;
  linkState: LinkState | null;
  onNewSession: () => void;
  onForget: () => void;
}

export function ConnectionHeader({ conn, linkState, onNewSession, onForget }: HeaderProps): React.ReactElement {
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(
      withTiming(linkState === 'open' ? 1.35 : 1.9, { duration: 900, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
  }, [linkState, pulse]);

  const dotStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
    opacity: linkState === 'open' ? 1 : 0.75,
  }));

  const label = linkLabel(linkState);

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <View style={styles.left}>
          <View style={styles.dotWrap}>
            <Animated.View style={[styles.dot, { backgroundColor: label.color }, dotStyle]} />
          </View>
          <View>
            <Text style={styles.title}>Moonstride</Text>
            <Text style={styles.connText}>
              {label.text}
              {conn ? ` · ${conn.host}:${conn.port}` : ''}
            </Text>
          </View>
        </View>
        <View style={styles.actions}>
          <PressableScale style={styles.actionBtn} onPress={onNewSession} scaleTo={0.92}>
            <Text style={styles.actionText}>新会话</Text>
          </PressableScale>
          <PressableScale style={styles.actionBtnGhost} onPress={onForget} scaleTo={0.92}>
            <Text style={styles.actionTextGhost}>断开</Text>
          </PressableScale>
        </View>
      </View>
    </View>
  );
}

interface StatusProps {
  stats: Stats;
  running: boolean;
  statusText: string | null;
}

export function StatusLine({ stats, running, statusText }: StatusProps): React.ReactElement {
  const tokens = stats.inputTokens + stats.outputTokens;
  return (
    <Animated.View entering={FadeInDown.duration(220)} style={styles.statusLine}>
      <View style={[styles.chip, running ? styles.chipActive : undefined]}>
        <Text style={[styles.chipText, running ? styles.chipTextActive : undefined]}>
          {running ? statusText ?? '运行中…' : '空闲'}
        </Text>
      </View>
      <View style={styles.chip}>
        <Text style={styles.chipText}>
          {tokens.toLocaleString('en-US')} tokens
        </Text>
      </View>
      <View style={styles.chip}>
        <Text style={styles.chipText}>${stats.costUsd.toFixed(4)}</Text>
      </View>
      {stats.lastDurationMs !== null ? (
        <View style={styles.chip}>
          <Text style={styles.chipText}>{(stats.lastDurationMs / 1000).toFixed(1)}s</Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 },
  row: { flexDirection: 'row', alignItems: 'center' },
  left: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  dotWrap: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  title: { color: theme.colors.text, fontSize: 17, fontWeight: '700', letterSpacing: 0.3 },
  connText: { color: theme.colors.textDim, fontSize: 11.5, marginTop: 2 },
  actions: { flexDirection: 'row' },
  actionBtn: {
    backgroundColor: theme.colors.accentSoft,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginLeft: 8,
  },
  actionText: { color: theme.colors.accent, fontSize: 12.5, fontWeight: '600' },
  actionBtnGhost: {
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginLeft: 8,
  },
  actionTextGhost: { color: theme.colors.textDim, fontSize: 12.5, fontWeight: '600' },
  statusLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  chip: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginRight: 7,
    marginBottom: 4,
  },
  chipActive: { backgroundColor: theme.colors.accentSoft },
  chipText: { color: theme.colors.textDim, fontSize: 11.5, fontVariant: ['tabular-nums'] },
  chipTextActive: { color: theme.colors.accent },
});
