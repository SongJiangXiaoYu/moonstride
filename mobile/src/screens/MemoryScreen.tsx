// 记忆快查：搜索 + 详情 + 纠错（改 content/confidence）
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition } from 'react-native-reanimated';

import { PressableScale } from '../components/PressableScale';
import type { MemoryItem } from '../protocol';
import { rpcCall } from '../transport/client';
import { useCockpit } from '../state/store';
import { theme } from '../theme';

const TYPE_FILTERS = [
  { key: '', label: '全部' },
  { key: 'working', label: 'working' },
  { key: 'episodic', label: 'episodic' },
  { key: 'semantic', label: 'semantic' },
  { key: 'procedural', label: 'procedural' },
];

interface MemorySearchResult {
  items: MemoryItem[];
  total?: number;
}

export function MemoryScreen(): React.ReactElement {
  const { state } = useCockpit();
  const conn = state.conn;

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MemoryItem | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [draftConfidence, setDraftConfidence] = useState('');
  const [saving, setSaving] = useState(false);

  const search = useCallback(async () => {
    if (!conn) return;
    setBusy(true);
    setError(null);
    try {
      const params: Record<string, unknown> = { limit: 30 };
      if (typeFilter) params.type = typeFilter;
      const result = query.trim()
        ? await rpcCall<MemorySearchResult>(conn, 'memory/search', { query: query.trim(), ...params })
        : await rpcCall<MemorySearchResult>(conn, 'memory/list', params);
      setItems(result.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [conn, query, typeFilter]);

  useEffect(() => {
    void search();
    // 首次与筛选变化时自动检索
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter]);

  const openDetail = (item: MemoryItem): void => {
    setSelected(item);
    setEditMode(false);
    setDraftContent(item.content);
    setDraftConfidence(item.confidence != null ? String(item.confidence) : '0.8');
  };

  const saveCorrection = async (): Promise<void> => {
    if (!conn || !selected) return;
    const confidence = Number(draftConfidence);
    if (!draftContent.trim()) {
      setError('内容不能为空');
      return;
    }
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      setError('置信度需为 0 到 1 之间的数值');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // 契约无 memory/update：纠错 = 写入修正条目 + 删除旧条目
      await rpcCall<{ id: number }>(conn, 'memory/put', {
        type: selected.type,
        content: draftContent.trim(),
        summary: selected.summary ?? undefined,
        source: selected.source ?? undefined,
        confidence,
      });
      await rpcCall<{ ok: boolean }>(conn, 'memory/forget', { id: selected.id });
      setSelected(null);
      setEditMode(false);
      await search();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const forget = async (): Promise<void> => {
    if (!conn || !selected) return;
    setSaving(true);
    try {
      await rpcCall<{ ok: boolean }>(conn, 'memory/forget', { id: selected.id });
      setSelected(null);
      await search();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const countLabel = useMemo(
    () => (busy ? '检索中…' : `共 ${items.length} 条`),
    [busy, items.length],
  );

  return (
    <View style={styles.root}>
      <View style={styles.headerWrap}>
        <Text style={styles.title}>记忆快查</Text>
        <Text style={styles.subtitle}>{countLabel}</Text>
        <View style={styles.searchRow}>
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void search()}
            placeholder="搜索记忆内容 / 摘要…"
            placeholderTextColor={theme.colors.textFaint}
            returnKeyType="search"
            autoCapitalize="none"
          />
          <PressableScale style={styles.searchBtn} onPress={() => void search()} scaleTo={0.92}>
            {busy ? (
              <ActivityIndicator size="small" color={theme.colors.accent} />
            ) : (
              <Text style={styles.searchBtnText}>搜索</Text>
            )}
          </PressableScale>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterRow}>
          {TYPE_FILTERS.map((f) => (
            <PressableScale
              key={f.key}
              style={[styles.filterChip, typeFilter === f.key && styles.filterChipActive]}
              onPress={() => setTypeFilter(f.key)}
              scaleTo={0.93}
            >
              <Text style={[styles.filterText, typeFilter === f.key && styles.filterTextActive]}>
                {f.label}
              </Text>
            </PressableScale>
          ))}
        </ScrollView>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {error ? (
          <Animated.View entering={FadeInDown.duration(200)} style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </Animated.View>
        ) : null}

        {items.map((item) => (
          <Animated.View
            key={item.id}
            entering={FadeInDown.duration(220)}
            layout={LinearTransition.springify().damping(18)}
          >
            <PressableScale style={styles.card} onPress={() => openDetail(item)} scaleTo={0.985}>
              <View style={styles.cardHeader}>
                <Text style={styles.cardId}>#{item.id}</Text>
                <View style={styles.typeChip}>
                  <Text style={styles.typeChipText}>{item.type}</Text>
                </View>
                {item.confidence != null ? (
                  <Text style={styles.confidence}>置信 {item.confidence.toFixed(2)}</Text>
                ) : null}
              </View>
              <Text style={styles.cardContent} numberOfLines={3}>
                {item.summary || item.content}
              </Text>
            </PressableScale>
          </Animated.View>
        ))}

        {!busy && items.length === 0 && !error ? (
          <Animated.View entering={FadeIn.duration(280)} style={styles.empty}>
            <Text style={styles.emptyText}>没有匹配的记忆</Text>
          </Animated.View>
        ) : null}
      </ScrollView>

      <Modal visible={selected !== null} transparent animationType="fade" onRequestClose={() => setSelected(null)}>
        <View style={styles.modalRoot}>
          <Animated.View entering={FadeInDown.duration(240)} style={styles.modalCard}>
            {selected ? (
              <ScrollView keyboardShouldPersistTaps="handled">
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>记忆 #{selected.id}</Text>
                  <PressableScale onPress={() => setSelected(null)} scaleTo={0.9}>
                    <Text style={styles.closeText}>✕</Text>
                  </PressableScale>
                </View>
                <View style={styles.typeChip}>
                  <Text style={styles.typeChipText}>{selected.type}</Text>
                </View>

                {editMode ? (
                  <Animated.View entering={FadeIn.duration(200)}>
                    <Text style={styles.sectionLabel}>内容</Text>
                    <TextInput
                      style={styles.editInput}
                      value={draftContent}
                      onChangeText={setDraftContent}
                      multiline
                      maxLength={2000}
                    />
                    <Text style={styles.sectionLabel}>置信度（0-1）</Text>
                    <View style={styles.confRow}>
                      <TextInput
                        style={styles.confInput}
                        value={draftConfidence}
                        onChangeText={setDraftConfidence}
                        keyboardType="decimal-pad"
                        maxLength={4}
                      />
                      {[0.5, 0.8, 1.0].map((v) => (
                        <PressableScale
                          key={v}
                          style={styles.confQuick}
                          onPress={() => setDraftConfidence(String(v))}
                          scaleTo={0.92}
                        >
                          <Text style={styles.confQuickText}>{v.toFixed(1)}</Text>
                        </PressableScale>
                      ))}
                    </View>
                    <View style={styles.modalActions}>
                      <PressableScale
                        style={[styles.modalBtn, styles.saveBtn, saving && styles.btnBusy]}
                        onPress={() => void saveCorrection()}
                        disabled={saving}
                        scaleTo={0.94}
                      >
                        <Text style={styles.saveText}>{saving ? '保存中…' : '保存纠错'}</Text>
                      </PressableScale>
                      <PressableScale
                        style={[styles.modalBtn, styles.cancelBtn]}
                        onPress={() => setEditMode(false)}
                        scaleTo={0.94}
                      >
                        <Text style={styles.cancelText}>取消</Text>
                      </PressableScale>
                    </View>
                  </Animated.View>
                ) : (
                  <Animated.View entering={FadeIn.duration(200)}>
                    <Text style={styles.sectionLabel}>内容</Text>
                    <Text style={styles.detailText}>{selected.content}</Text>
                    {selected.summary ? (
                      <>
                        <Text style={styles.sectionLabel}>摘要</Text>
                        <Text style={styles.detailText}>{selected.summary}</Text>
                      </>
                    ) : null}
                    <Text style={styles.sectionLabel}>来源 / 时间</Text>
                    <Text style={styles.detailMeta}>
                      {selected.source || '（无来源）'}
                      {selected.created_at ? ` · ${selected.created_at}` : ''}
                      {selected.confidence != null ? ` · 置信 ${selected.confidence.toFixed(2)}` : ''}
                    </Text>
                    <View style={styles.modalActions}>
                      <PressableScale
                        style={[styles.modalBtn, styles.editBtn]}
                        onPress={() => setEditMode(true)}
                        scaleTo={0.94}
                      >
                        <Text style={styles.editText}>纠错</Text>
                      </PressableScale>
                      <PressableScale
                        style={[styles.modalBtn, styles.deleteBtn, saving && styles.btnBusy]}
                        onPress={() => void forget()}
                        disabled={saving}
                        scaleTo={0.94}
                      >
                        <Text style={styles.deleteText}>删除</Text>
                      </PressableScale>
                    </View>
                  </Animated.View>
                )}
              </ScrollView>
            ) : null}
          </Animated.View>
          <PressableScale style={styles.modalBackdrop} onPress={() => setSelected(null)} scaleTo={1}>
            <View />
          </PressableScale>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  headerWrap: { paddingHorizontal: 16, paddingTop: 12 },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: '800' },
  subtitle: { color: theme.colors.textDim, fontSize: 12, marginTop: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  searchInput: {
    flex: 1,
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: theme.colors.text,
    fontSize: 14,
  },
  searchBtn: {
    backgroundColor: theme.colors.accentSoft,
    borderRadius: theme.radius.lg,
    paddingHorizontal: 16,
    paddingVertical: 11,
    marginLeft: 8,
    minWidth: 62,
    alignItems: 'center',
  },
  searchBtnText: { color: theme.colors.accent, fontSize: 13, fontWeight: '700' },
  filterRow: { marginTop: 10, maxHeight: 44 },
  filterChip: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginRight: 8,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
  },
  filterChipActive: { backgroundColor: theme.colors.accentSoft, borderColor: theme.colors.accent },
  filterText: { color: theme.colors.textDim, fontSize: 12, fontWeight: '600' },
  filterTextActive: { color: theme.colors.accent },
  scroll: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 24 },
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    padding: 14,
    marginBottom: 10,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center' },
  cardId: { color: theme.colors.textFaint, fontSize: 11.5, fontVariant: ['tabular-nums'] },
  typeChip: {
    backgroundColor: theme.colors.accentSoft,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginLeft: 8,
  },
  typeChipText: { color: theme.colors.accent, fontSize: 10.5, fontWeight: '700' },
  confidence: { color: theme.colors.textFaint, fontSize: 11, marginLeft: 'auto' },
  cardContent: { color: theme.colors.textDim, fontSize: 13, lineHeight: 20, marginTop: 8 },
  empty: { alignItems: 'center', paddingTop: 60 },
  emptyText: { color: theme.colors.textFaint, fontSize: 13 },
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderRadius: theme.radius.md,
    padding: 12,
    marginBottom: 12,
  },
  errorText: { color: theme.colors.danger, fontSize: 12.5, lineHeight: 19 },
  modalRoot: { flex: 1, backgroundColor: theme.colors.overlay, justifyContent: 'flex-end' },
  modalBackdrop: { ...StyleSheet.absoluteFill },
  modalCard: {
    backgroundColor: theme.colors.bgElevated,
    borderTopLeftRadius: theme.radius.xl,
    borderTopRightRadius: theme.radius.xl,
    padding: 20,
    maxHeight: '82%',
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  modalTitle: { color: theme.colors.text, fontSize: 17, fontWeight: '800', flex: 1 },
  closeText: { color: theme.colors.textDim, fontSize: 18, padding: 4 },
  sectionLabel: { color: theme.colors.textFaint, fontSize: 11, marginTop: 14, marginBottom: 5 },
  detailText: { color: theme.colors.text, fontSize: 14, lineHeight: 21 },
  detailMeta: { color: theme.colors.textDim, fontSize: 12, lineHeight: 18 },
  editInput: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    padding: 12,
    color: theme.colors.text,
    fontSize: 13.5,
    lineHeight: 20,
    minHeight: 110,
    textAlignVertical: 'top',
  },
  confRow: { flexDirection: 'row', alignItems: 'center' },
  confInput: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: theme.colors.text,
    fontSize: 14,
    width: 76,
    fontVariant: ['tabular-nums'],
  },
  confQuick: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginLeft: 8,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
  },
  confQuickText: { color: theme.colors.textDim, fontSize: 12 },
  modalActions: { flexDirection: 'row', marginTop: 18, marginBottom: 8 },
  modalBtn: {
    flex: 1,
    borderRadius: theme.radius.md,
    paddingVertical: 12,
    alignItems: 'center',
    marginLeft: 8,
  },
  btnBusy: { opacity: 0.6 },
  saveBtn: { backgroundColor: theme.colors.accent, marginLeft: 0 },
  saveText: { color: '#0A0D13', fontSize: 13.5, fontWeight: '700' },
  cancelBtn: { backgroundColor: theme.colors.cardActive },
  cancelText: { color: theme.colors.textDim, fontSize: 13.5, fontWeight: '600' },
  editBtn: { backgroundColor: theme.colors.accentSoft, marginLeft: 0 },
  editText: { color: theme.colors.accent, fontSize: 13.5, fontWeight: '700' },
  deleteBtn: { backgroundColor: theme.colors.dangerSoft },
  deleteText: { color: theme.colors.danger, fontSize: 13.5, fontWeight: '700' },
});
