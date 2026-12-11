/**
 * 驾驶舱纯函数工具（无 RPC、无 React）：显示编号、时间/费用格式化、
 * 工具行摘要、文件预览解析、控制台命令栏解析、会话状态判定。
 * 全部为展示层推导，不伪造数据：解析不出就返回空/降级文案。
 */
import type { ChatItem, ToolCardData } from '../state/store';

/* ---------------- 显示编号（#1042 式） ---------------- */

const numBySession = new Map<string, number>();
let nextNum = 1041;

/** 会话显示编号：同一会话稳定不变（内存内分配，按出现顺序）。 */
export function sessionNum(sessionId: string): number {
  let n = numBySession.get(sessionId);
  if (n === undefined) {
    n = nextNum++;
    numBySession.set(sessionId, n);
  }
  return n;
}

export function sessionLabel(sessionId: string): string {
  return `#${sessionNum(sessionId)}`;
}

/* ---------------- 格式化 ---------------- */

/** 01:38 / 12:04:33（mm:ss，超过 1h 显示 h:mm:ss） */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** ¥0.31 / ¥6.18（线框图文案口径；底层为契约 cost_usd 数值） */
export function fmtCost(usd: number): string {
  return `¥${usd.toFixed(2)}`;
}

/** 12.4k / 860 */
export function fmtTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 6s / 870ms */
export function fmtDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)}s`;
  return `${Math.round(ms)}ms`;
}

/** 17:20:11 */
export function fmtTimeOfDay(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 时态问候：早上好 / 下午好 / 晚上好 */
export function greeting(): string {
  const h = new Date().getHours();
  return h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
}

/* ---------------- 工具行摘要 ---------------- */

/** 从 args_preview（JSON 或自由文本）提取一个短参数摘要，如「扫描 %TEMP%」。 */
export function argSummary(argsPreview: string): string {
  try {
    const obj = JSON.parse(argsPreview) as Record<string, unknown>;
    const pick =
      obj.command ??
      obj.cmd ??
      obj.query ??
      obj.pattern ??
      obj.path ??
      obj.file ??
      obj.url ??
      obj.description ??
      obj.text;
    if (typeof pick === 'string' && pick.trim()) return pick.trim().replace(/\s+/g, ' ').slice(0, 40);
    // 退化：取第一个字符串值
    for (const v of Object.values(obj)) {
      if (typeof v === 'string' && v.trim()) return v.trim().replace(/\s+/g, ' ').slice(0, 40);
    }
    return '';
  } catch {
    return argsPreview.replace(/\s+/g, ' ').slice(0, 40);
  }
}

/** 结果摘要：优先提取「数量/大小」式短语（如 1,204 项 / 2.1 GB 清单），否则截断。 */
export function resultSummary(resultPreview: string): string {
  const line = resultPreview.split('\n').find((l) => l.trim()) ?? '';
  return line.replace(/\s+/g, ' ').trim().slice(0, 48);
}

/* ---------------- 文件写入预览（Write → mono 文件名 + 绿加号摘要行） ---------------- */

export interface FilePreview {
  filename: string;
  lines: string[];
}

const WRITE_TOOLS = ['write', 'write_file', 'create_file', 'edit', 'edit_file'];

export function filePreviewOf(card: ToolCardData): FilePreview | null {
  const isWrite = WRITE_TOOLS.some((t) => card.tool.toLowerCase().includes(t));
  if (!isWrite) return null;
  let filename = '';
  try {
    const obj = JSON.parse(card.args_preview) as Record<string, unknown>;
    const p = obj.path ?? obj.file ?? obj.filename ?? obj.target;
    if (typeof p === 'string') filename = p.split(/[\\/]/).pop() ?? p;
  } catch {
    const m = card.args_preview.match(/[\w./\\-]+\.[a-z]{1,6}/i);
    if (m) filename = m[0].split(/[\\/]/).pop() ?? m[0];
  }
  if (!filename) return null;
  const lines = card.result_preview
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 4);
  return { filename, lines };
}

/* ---------------- 计划进度（「第 x / N 步」） ---------------- */

export interface PlanProgress {
  done: number;
  total: number;
  /** 当前步骤文本（最后一条未完成），无计划时 null */
  current: string | null;
}

export function planProgressOf(items: ChatItem[]): PlanProgress | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'plan') {
      const steps = it.plan.steps;
      const done = steps.filter((s) => s.done).length;
      const current = steps.find((s) => !s.done)?.text ?? null;
      return { done, total: steps.length, current };
    }
  }
  return null;
}

/** 最近一个工具调用（控制台「当前工具」列）。 */
export function lastToolOf(items: ChatItem[]): ToolCardData | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'tool') return it.card;
  }
  return null;
}

/** 最近一条流式小字（队列区预览）。 */
export function lastTextOf(items: ChatItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'assistant' && it.text.trim()) return it.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (it.kind === 'user') return it.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (it.kind === 'status') return it.text.trim().slice(0, 60);
  }
  return '';
}

/* ---------------- 会话状态点 ---------------- */

export type SessionStatus = 'running' | 'approval' | 'done' | 'idle';

export function sessionStatus(opts: {
  sessionId: string;
  running: boolean;
  hasApproval: boolean;
  messageCount: number;
}): SessionStatus {
  if (opts.hasApproval) return 'approval';
  if (opts.running) return 'running';
  return opts.messageCount > 0 ? 'done' : 'idle';
}

export const STATUS_DOT_CLASS: Record<SessionStatus, string> = {
  running: 'dot-blue',
  approval: 'dot-orange',
  done: 'dot-gray',
  idle: 'dot-idle',
};

/* ---------------- 模型真实性门禁（A） ---------------- */

export interface ModelRefLite {
  provider?: string;
  id?: string;
}

/**
 * 内置演示（Mock Deterministic）模型判定：未配置模型或活动模型为内置 mock。
 * 内核注册表：('mock', 'mock-1', 'Mock Deterministic')。
 */
export function isDemoModel(model: ModelRefLite | null | undefined): boolean {
  if (!model || (!model.provider && !model.id)) return true;
  const p = (model.provider || '').toLowerCase();
  const id = (model.id || '').toLowerCase();
  return p === 'mock' || p === 'demo' || id.startsWith('mock');
}

/** 模型显示名：仅真正演示模型带「演示模式」标注。 */
export function modelLabelOf(label: string, model: Partial<ModelRefLite> | string | null | undefined): string {
  if (!model) return label;
  let provider: string;
  let id: string;
  if (typeof model === 'string') {
    const [p, ...rest] = model.split(':');
    provider = p || '';
    id = rest.join(':');
  } else {
    provider = model.provider || '';
    id = model.id || '';
  }
  return isDemoModel({ provider, id } as ModelRefLite) ? `${label}（演示模式）` : label;
}

/** 内核内置演示模型（registry MODELS[0]）。 */
export const DEMO_MODEL: ModelRefLite = { provider: 'mock', id: 'mock-1' };

/* ---------------- 控制台命令栏解析 ---------------- */

export type Command =
  | { kind: 'run'; text: string }
  | { kind: 'attach'; num: number }
  | { kind: 'approve'; num: number }
  | { kind: 'pause'; num: number }
  | { kind: 'kill'; num: number }
  | { kind: 'skills' }
  | { kind: 'unknown'; raw: string };

/**
 * 真解析（线框图口径）：
 *   run「描述任务」/ run 描述任务   → 建会话并发消息
 *   attach #1042 / attach 1042     → 进入任务对话页
 *   approve #1040                  → 批准该会话的待审批请求
 *   pause #1042 / kill #1042       → session/interrupt
 *   / 技能                         → 技能页
 */
export function parseCommand(input: string): Command {
  const raw = input.trim();
  if (!raw) return { kind: 'unknown', raw };
  if (raw === '/ 技能' || raw === '/技能' || raw === '/skills') return { kind: 'skills' };

  const numMatch = raw.match(/#?(\d{2,6})\s*$/);
  const num = numMatch ? parseInt(numMatch[1], 10) : NaN;

  const runMatch = raw.match(/^run\s*[「"']?(.+?)[」"']?$/i);
  if (runMatch && runMatch[1].trim()) return { kind: 'run', text: runMatch[1].trim() };

  const verb = raw.split(/\s+/)[0].toLowerCase().replace(/[#：:]/g, '');
  if (verb === 'attach' || verb === 'pause' || verb === 'kill' || verb === 'approve') {
    if (!Number.isNaN(num)) {
      return { kind: verb, num } as Command;
    }
    return { kind: 'unknown', raw };
  }
  return { kind: 'unknown', raw };
}


/** 国内外主流大模型目录（与内核 health.models 合并去重）。
 *  spec 字段（contextK/outputK/image/efforts/contextOptions）只填官方公开规格，
 *  不确定的留空——菜单只显示确知的信息，宁缺毋假。 */
export type ModelSpec = {
  provider: string;
  id: string;
  label: string;
  /** 上下文窗口（K tokens） */
  contextK?: number;
  /** 最大输出（K tokens） */
  outputK?: number;
  /** 支持图片输入 */
  image?: boolean;
  /** 支持的 reasoning_effort 档位（官方 API 参数） */
  efforts?: string[];
  /** 可选上下文窗口（tokens，如 [500K, 1M]） */
  contextOptions?: number[];
};

/** 思考强度五档 = StepFun 官方 reasoning_effort 取值 */
export const EFFORT_LEVELS: Array<{ value: string; label: string }> = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '较高' },
  { value: 'max', label: '最高' },
];

export function effortLabel(v?: string): string {
  return EFFORT_LEVELS.find((e) => e.value === v)?.label ?? '';
}

/** 能力副标题：「1024K 上下文 · 64K 输出 · 支持图片」，缺哪段省哪段 */
export function specSubtitle(s?: ModelSpec): string {
  if (!s) return '';
  const parts: string[] = [];
  if (s.contextK) parts.push(`${s.contextK}K 上下文`);
  if (s.outputK) parts.push(`${s.outputK}K 输出`);
  if (s.image) parts.push('支持图片');
  return parts.join(' · ');
}

export function fmtContext(t: number): string {
  return t >= 1024 * 1024 ? `${t / (1024 * 1024)}M` : `${Math.round(t / 1024)}K`;
}

export const MODEL_CATALOG: Array<ModelSpec> = [
  // 国内
  { provider: 'xiaomi', id: 'mimo-v2.6-pro', label: '小米 MiMo v2.6 Pro' },
  { provider: 'xiaomi', id: 'mimo-v2.6', label: '小米 MiMo v2.6' },
  { provider: 'deepseek', id: 'deepseek-chat', label: 'DeepSeek V3' },
  { provider: 'deepseek', id: 'deepseek-reasoner', label: 'DeepSeek R1' },
  { provider: 'qwen-dashscope', id: 'qwen-max', label: '通义千问 Qwen-Max' },
  { provider: 'qwen-dashscope', id: 'qwen-plus', label: '通义千问 Qwen-Plus' },
  { provider: 'qwen-dashscope', id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' },
  { provider: 'zhipu', id: 'glm-4.6', label: '智谱 GLM-4.6' },
  { provider: 'zhipu', id: 'glm-4.5-air', label: '智谱 GLM-4.5 Air' },
  { provider: 'moonshot-kimi', id: 'kimi-k2', label: 'Kimi K2' },
  { provider: 'moonshot-kimi', id: 'moonshot-v1-128k', label: 'Kimi Moonshot v1 128K' },
  { provider: 'doubao', id: 'doubao-pro-32k', label: '豆包 Doubao Pro' },
  { provider: 'minimax', id: 'MiniMax-Text-01', label: 'MiniMax Text-01' },
  { provider: 'minimax', id: 'abab6.5s-chat', label: 'MiniMax abab6.5s' },
  { provider: 'baichuan', id: 'Baichuan4', label: '百川 Baichuan 4' },
  { provider: '01ai', id: 'yi-lightning', label: '零一万物 Yi-Lightning' },
  { provider: '01ai', id: 'yi-large', label: '零一万物 Yi-Large' },
  { provider: 'tencent', id: 'hunyuan-turbos-latest', label: '腾讯混元 TurboS' },
  { provider: 'iflytek', id: 'spark-4.0-ultra', label: '讯飞星火 4.0 Ultra' },
  // 阶跃星辰：规格取自官方（Step-5 1024K 上下文 · 64K 输出；reasoning_effort 档位见官方 API 文档）
  {
    provider: 'stepfun', id: 'step-5', label: '阶跃星辰 Step-5',
    contextK: 1024, outputK: 64, image: true,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    contextOptions: [512000, 1048576],
  },
  {
    provider: 'stepfun', id: 'step-5-preview', label: '阶跃星辰 Step-5 Preview',
    contextK: 1024, outputK: 64, image: true,
    efforts: ['low', 'medium', 'high'],
    contextOptions: [512000, 1048576],
  },
  {
    provider: 'stepfun', id: 'step-3.7-flash', label: '阶跃星辰 Step-3.7 Flash',
    efforts: ['low', 'medium', 'high'],
  },
  { provider: 'stepfun', id: 'step-3.5-flash', label: '阶跃星辰 Step-3.5 Flash' },
  {
    provider: 'stepfun', id: 'step-1o-turbo-vision', label: '阶跃星辰 Step-1o Turbo Vision',
    contextK: 32, outputK: 32, image: true,
  },
  { provider: 'siliconflow', id: 'deepseek-ai/DeepSeek-V3', label: 'SiliconFlow DeepSeek V3' },
  { provider: 'ollama', id: 'qwen3:8b', label: 'Ollama Qwen3 8B（本地）' },
  // 海外
  { provider: 'openai', id: 'gpt-5.2', label: 'OpenAI GPT-5.2' },
  { provider: 'openai', id: 'gpt-4.1', label: 'OpenAI GPT-4.1' },
  { provider: 'openai', id: 'o3', label: 'OpenAI o3' },
  { provider: 'openai', id: 'o4-mini', label: 'OpenAI o4-mini' },
  { provider: 'anthropic', id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5' },
  { provider: 'anthropic', id: 'claude-opus-4.1', label: 'Claude Opus 4.1' },
  { provider: 'anthropic', id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5' },
  { provider: 'google', id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { provider: 'google', id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { provider: 'xai', id: 'grok-4', label: 'xAI Grok 4' },
  { provider: 'meta', id: 'llama-4-maverick', label: 'Llama 4 Maverick' },
  { provider: 'mistral', id: 'mistral-large-latest', label: 'Mistral Large' },
  { provider: 'cohere', id: 'command-r-plus', label: 'Cohere Command R+' },
];

/** 按 provider:id 查能力规格（找不到返回 undefined） */
export function specOf(value: string): ModelSpec | undefined {
  return MODEL_CATALOG.find((m) => `${m.provider}:${m.id}` === value);
}

/** 合并内核 models + 全量目录（按 provider:id 去重，内核优先）。 */
export function mergeModelOptions(
  healthModels: Array<{ provider: string; id: string; label: string }> = [],
  demo?: { provider?: string; id?: string },
): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ value: string; label: string }> = [];
  for (const m of [...healthModels, ...MODEL_CATALOG]) {
    const key = `${m.provider}:${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value: key, label: m.label || key });
  }
  if (demo?.provider && demo.id && !seen.has(`${demo.provider}:${demo.id}`)) {
    out.push({ value: `${demo.provider}:${demo.id}`, label: 'Mock Deterministic（演示模式）' });
  }
  return out;
}
