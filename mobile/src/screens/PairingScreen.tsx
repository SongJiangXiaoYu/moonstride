// 配对页：扫码（moonstride:// 二维码）+ 手动输入（host/port/配对码）
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,, Image } from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  Easing,
} from 'react-native-reanimated';

import { PressableScale } from '../components/PressableScale';
import {
  pairWithCode,
  parseMoonstrideUri,
  rpcCall,
  type ConnectionInfo,
} from '../transport/client';
import { theme } from '../theme';

interface Props {
  onPaired: (conn: ConnectionInfo) => Promise<void> | void;
}

export function PairingScreen({ onPaired }: Props): React.ReactElement {
  const [permission, requestPermission] = useCameraPermissions();
  const [mode, setMode] = useState<'qr' | 'manual'>('qr');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const lastScanAt = useRef(0);

  // 手动表单
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [code, setCode] = useState('');

  // 扫码框内扫描线
  const scanY = useSharedValue(0);
  useEffect(() => {
    scanY.value = withRepeat(
      withTiming(1, { duration: 2200, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
  }, [scanY]);
  const scanLineStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: scanY.value * 160 }],
    opacity: 0.55 + scanY.value * 0.45,
  }));

  const finish = useCallback(
    async (conn: ConnectionInfo) => {
      try {
        await rpcCall(conn, 'app/health');
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setBusy(false);
        return;
      }
      setError(null);
      setSuccess(true);
      setTimeout(() => {
        void onPaired(conn);
      }, 850);
    },
    [onPaired],
  );

  const handleScan = useCallback(
    (result: BarcodeScanningResult) => {
      if (busy || success) return;
      const now = Date.now();
      if (now - lastScanAt.current < 1500) return;
      lastScanAt.current = now;
      const conn = parseMoonstrideUri(result.data);
      if (!conn) {
        setError('这不是 Moonstride 配对二维码（moonstride://…）');
        return;
      }
      setBusy(true);
      setError(null);
      void finish(conn);
    },
    [busy, success, finish],
  );

  const handleManual = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const portNum = Number(port.trim());
      if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
        throw new Error('端口需为 1-65535 的整数');
      }
      const conn = await pairWithCode(host, portNum, code);
      await finish(conn);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }, [busy, host, port, code, finish]);

  return (
    <View style={styles.root}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          <Animated.View entering={FadeInDown.duration(360)} style={styles.hero}>
            <View style={styles.logoMark}>
              <Image source={require('../../assets/logo-mark.png')} style={styles.logoImg} resizeMode="contain" />
            </View>
            <Text style={styles.title}>Moonstride</Text>
            <Text style={styles.subtitle}>本地优先 AI Harness · 移动驾驶舱</Text>
          </Animated.View>

          <Animated.View entering={FadeInDown.delay(80).duration(360)} style={styles.segment}>
            {(['qr', 'manual'] as const).map((m) => (
              <PressableScale
                key={m}
                style={[styles.segmentBtn, mode === m && styles.segmentBtnActive]}
                onPress={() => {
                  setMode(m);
                  setError(null);
                }}
                scaleTo={0.95}
              >
                <Text style={[styles.segmentText, mode === m && styles.segmentTextActive]}>
                  {m === 'qr' ? '扫码配对' : '手动输入'}
                </Text>
              </PressableScale>
            ))}
          </Animated.View>

          {mode === 'qr' ? (
            <Animated.View entering={FadeIn.duration(280)} style={styles.card}>
              {permission?.granted ? (
                <View style={styles.cameraWrap}>
                  <CameraView
                    style={styles.camera}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={busy || success ? undefined : handleScan}
                  />
                  <View style={styles.scanOverlay} pointerEvents="none">
                    <View style={styles.scanFrame}>
                      <Animated.View style={[styles.scanLine, scanLineStyle]} />
                    </View>
                  </View>
                </View>
              ) : (
                <View style={styles.permBox}>
                  <Text style={styles.permText}>
                    需要相机权限以扫描桌面端显示的配对二维码
                  </Text>
                  <PressableScale
                    style={styles.primaryBtn}
                    onPress={() => void requestPermission()}
                    scaleTo={0.95}
                  >
                    <Text style={styles.primaryBtnText}>授权相机</Text>
                  </PressableScale>
                </View>
              )}
              <Text style={styles.hint}>
                对准桌面端的 moonstride:// 二维码即可自动配对
              </Text>
            </Animated.View>
          ) : (
            <Animated.View entering={FadeIn.duration(280)} style={styles.card}>
              <Text style={styles.label}>PC 地址（同一 WiFi 的局域网 IP）</Text>
              <TextInput
                style={styles.input}
                value={host}
                onChangeText={setHost}
                placeholder="例如 192.168.1.24"
                placeholderTextColor={theme.colors.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
              <Text style={styles.label}>端口</Text>
              <TextInput
                style={styles.input}
                value={port}
                onChangeText={setPort}
                placeholder="见桌面端显示的端口号"
                placeholderTextColor={theme.colors.textFaint}
                keyboardType="number-pad"
                maxLength={5}
              />
              <Text style={styles.label}>6 位配对码</Text>
              <TextInput
                style={[styles.input, styles.codeInput]}
                value={code}
                onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                placeholderTextColor={theme.colors.textFaint}
                keyboardType="number-pad"
                maxLength={6}
              />
              <PressableScale
                style={[styles.primaryBtn, busy && styles.primaryBtnBusy]}
                onPress={() => void handleManual()}
                disabled={busy}
                scaleTo={0.95}
              >
                <Text style={styles.primaryBtnText}>{busy ? '配对中…' : '配对'}</Text>
              </PressableScale>
              <Text style={styles.hint}>配对码 10 分钟内一次性有效，由桌面端生成</Text>
            </Animated.View>
          )}

          {error ? (
            <Animated.View entering={FadeInDown.duration(220)} style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </Animated.View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      {success ? (
        <Animated.View
          entering={FadeIn.duration(220)}
          exiting={FadeOut.duration(240)}
          style={styles.successOverlay}
        >
          <Animated.View entering={FadeInDown.duration(300)} style={styles.successCircle}>
            <Text style={styles.successCheck}>✓</Text>
          </Animated.View>
          <Animated.Text entering={FadeInDown.delay(120).duration(280)} style={styles.successText}>
            配对成功，进入驾驶舱
          </Animated.Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.bg },
  flex: { flex: 1 },
  scroll: { paddingHorizontal: 20, paddingTop: 72, paddingBottom: 48 },
  hero: { alignItems: 'center', marginBottom: 28 },
  logoMark: {
    width: 62,
    height: 62,
    borderRadius: 20,
    backgroundColor: theme.colors.accentSoft,
    borderWidth: 1,
    borderColor: theme.colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  logoText: { color: theme.colors.accent, fontSize: 28, fontWeight: '800' },
  title: { color: theme.colors.text, fontSize: 27, fontWeight: '800', letterSpacing: 0.6 },
  subtitle: { color: theme.colors.textDim, fontSize: 13, marginTop: 6 },
  segment: {
    flexDirection: 'row',
    backgroundColor: theme.colors.bgElevated,
    borderRadius: theme.radius.pill,
    padding: 4,
    marginBottom: 16,
  },
  segmentBtn: {
    flex: 1,
    borderRadius: theme.radius.pill,
    paddingVertical: 10,
    alignItems: 'center',
  },
  segmentBtnActive: { backgroundColor: theme.colors.accentSoft },
  segmentText: { color: theme.colors.textDim, fontSize: 13.5, fontWeight: '600' },
  segmentTextActive: { color: theme.colors.accent },
  card: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.xl,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    padding: 18,
  },
  cameraWrap: {
    height: 260,
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  camera: { flex: 1 },
  scanOverlay: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  scanFrame: {
    width: 190,
    height: 190,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: theme.colors.accent,
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  scanLine: {
    height: 2,
    marginHorizontal: 10,
    backgroundColor: theme.colors.accent,
    borderRadius: 1,
    marginTop: 14,
  },
  permBox: { alignItems: 'center', paddingVertical: 26 },
  permText: {
    color: theme.colors.textDim,
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
    paddingHorizontal: 10,
  },
  hint: {
    color: theme.colors.textFaint,
    fontSize: 11.5,
    marginTop: 12,
    textAlign: 'center',
  },
  label: { color: theme.colors.textDim, fontSize: 12, marginBottom: 6, marginTop: 10 },
  input: {
    backgroundColor: theme.colors.bgElevated,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.borderSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: theme.colors.text,
    fontSize: 15,
  },
  codeInput: {
    fontSize: 22,
    letterSpacing: 8,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  primaryBtn: {
    backgroundColor: theme.colors.accent,
    borderRadius: theme.radius.lg,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 18,
  },
  primaryBtnBusy: { opacity: 0.6 },
  primaryBtnText: { color: '#0A0D13', fontSize: 15, fontWeight: '700' },
  errorBox: {
    backgroundColor: theme.colors.dangerSoft,
    borderRadius: theme.radius.md,
    padding: 12,
    marginTop: 16,
  },
  errorText: { color: theme.colors.danger, fontSize: 13, lineHeight: 19 },
  successOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: theme.colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successCircle: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: theme.colors.successSoft,
    borderWidth: 2,
    borderColor: theme.colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successCheck: { color: theme.colors.success, fontSize: 44, fontWeight: '800', marginTop: -4 },
  successText: { color: theme.colors.text, fontSize: 16, marginTop: 18, fontWeight: '600' },
});
