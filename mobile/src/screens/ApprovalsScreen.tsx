// 审批页：待审批操作列表（工具名 + 参数摘要 + 原因），批准/拒绝/加备注
import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, SlideOutRight, LinearTransition } from 'react-native-reanimated';

import { PressableScale } from '../components/PressableScale';
import { useCockpit, type ApprovalItem } from '../state/store';
import { theme } from '../theme';

function ApprovalCard({
  item,
  onRespond,
}: {
  item: ApprovalItem;
  onRespond: (callId: string, approved: boolean, note?: string) => void;
}): React.ReactElement {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const respond = (approved: boolean): void => {
    if (busy) return;
    setBusy(true);
    onRespond(item.callId, approved, note);
  };

  return (
    <Animated.View
      entering={FadeInDown.duration(260)}
      exiting={SlideOutRight.duration(260)}
      layout={LinearTransition.springify().damping(18)}
      style={styles.card}
    >
      <View style={styles.header}>
        <View style={styles.toolBadge}>
          <Text style={styles.toolBadgeText}>{item.tool}</Text>
        </View>
        <Text style={styles.time}>{new Date(item.ts).toLocaleTimeString('zh-CN', { hour12: false })}</Text>
      </View>

      <Text style={styles.sectionLabel}>参数</Text>
      <Text style={styles.args}>{item.argsPreview || '（无参数）'}</Text>

      <Text style={styles.sectionLabel}>原因</Text>
      <Text style={styles.reason}>{item.reason || '内核请求人工确认'}</Text>

      {noteOpen ? (
        <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)}>
          <TextInput
            style={styles.noteInput}
            value={note}
            onChangeText={setNote}
            placeholder="备注（可选，随审批一起提交）"
            placeholderTextColor={theme.colors.textFaint}
            multiline
            maxLength={500}
          />
        </Animated.View>
      ) : null}

      <View style={styles.actions}>
        <PressableScale
          style={[styles.btn, styles.approveBtn, busy && styles.btnBusy]}
          onPress={() => respond(true)}
          disabled={busy}
          scaleTo={0.94}
        >
          <Text style={styles.approveText}>{busy ? '提交中…' : '批准'}</Text>
        </PressableScale>
        <PressableScale
          style={[styles.btn, styles.rejectBtn, busy && styles.btnBusy]}
          onPress={() => respond(false)}
          disabled={busy}
          scaleTo={0.94}
        >
          <Text style={styles.rejectText}>拒绝</Text>
        </PressableScale>
        <PressableScale
          style={[styles.btn, styles.noteBtn]}
          onPress={() => setNoteOpen((v) => !v)}
          scaleTo={0.94}
        >
          <Text style={styles.noteText}>{noteOpen ? '收起备注' : '加备注'}</Text>
        </PressableScale>
      </View>
    </Animated.View>
  );
}

export function ApprovalsScreen(): React.ReactElement {
  const { state, respondApproval } = useCockpit();

  const onRespond = useCallback(
    (callId: string, approved: boolean, note?: string) => {
      void respondApproval(callId, approved, note);
    },
    [respondApproval],
  );

  return (
    <View style={styles.root}>
      <View style={styles.headerWrap}>
        <Text style={styles.title}>待审批</Text>
        <Text style={styles.subtitle}>
          {state.approvals.length > 0
            ? `内核等待 ${state.approvals.length} 项确认（300 秒超时视为拒绝）`
            : '需要人工确认的工具调用会出现在这里'}
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
      >
        {state.approvals.length === 0 ? (
          <Animated.View entering={FadeIn.duration(300)} style={styles.empty}>
            <View style={styles.emptyMark}>
              <Text style={styles.emptyMarkText}>✓</Text>
            </View>
            <Text style={styles.emptyText}>没有待审批操作</Text>
          </Animated.View>
        ) : (
          state.approvals.map((item) => (
            <ApprovalCard key={item.callId} item={item} onRespond={onRespond} />
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  headerWrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: '800' },
  subtitle: { color: theme.colors.textDim, fontSize: 12.5, marginTop: 5, lineHeight: 18 },
  scroll: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 },
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    padding: 16,
    marginBottom: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center' },
  toolBadge: {
    backgroundColor: theme.colors.warnSoft,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  toolBadgeText: { color: theme.colors.warn, fontSize: 12, fontWeight: '700' },
  time: { color: theme.colors.textFaint, fontSize: 11, marginLeft: 'auto' },
  sectionLabel: {
    color: theme.colors.textFaint,
    fontSize: 11,
    marginTop: 12,
    marginBottom: 4,
  },
  args: {
    color: theme.colors.textDim,
    fontSize: 12.5,
    lineHeight: 19,
    fontFamily: 'monospace',
  },
  reason: { color: theme.colors.text, fontSize: 13.5, lineHeight: 20 },
  noteInput: {
    backgroundColor: theme.colors.bgElevated,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.colors.text,
    fontSize: 13,
    marginTop: 12,
    minHeight: 44,
  },
  actions: { flexDirection: 'row', marginTop: 14 },
  btn: {
    flex: 1,
    borderRadius: theme.radius.md,
    paddingVertical: 11,
    alignItems: 'center',
    marginLeft: 8,
  },
  btnBusy: { opacity: 0.6 },
  approveBtn: { backgroundColor: theme.colors.success, marginLeft: 0 },
  approveText: { color: '#07130D', fontSize: 13.5, fontWeight: '700' },
  rejectBtn: { backgroundColor: theme.colors.dangerSoft },
  rejectText: { color: theme.colors.danger, fontSize: 13.5, fontWeight: '700' },
  noteBtn: { backgroundColor: theme.colors.cardActive },
  noteText: { color: theme.colors.textDim, fontSize: 13, fontWeight: '600' },
  empty: { alignItems: 'center', paddingTop: 80 },
  emptyMark: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: theme.colors.successSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyMarkText: { color: theme.colors.success, fontSize: 30, fontWeight: '800', marginTop: -3 },
  emptyText: { color: theme.colors.textDim, fontSize: 14, marginTop: 14 },
});
