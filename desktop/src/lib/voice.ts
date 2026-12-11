/**
 * 语音（真实接线 Web Speech API）：
 * - 听写：webkitSpeechRecognition / SpeechRecognition，lang=zh-CN，实时回填输入框
 * - 朗读：speechSynthesis（voice.rate 生效）
 * 浏览器不支持时如实标注「当前环境不支持」，不伪装。
 */

export interface VoicePrefs {
  input_enabled: boolean;
  tts_enabled: boolean;
  rate: number;
}

export const DEFAULT_VOICE: VoicePrefs = { input_enabled: false, tts_enabled: false, rate: 1.0 };

type SR = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getRecognitionCtor(): (new () => SR) | null {
  const w = window as unknown as Record<string, unknown>;
  const ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as (new () => SR) | undefined;
  return typeof ctor === 'function' ? ctor : null;
}

export function speechRecognitionSupported(): boolean {
  return getRecognitionCtor() !== null;
}

export function speechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { speechSynthesis?: unknown }).speechSynthesis !== 'undefined';
}

/**
 * 开始听写（中文）。onResult 回传累计文本；返回 stop()。
 * 不支持 / 权限拒绝时 onError 回传可展示的原因。
 */
export function startDictation(handlers: {
  onResult: (text: string, isFinal: boolean) => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}): () => void {
  const Ctor = getRecognitionCtor();
  if (!Ctor) {
    handlers.onError?.('当前环境不支持语音输入');
    return () => undefined;
  }
  const rec = new Ctor();
  rec.lang = 'zh-CN';
  rec.interimResults = true;
  rec.continuous = true;
  let finalText = '';
  rec.onresult = (e: unknown) => {
    const ev = e as { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> };
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    handlers.onResult(finalText + interim, interim === '');
  };
  rec.onerror = (e: unknown) => {
    const err = e as { error?: string };
    const msg =
      err.error === 'not-allowed'
        ? '麦克风权限被拒绝'
        : err.error === 'no-speech'
          ? '没有听到语音'
          : `语音识别错误：${err.error ?? '未知'}`;
    handlers.onError?.(msg);
  };
  rec.onend = () => handlers.onEnd?.();
  try {
    rec.start();
  } catch {
    handlers.onError?.('语音识别启动失败');
  }
  return () => {
    try {
      rec.stop();
    } catch {
      /* already stopped */
    }
  };
}

/** 朗读助手回复（rate 生效）。 */
export function speak(text: string, rate: number): void {
  if (!speechSynthesisSupported()) return;
  const synth = (window as unknown as { speechSynthesis: SpeechSynthesis }).speechSynthesis;
  const clean = text.replace(/[`*_#>|-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!clean) return;
  try {
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'zh-CN';
    utter.rate = Math.min(2, Math.max(0.5, rate || 1));
    synth.speak(utter);
  } catch {
    /* 环境异常：静默降级 */
  }
}
