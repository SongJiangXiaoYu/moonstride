// 底部导航壳：驾驶舱 / 审批 / 记忆（保持挂载以保留各页状态）
import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApprovalsScreen } from './screens/ApprovalsScreen';
import { CockpitScreen } from './screens/CockpitScreen';
import { MemoryScreen } from './screens/MemoryScreen';
import { useCockpit } from './state/store';
import { theme } from './theme';

type TabKey = 'cockpit' | 'approvals' | 'memory';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'cockpit', label: '驾驶舱' },
  { key: 'approvals', label: '审批' },
  { key: 'memory', label: '记忆' },
];

function TabButton({
  label,
  active,
  badge,
  onPress,
}: {
  label: string;
  active: boolean;
  badge?: number;
  onPress: () => void;
}): React.ReactElement {
  const progress = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(active ? 1 : 0, { duration: 180 });
  }, [active, progress]);
  const pillStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.9 + progress.value * 0.1 }],
  }));

  return (
    <Pressable style={styles.tabBtn} onPress={onPress} hitSlop={6}>
      <Animated.View style={[styles.tabPill, pillStyle]} />
      <View style={styles.tabLabelRow}>
        <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
        {badge != null && badge > 0 ? (
          <Animated.View entering={FadeIn.duration(180)} style={styles.badge}>
            <Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text>
          </Animated.View>
        ) : null}
      </View>
    </Pressable>
  );
}

export function MainTabs(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const { state } = useCockpit();
  const [tab, setTab] = useState<TabKey>('cockpit');

  return (
    <Animated.View entering={FadeIn.duration(320)} style={styles.root}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.flex, { display: tab === 'cockpit' ? 'flex' : 'none' }]}>
          <CockpitScreen />
        </View>
        <View style={[styles.flex, { display: tab === 'approvals' ? 'flex' : 'none' }]}>
          <ApprovalsScreen />
        </View>
        <View style={[styles.flex, { display: tab === 'memory' ? 'flex' : 'none' }]}>
          <MemoryScreen />
        </View>
      </KeyboardAvoidingView>

      <View style={[styles.tabBar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {TABS.map((t) => (
          <TabButton
            key={t.key}
            label={t.label}
            active={tab === t.key}
            badge={t.key === 'approvals' ? state.approvals.length : undefined}
            onPress={() => setTab(t.key)}
          />
        ))}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.bgElevated,
    paddingTop: 8,
    paddingHorizontal: 10,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
  },
  tabPill: {
    ...StyleSheet.absoluteFill,
    marginHorizontal: 12,
    marginVertical: 2,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.accentSoft,
  },
  tabLabelRow: { flexDirection: 'row', alignItems: 'center' },
  tabText: { color: theme.colors.textDim, fontSize: 13, fontWeight: '600' },
  tabTextActive: { color: theme.colors.accent, fontWeight: '700' },
  badge: {
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radius.pill,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 5,
  },
  badgeText: { color: '#fff', fontSize: 10.5, fontWeight: '700' },
});
