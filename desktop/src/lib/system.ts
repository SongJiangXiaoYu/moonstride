/**
 * 系统级集成（全部真实接线，环境不支持时如实降级，不伪装）：
 * - 通知：Web Notification API（WebView2/浏览器真实）→ Tauri notification 插件兜底
 * - 开机自启动 / 托盘：Tauri 插件存在时真实调用，否则如实标注「当前环境不支持」
 * - 保持唤醒：Wake Lock API（真实）
 * - 打开系统通知设置：Tauri opener / shell 打开 ms-settings:notifications
 * - 全局热键：Tauri global-shortcut 插件存在时真注册；否则应用内 keydown 兜底并如实标注
 */

function isTauri(): boolean {
  return Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

async function tauriImport<T>(name: string): Promise<T | null> {
  if (!isTauri()) return null;
  try {
    return (await import(/* @vite-ignore */ name)) as T;
  } catch {
    return null;
  }
}

/* ---------------- 通知 ---------------- */

export function notificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (!notificationSupported()) return false;
  try {
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    const res = await Notification.requestPermission();
    return res === 'granted';
  } catch {
    return false;
  }
}

export async function sendNotification(title: string, body: string): Promise<boolean> {
  if (notificationSupported() && Notification.permission === 'granted') {
    try {
      new Notification(title, { body });
      return true;
    } catch {
      /* fall through */
    }
  }
  const plugin = await tauriImport<{ sendNotification: (o: { title: string; body: string }) => void }>(
    '@tauri-apps/plugin-notification',
  );
  if (plugin?.sendNotification) {
    try {
      plugin.sendNotification({ title, body });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** 打开系统通知设置（Windows ms-settings:notifications） */
export async function openNotificationSettings(): Promise<'opened' | 'copied' | 'unsupported'> {
  const shell = await tauriImport<{ open: (p: string) => Promise<void> }>('@tauri-apps/plugin-opener');
  if (shell?.open) {
    try {
      await shell.open('ms-settings:notifications');
      return 'opened';
    } catch {
      /* fall through */
    }
  }
  try {
    await navigator.clipboard.writeText('ms-settings:notifications');
    return 'copied';
  } catch {
    return 'unsupported';
  }
}

/* ---------------- 开机自启动 / 托盘 ---------------- */

export function autostartSupported(): boolean {
  return isTauri();
}

export async function setAutostart(enable: boolean): Promise<boolean> {
  const plugin = await tauriImport<{ enable: () => Promise<void>; disable: () => Promise<void>; isEnabled: () => Promise<boolean> }>(
    '@tauri-apps/plugin-autostart',
  );
  if (!plugin) return false;
  try {
    if (enable) await plugin.enable();
    else await plugin.disable();
    return true;
  } catch {
    return false;
  }
}

export function traySupported(): boolean {
  // 托盘需 Tauri tray 能力；本地 WebView 无托盘
  return isTauri();
}

/* ---------------- 保持唤醒（Wake Lock，真实） ---------------- */

export function wakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

let wakeSentinel: { release: () => Promise<void> } | null = null;

export async function setKeepAwake(on: boolean): Promise<boolean> {
  if (!wakeLockSupported()) return false;
  try {
    if (on) {
      if (wakeSentinel) return true;
      wakeSentinel = await (navigator as unknown as { wakeLock: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock.request('screen');
      return true;
    }
    if (wakeSentinel) {
      await wakeSentinel.release();
      wakeSentinel = null;
    }
    return true;
  } catch {
    return false;
  }
}

/* ---------------- 全局热键 ---------------- */

export interface HotkeyHandle {
  unregister: () => void;
  /** false = 全局注册不可用，已用应用内 keydown 兜底 */
  global: boolean;
}

type ShortcutPlugin = {
  register: (combo: string, cb: () => void) => Promise<void>;
  unregister: (combo: string) => Promise<void>;
};

export async function registerHotkey(combo: string, cb: () => void): Promise<HotkeyHandle | null> {
  if (!combo.trim()) return null;
  const plugin = await tauriImport<ShortcutPlugin>('@tauri-apps/plugin-global-shortcut');
  if (plugin?.register) {
    try {
      await plugin.register(combo, cb);
      return {
        global: true,
        unregister: () => {
          void plugin.unregister(combo).catch(() => undefined);
        },
      };
    } catch {
      /* fall through to in-app */
    }
  }
  // 应用内兜底（如实标注：仅应用内生效）
  const normalize = (e: KeyboardEvent) => {
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.altKey) parts.push('alt');
    if (e.shiftKey) parts.push('shift');
    parts.push(e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase());
    return parts.join('+');
  };
  const handler = (e: KeyboardEvent) => {
    if (normalize(e) === combo.toLowerCase().replace(/\s+/g, '')) {
      e.preventDefault();
      cb();
    }
  };
  window.addEventListener('keydown', handler);
  return {
    global: false,
    unregister: () => window.removeEventListener('keydown', handler),
  };
}

export function shortcutSupported(): { global: boolean } {
  return { global: isTauri() };
}

/* ---------------- 杂项 ---------------- */

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 下载 JSON/CSV（真实下载，浏览器与 WebView2 均可用） */
export function downloadText(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** 选择本地文件（.md/.json 导入），读回文本 */
export function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name, text: String(reader.result ?? '') });
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    };
    // 用户取消时不触发 change；用窗口焦点兜底会误判，保持 null 超时
    input.click();
  });
}

/** 选择目录（showDirectoryPicker 可用时真实，否则 null） */
export async function pickDirectory(): Promise<string | null> {
  const w = window as unknown as { showDirectoryPicker?: () => Promise<{ name: string }> };
  if (typeof w.showDirectoryPicker === 'function') {
    try {
      const dir = await w.showDirectoryPicker();
      return dir.name;
    } catch {
      return null;
    }
  }
  return null;
}
