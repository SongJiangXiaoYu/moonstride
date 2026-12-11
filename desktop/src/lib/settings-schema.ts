/**
 * 设置 schema（字段名与内核同事定死；config/set 浅合并写入，mock/旧内核不识别时
 * 控件照常持久化并优雅降级）。此处集中默认值与工具/权限矩阵定义。
 */

export interface SettingsSlices {
  general: { tray: boolean; autostart: boolean; keep_awake: boolean; early_access: boolean };
  voice: { input_enabled: boolean; tts_enabled: boolean; rate: number };
  notifications: { desktop: boolean; background_progress: boolean };
  ptc: boolean;
  indexing: boolean;
  followup_mode: 'queue' | 'steerable';
  memory_model: string;
  ask_user_policy: 'block' | 'skip' | 'auto';
  agents: { roundtable_max: number; share_memory: boolean; coordinator: boolean };
  shell: 'cmd' | 'powershell' | 'git-bash';
  ssh_hosts: Array<{ id: string; name: string; host: string; user: string; port: number; key_path: string }>;
  webhook_url: string;
  auto_cleanup: { backup_days: number; cache_days: number; screenshot_cache_mb: number };
  appearance_extra: {
    mode: 'light' | 'dark' | 'system';
    accent: string;
    bg: string;
    fg: string;
    auto_wallpaper: boolean;
    contrast: 'soft' | 'normal' | 'strong';
    code_font: string;
    code_size: number;
    chat_width: 'compact' | 'cozy' | 'wide';
  };
  shortcuts: { quick_window: string; dictation: string; ptt: string; send: 'enter' | 'ctrl-enter'; disabled: boolean };
  advisor: { enabled: boolean; model: string; interval: number };
  failover: { enabled: boolean; provider: string; model: string };
  memory_prefs: { collect: boolean; retain: boolean; consolidate: boolean };
  personalize: { custom_instructions: string; about_you: string };
  code_review: { mode: 'fast' | 'standard' | 'strict'; interval: number; checklist: string };
  worktree: { base_dir: string };
  browser: { tool_enabled: boolean; timeout_s: number; user_agent: string };
  tools: Record<string, boolean>;
  tools_permissions: Record<string, 'allow' | 'ask' | 'deny'>;
  mcp: { servers: Array<{ id: string; name: string; command: string; args: string[]; env: Array<{ key: string; value: string }>; enabled: boolean }> };
  hooks: Array<{ id: string; name: string; events: string[]; command: string; timeout_s: number; failure: 'ignore' | 'notify' | 'abort'; enabled: boolean }>;
}

export const DEFAULTS: SettingsSlices = {
  general: { tray: false, autostart: false, keep_awake: false, early_access: false },
  voice: { input_enabled: false, tts_enabled: false, rate: 1.0 },
  notifications: { desktop: true, background_progress: true },
  ptc: false,
  indexing: true,
  followup_mode: 'queue',
  memory_model: '',
  ask_user_policy: 'block',
  agents: { roundtable_max: 4, share_memory: true, coordinator: false },
  shell: 'powershell',
  ssh_hosts: [],
  webhook_url: '',
  auto_cleanup: { backup_days: 30, cache_days: 7, screenshot_cache_mb: 200 },
  appearance_extra: {
    mode: 'light',
    accent: '#4f7a66',
    bg: '#eef1ee',
    fg: '#14181a',
    auto_wallpaper: false,
    contrast: 'normal',
    code_font: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
    code_size: 13,
    chat_width: 'cozy',
  },
  shortcuts: { quick_window: 'Ctrl+Shift+K', dictation: 'Ctrl+Shift+D', ptt: 'Ctrl+Shift+Space', send: 'enter', disabled: false },
  advisor: { enabled: false, model: '', interval: 5 },
  failover: { enabled: false, provider: '', model: '' },
  memory_prefs: { collect: true, retain: true, consolidate: true },
  personalize: { custom_instructions: '', about_you: '' },
  code_review: { mode: 'standard', interval: 5, checklist: '' },
  worktree: { base_dir: '' },
  browser: { tool_enabled: true, timeout_s: 20, user_agent: 'MoonstrideBot/0.1' },
  tools: {},
  tools_permissions: {},
  mcp: { servers: [] },
  hooks: [],
};

/** 从 config 读切片（缺省补齐），config 为 store 的 KernelConfig（Extensible）。 */
export function slice<K extends keyof SettingsSlices>(config: unknown, key: K): SettingsSlices[K] {
  const cfg = (config ?? {}) as Record<string, unknown>;
  const val = cfg[key as string];
  const def = DEFAULTS[key];
  if (def === undefined) return val as SettingsSlices[K];
  if (Array.isArray(def)) return (Array.isArray(val) ? val : def) as SettingsSlices[K];
  if (typeof def === 'object' && def !== null) {
    return { ...(def as object), ...(typeof val === 'object' && val !== null ? (val as object) : {}) } as SettingsSlices[K];
  }
  return (val ?? def) as SettingsSlices[K];
}

/** 工具清单（与内核 tools/registry 对齐） */
export const TOOL_IDS = [
  'run_command',
  'read_file',
  'write_file',
  'patch',
  'list_dir',
  'web_fetch',
  'worktree_list',
  'worktree_create',
  'worktree_remove',
  'code_review',
];

export const TOOL_LABELS: Record<string, string> = {
  run_command: '执行命令',
  read_file: '读取文件',
  write_file: '写入文件',
  patch: '精确修改',
  list_dir: '列出目录',
  web_fetch: '网页抓取',
  worktree_list: '工作树列表',
  worktree_create: '创建工作树',
  worktree_remove: '移除工作树',
  code_review: '代码审查',
};

/** 权限档位（Agent 控制权限与按工具矩阵共用语义） */
export const PERM_LEVELS = [
  { value: 'allow', label: '允许' },
  { value: 'ask', label: '需确认' },
  { value: 'deny', label: '禁止' },
] as const;

export type PermLevel = (typeof PERM_LEVELS)[number]['value'];

/** 快捷键默认值（可改键/清除/恢复默认） */
export const SHORTCUT_DEFAULTS = {
  quick_window: 'Ctrl+Shift+K',
  dictation: 'Ctrl+Shift+D',
  ptt: 'Ctrl+Shift+Space',
} as const;

/** 从键盘事件生成 combo 文本 */
export function comboFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (!['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) parts.push(key);
  return parts.join('+');
}
