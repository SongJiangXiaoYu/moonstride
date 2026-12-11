// 驾驶舱首页：会话实时流 + 追问输入 + 滚动跟随
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';

import { ConnectionHeader, StatusLine } from '../components/ConnectionHeader';
import { PromptBar } from '../components/PromptBar';
import { PressableScale } from '../components/PressableScale';
import { StreamRow } from '../components/StreamView';
import { useCockpit } from '../state/store';
import { theme } from '../theme';

export function CockpitScreen(): React.ReactElement {
  const { state, sendPrompt, interrupt, newSession, forgetPairing } = useCockpit();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [follow, setFollow] = useState(true);
  const [atBottom, setAtBottom] = useState(true);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distance = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const nearBottom = distance < 64;
    setAtBottom(nearBottom);
    // 用户上翻（离开底部）即暂停自动跟随
    setFollow(nearBottom);
  }, []);

  const scrollToBottom = useCallback(() => {
    setFollow(true);
    setAtBottom(true);
    scrollRef.current?.scrollToEnd({ animated: true });
  }, []);

  const itemCount = state.stream.length;
  const empty = itemCount === 0;

  const rows = useMemo(() => state.stream.map((item) => <StreamRow key={item.id} item={item} />), [state.stream]);

  return (
    <View style={styles.root}>
      <ConnectionHeader
        conn={state.conn}
        linkState={state.linkState}
        onNewSession={() => void newSession()}
        onForget={() => void forgetPairing()}
      />
      <StatusLine stats={state.stats} running={state.running} statusText={state.statusText} />

      <View style={styles.streamWrap}>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.streamContent}
          onScroll={onScroll}
          scrollEventThrottle={120}
          onContentSizeChange={() => {
            if (follow) scrollRef.current?.scrollToEnd({ animated: true });
          }}
          keyboardShouldPersistTaps="handled"
        >
          {empty ? (
            <Animated.View entering={FadeIn.duration(320)} style={styles.empty}>
              <Text style={styles.emptyTitle}>会话已就绪</Text>
              <Text style={styles.emptyText}>
                在下方输入指令开始本轮对话{'\n'}工具调用、记忆写入与审批会实时显示在这里
              </Text>
            </Animated.View>
          ) : (
            rows
          )}
          <View style={styles.streamSpacer} />
        </ScrollView>

        {!atBottom && !empty ? (
          <Animated.View
            entering={FadeInDown.duration(180)}
            exiting={FadeOut.duration(140)}
            style={styles.floatWrap}
            pointerEvents="box-none"
          >
            <PressableScale style={styles.floatBtn} onPress={scrollToBottom} scaleTo={0.92}>
              <Text style={styles.floatText}>回到底部 ↓</Text>
            </PressableScale>
          </Animated.View>
        ) : null}
      </View>

      <PromptBar
        running={state.running}
        onSend={(text) => void sendPrompt(text)}
        onInterrupt={() => void interrupt()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
  streamWrap: { flex: 1 },
  streamContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8 },
  streamSpacer: { height: 12 },
  empty: { alignItems: 'center', paddingTop: 72, paddingHorizontal: 24 },
  emptyTitle: { color: theme.colors.text, fontSize: 17, fontWeight: '700' },
  emptyText: {
    color: theme.colors.textDim,
    fontSize: 13,
    lineHeight: 21,
    textAlign: 'center',
    marginTop: 10,
  },
  floatWrap: { position: 'absolute', left: 0, right: 0, bottom: 12, alignItems: 'center' },
  floatBtn: {
    backgroundColor: theme.colors.cardActive,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  floatText: { color: theme.colors.textDim, fontSize: 12.5, fontWeight: '600' },
});
