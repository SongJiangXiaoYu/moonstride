// 追问输入框 + 中断按钮
import React, { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { FadeIn, FadeOut } from 'react-native-reanimated';

import { theme } from '../theme';
import { PressableScale } from './PressableScale';
import Animated from 'react-native-reanimated';
import { Text } from 'react-native';

interface Props {
  running: boolean;
  onSend: (text: string) => void;
  onInterrupt: () => void;
}

export function PromptBar({ running, onSend, onInterrupt }: Props): React.ReactElement {
  const [text, setText] = useState('');

  const send = (): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText('');
  };

  return (
    <View style={styles.wrap}>
      {running ? (
        <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} style={styles.runningRow}>
          <View style={styles.runningDot} />
          <Text style={styles.runningText}>会话运行中，可继续追问</Text>
          <PressableScale style={styles.interruptBtn} onPress={onInterrupt} scaleTo={0.94}>
            <Text style={styles.interruptText}>中断</Text>
          </PressableScale>
        </Animated.View>
      ) : null}
      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          value={text}
          onChangeText={setText}
          placeholder="向会话发送新指令…"
          placeholderTextColor={theme.colors.textFaint}
          multiline
          maxLength={2000}
        />
        <PressableScale
          style={[styles.sendBtn, !text.trim() && styles.sendBtnDisabled]}
          onPress={send}
          disabled={!text.trim()}
          scaleTo={0.9}
        >
          <Text style={styles.sendText}>↑</Text>
        </PressableScale>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.bgElevated,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
  },
  runningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  runningDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: theme.colors.accent,
    marginRight: 7,
  },
  runningText: { color: theme.colors.textDim, fontSize: 12, flex: 1 },
  interruptBtn: {
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.dangerSoft,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  interruptText: { color: theme.colors.danger, fontSize: 12.5, fontWeight: '600' },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end' },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 128,
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    color: theme.colors.text,
    fontSize: 15,
    lineHeight: 21,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: theme.colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 10,
  },
  sendBtnDisabled: { backgroundColor: theme.colors.border },
  sendText: { color: '#0A0D13', fontSize: 20, fontWeight: '700', marginTop: -2 },
});
