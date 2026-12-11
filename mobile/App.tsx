// Moonstride 移动驾驶舱 · 入口
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { MainTabs } from './src/MainTabs';
import { PairingScreen } from './src/screens/PairingScreen';
import { CockpitProvider, useCockpit } from './src/state/store';
import { theme } from './src/theme';

function Root(): React.ReactElement {
  const { state, connect } = useCockpit();
  const paired = state.conn !== null;

  return (
    <View style={styles.root}>
      {paired ? (
        <Animated.View key="main" entering={FadeIn.duration(360)} exiting={FadeOut.duration(200)} style={styles.flex}>
          <MainTabs />
        </Animated.View>
      ) : (
        <Animated.View key="pairing" entering={FadeIn.duration(360)} exiting={FadeOut.duration(200)} style={styles.flex}>
          <PairingScreen onPaired={(conn) => connect(conn)} />
        </Animated.View>
      )}
    </View>
  );
}

export default function App(): React.ReactElement {
  return (
    <SafeAreaProvider>
      <CockpitProvider>
        <StatusBar style="light" />
        <Root />
      </CockpitProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
});
