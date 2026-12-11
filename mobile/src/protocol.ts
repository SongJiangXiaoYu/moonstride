// JSON-RPC 2.0 契约类型（对齐 docs/rpc-protocol.md）
// 规则：忽略未知字段与未知事件 kind。

export interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface JsonRpcNotification {
  jsonrpc: string;
  method: string;
  params?: unknown;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
}

export type KernelEvent =
  | { kind: 'status'; session_id: string; text: string }
  | { kind: 'turn_start'; session_id: string; turn_id: string }
  | { kind: 'assistant_delta'; session_id: string; text: string }
  | { kind: 'assistant_message'; session_id: string; text: string }
  | {
      kind: 'tool_call_start';
      session_id: string;
      call_id: string;
      tool: string;
      args_preview: string;
    }
  | {
      kind: 'tool_call_end';
      session_id: string;
      call_id: string;
      ok: boolean;
      result_preview: string;
      duration_ms: number;
    }
  | {
      kind: 'approval_request';
      session_id: string;
      call_id: string;
      tool: string;
      args_preview: string;
      reason: string;
    }
  | { kind: 'memory_written'; session_id: string; id: number; type: string; summary: string }
  | {
      kind: 'turn_end';
      session_id: string;
      turn_id: string;
      usage: Usage;
      cost_usd: number;
      duration_ms: number;
    }
  | { kind: 'error'; session_id: string; message: string; code?: number };

export interface HealthResult {
  ok: boolean;
  kernel_version?: string;
  providers?: unknown[];
  tools?: unknown[];
  memory?: { count?: number };
  models?: unknown[];
}

export interface SessionSummary {
  session_id: string;
  title?: string;
  created_at?: string;
  message_count?: number;
}

export interface HistoryMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  ts?: string;
}

export interface MemoryItem {
  id: number;
  type: string;
  content: string;
  summary?: string | null;
  source?: string | null;
  confidence?: number | null;
  created_at?: string;
  score?: number;
}

export interface PromptAccepted {
  accepted?: boolean;
  turn_id?: string;
  status?: string;
  usage?: Usage;
  cost_usd?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function bool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function parseUsage(v: unknown): Usage {
  const r = isRecord(v) ? v : {};
  return { input_tokens: num(r.input_tokens), output_tokens: num(r.output_tokens) };
}

/**
 * 将 /events 推送的 params 解析为已知事件；
 * 未知 kind 或非法结构返回 null（按契约忽略）。
 */
export function toKernelEvent(raw: unknown): KernelEvent | null {
  if (!isRecord(raw)) return null;
  const kind = raw.kind;
  if (typeof kind !== 'string') return null;
  const sessionId = str(raw.session_id);
  switch (kind) {
    case 'status':
      return { kind, session_id: sessionId, text: str(raw.text) };
    case 'turn_start':
      return { kind, session_id: sessionId, turn_id: str(raw.turn_id) };
    case 'assistant_delta':
      return { kind, session_id: sessionId, text: str(raw.text) };
    case 'assistant_message':
      return { kind, session_id: sessionId, text: str(raw.text) };
    case 'tool_call_start':
      return {
        kind,
        session_id: sessionId,
        call_id: str(raw.call_id),
        tool: str(raw.tool),
        args_preview: str(raw.args_preview),
      };
    case 'tool_call_end':
      return {
        kind,
        session_id: sessionId,
        call_id: str(raw.call_id),
        ok: bool(raw.ok),
        result_preview: str(raw.result_preview),
        duration_ms: num(raw.duration_ms),
      };
    case 'approval_request':
      return {
        kind,
        session_id: sessionId,
        call_id: str(raw.call_id),
        tool: str(raw.tool),
        args_preview: str(raw.args_preview),
        reason: str(raw.reason),
      };
    case 'memory_written':
      return {
        kind,
        session_id: sessionId,
        id: num(raw.id),
        type: str(raw.type),
        summary: str(raw.summary),
      };
    case 'turn_end':
      return {
        kind,
        session_id: sessionId,
        turn_id: str(raw.turn_id),
        usage: parseUsage(raw.usage),
        cost_usd: num(raw.cost_usd),
        duration_ms: num(raw.duration_ms),
      };
    case 'error':
      return {
        kind,
        session_id: sessionId,
        message: str(raw.message, '未知错误'),
        code: typeof raw.code === 'number' ? raw.code : undefined,
      };
    default:
      return null;
  }
}
