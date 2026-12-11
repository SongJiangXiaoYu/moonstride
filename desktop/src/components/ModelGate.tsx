/**
 * 模型真实性提示（A 本轮改为「不占版面」方案）：
 * - 门禁状态 useModelGate：活动模型为内置 mock 且未显式选演示模式 → 发送拦截
 * - 提示只走三处：模型选择器 tooltip/微标 + 状态栏文字 + 点发送时的 toast
 *   （首页/任务页不再出现「尚未配置模型」卡片）
 * - 演示模型运行时常驻「演示模型」徽标，不许冒充真模型
 * - MicButton：语音听写按钮（Web Speech API，不支持时如实标注）
 */
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../state/store';
import { DEMO_MODEL, isDemoModel } from '../lib/cockpit';
import { speechRecognitionSupported, startDictation, type VoicePrefs, DEFAULT_VOICE } from '../lib/voice';

export function useModelGate() {
  const { config, saveConfig, setView, setSettingsJump } = useApp();
  const demoChosen = config?.demo_mode === true;
  const activeModel = config?.model ?? null;
  const demoActive = isDemoModel(activeModel);
  /** 门禁：活动模型是演示 mock 且未显式选过演示模式 → 拦截发送 */
  const gateActive = demoActive && !demoChosen;

  const goConfig = () => {
    setSettingsJump('usage');
    setView('settings');
  };
  const enableDemo = () => {
    void saveConfig({ demo_mode: true, model: DEMO_MODEL } as Record<string, unknown>);
  };

  return { gateActive, demoActive, demoChosen, activeModel, goConfig, enableDemo };
}

/** 「演示模型」常驻徽标（演示模型运行时，不许冒充真模型）。 */
export function DemoBadge({ className }: { className?: string }) {
  const { demoActive, demoChosen } = useModelGate();
  if (!demoActive && !demoChosen) return null;
  return <span className={`demo-badge mono ${className ?? ''}`}>演示模型</span>;
}

/** 轻量 toast（发送被拦截等提示；固定底部，不占版面）。 */
export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, 3200);
    return () => clearTimeout(t);
  }, [message, onClose]);
  return (
    <div className="toast" role="status">
      {message}
    </div>
  );
}

/** 语音听写按钮（真实 webkitSpeechRecognition；不支持时禁用并如实标注）。 */
export function MicButton({ onTranscript }: { onTranscript: (text: string) => void }) {
  const { config } = useApp();
  const voice = ((config as Record<string, unknown> | undefined)?.voice as Partial<VoicePrefs> | undefined) ?? DEFAULT_VOICE;
  const supported = speechRecognitionSupported();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const stopRef = useRef<() => void>(() => undefined);

  useEffect(() => () => stopRef.current(), []);

  if (!voice.input_enabled) return null;

  const toggle = () => {
    if (!supported) return;
    if (listening) {
      stopRef.current();
      setListening(false);
      return;
    }
    setError('');
    stopRef.current = startDictation({
      onResult: (text) => onTranscript(text),
      onEnd: () => setListening(false),
      onError: (msg) => {
        setError(msg);
        setListening(false);
      },
    });
    setListening(true);
  };

  return (
    <button
      type="button"
      className={`mic-btn lift ${listening ? 'listening' : ''}`}
      disabled={!supported}
      title={supported ? (listening ? '停止听写' : '语音听写（中文）') : '当前环境不支持语音输入'}
      aria-label="语音听写"
      onClick={toggle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth={1.5} />
        <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
      </svg>
      {error ? <span className="mic-error">{error}</span> : null}
    </button>
  );
}
