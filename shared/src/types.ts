/**
 * Moonstride RPC contract types — strictly aligned with docs/rpc-protocol.md
 * (JSON-RPC 2.0 over stdio NDJSON, and the v0.2 network mapping: POST /rpc +
 * GET /events SSE + Bearer token).
 *
 * Forward compatibility rule from the contract: "新增方法/事件字段 = 非破坏性，
 * UI 必须忽略未知字段与未知 kind". All shapes here therefore carry index
 * signatures for unknown fields, and unknown event kinds are representable via
 * `UnknownKernelEvent` / `isKind()` (which returns null for unknown kinds).
 */

/* ------------------------------------------------------------------ */
/* JSON-RPC 2.0 envelopes                                              */
/* ------------------------------------------------------------------ */

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: unknown;
  error?: JsonRpcError;
}

/** Kernel → UI notification (stdio: method "event"; SSE: whole object). */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: 'event' | string;
  params?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Shared value objects                                                */
/* ------------------------------------------------------------------ */

/** Unknown extra fields are always tolerated. */
export type Extensible = Record<string, unknown>;

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
}

export type MemoryType = 'working' | 'episodic' | 'semantic' | 'procedural';

export const MEMORY_TYPES: readonly MemoryType[] = ['working', 'episodic', 'semantic', 'procedural'];

export type PromptStatus = 'done' | 'interrupted' | 'error';

export interface ModelRef {
  provider: string;
  id: string;
}

export interface BudgetConfig {
  max_turns: number;
  max_cost_usd: number;
}

export interface KernelConfig extends Extensible {
  model: ModelRef;
  /** permission-name → policy; contract leaves the shape open. */
  permissions: Record<string, unknown>;
  budget: BudgetConfig;
}

/** Shallow-merge patch accepted by config/set. */
export type ConfigPatch = Record<string, unknown>;

export interface ProviderInfo extends Extensible {
  id: string;
  label: string;
  configured: boolean;
}

export interface ToolInfo extends Extensible {
  name: string;
  description: string;
  requires_approval: boolean;
}

export interface ModelInfo extends Extensible {
  provider: string;
  id: string;
  label: string;
}

export interface SessionSummary extends Extensible {
  session_id: string;
  title: string;
  created_at: string;
  message_count: number;
}

export type MessageRole = 'user' | 'assistant' | 'tool';

export interface HistoryMessage extends Extensible {
  role: MessageRole;
  content: string;
  ts: string;
}

export interface MemoryItem extends Extensible {
  id: number;
  type: MemoryType;
  content: string;
  summary?: string;
  source?: string;
  confidence?: number;
  created_at: string;
  score?: number;
}

export interface SkillInfo extends Extensible {
  id: string;
  name: string;
  description: string;
  version: string;
  triggers: string[];
  /** v0.3 enrichment (kernel upgrade) — optional so older kernels stay valid. */
  enabled?: boolean;
  uses?: number;
  success_rate?: number;
  /** 'extracted'（内核自动提炼）| 'user'（用户手写）| 其它前向兼容来源 */
  source?: string;
  keywords?: string[];
  created_at?: string;
}

export interface SkillHistoryEntry extends Extensible {
  at: string;
  event: string;
}

/** skills/get → the skill object itself (contract: id/name/…/history). */
export interface SkillDetail extends SkillInfo {
  body: string;
  history: SkillHistoryEntry[];
}

export type EvolutionKind =
  | 'skill_promoted'
  | 'skill_retired'
  | 'skill_applied'
  | 'memory_consolidated'
  | 'behavior_tuned';

export interface EvolutionEvent extends Extensible {
  id: string;
  /** unknown kinds must be tolerated (forward-compat). */
  kind: EvolutionKind | string;
  summary: string;
  evidence?: string;
  created_at: string;
}

export interface TraceEvent extends Extensible {
  ts: string;
  kind: string;
  data: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Method parameter / result map                                       */
/* ------------------------------------------------------------------ */

export interface HealthParams {} // eslint-disable-line @typescript-eslint/no-empty-object

export interface HealthResult extends Extensible {
  ok: boolean;
  kernel_version: string;
  providers: ProviderInfo[];
  tools: ToolInfo[];
  memory: { count: number };
  models: ModelInfo[];
}

export interface ConfigGetParams {} // eslint-disable-line @typescript-eslint/no-empty-object

export interface ConfigGetResult extends Extensible {
  config: KernelConfig;
}

export interface ConfigSetParams extends Extensible {
  patch: ConfigPatch;
}

export interface ConfigSetResult extends Extensible {
  config: KernelConfig;
}

export interface SessionNewParams extends Extensible {
  title?: string;
}

export interface SessionNewResult extends Extensible {
  session_id: string;
}

export interface SessionListParams {} // eslint-disable-line @typescript-eslint/no-empty-object

export interface SessionListResult extends Extensible {
  sessions: SessionSummary[];
}

export interface SessionPromptParams extends Extensible {
  session_id: string;
  text: string;
}

/** HTTP mapping v0.2: session/prompt returns immediately with 202 semantics. */
export interface PromptAcceptedResult extends Extensible {
  accepted: true;
  turn_id: string;
}

/** stdio mapping: session/prompt returns the full turn result when finished. */
export interface PromptTurnResult extends Extensible {
  status: PromptStatus;
  turn_id: string;
  usage: TokenUsage;
  cost_usd: number;
}

export type SessionPromptResult = PromptAcceptedResult | PromptTurnResult;

export interface SessionInterruptParams extends Extensible {
  session_id: string;
}

export interface SessionInterruptResult extends Extensible {
  ok: boolean;
}

export interface SessionHistoryParams extends Extensible {
  session_id: string;
  limit?: number;
}

export interface SessionHistoryResult extends Extensible {
  messages: HistoryMessage[];
}

export interface MemoryPutParams extends Extensible {
  type: MemoryType;
  content: string;
  summary?: string;
  source?: string;
  confidence?: number;
}

export interface MemoryPutResult extends Extensible {
  id: number;
}

export interface MemorySearchParams extends Extensible {
  query: string;
  type?: MemoryType | string;
  limit?: number;
}

export interface MemorySearchResult extends Extensible {
  items: MemoryItem[];
}

export interface MemoryListParams extends Extensible {
  type?: MemoryType | string;
  limit?: number;
  offset?: number;
}

export interface MemoryListResult extends Extensible {
  items: MemoryItem[];
  total: number;
}

export interface MemoryForgetParams extends Extensible {
  id: number;
}

export interface MemoryForgetResult extends Extensible {
  ok: boolean;
}

export interface SkillsListParams {} // eslint-disable-line @typescript-eslint/no-empty-object

export interface SkillsListResult extends Extensible {
  skills: SkillInfo[];
}

export interface SkillsGetParams extends Extensible {
  id: string;
}

export type SkillsGetResult = SkillDetail;

export interface SkillsSetEnabledParams extends Extensible {
  id: string;
  enabled: boolean;
}

export interface SkillsSetEnabledResult extends Extensible {
  ok: boolean;
  skill: SkillInfo;
}

export interface EvolutionListParams extends Extensible {
  limit?: number;
}

export interface EvolutionListResult extends Extensible {
  events: EvolutionEvent[];
}

export interface TraceListParams extends Extensible {
  session_id: string;
  limit?: number;
}

export interface TraceListResult extends Extensible {
  events: TraceEvent[];
}

export interface ApprovalRespondParams extends Extensible {
  call_id: string;
  approved: boolean;
  note?: string;
}

export interface ApprovalRespondResult extends Extensible {
  ok: boolean;
}

/* ---------------- 圆桌小组（groups/*，契约 v0.3，签名定死） ---------------- */

export interface GroupInfo extends Extensible {
  id: string;
  name: string;
  session_ids: string[];
  created_at: string;
}

export interface GroupsListParams {} // eslint-disable-line @typescript-eslint/no-empty-object

export interface GroupsListResult extends Extensible {
  groups: GroupInfo[];
}

export interface GroupsCreateParams extends Extensible {
  name: string;
  session_ids?: string[];
}

export interface GroupsCreateResult extends Extensible {
  group: GroupInfo;
}

export interface GroupsUpdateParams extends Extensible {
  id: string;
  name?: string;
  session_ids?: string[];
}

export interface GroupsUpdateResult extends Extensible {
  group: GroupInfo;
}

export interface GroupsDeleteParams extends Extensible {
  id: string;
}

export interface GroupsDeleteResult extends Extensible {
  ok: boolean;
}

export interface GroupsRoundtableParams extends Extensible {
  group_id: string;
  task: string;
}

/** 异步执行：事件流式推送，turn_start / turn_end 事件带 group_id 字段。 */
export interface GroupsRoundtableResult extends Extensible {
  accepted: boolean;
  turn_ids: string[];
}

/** Contract methods: UI → kernel. */
export interface MethodMap {
  'app/health': { params: HealthParams; result: HealthResult };
  'config/get': { params: ConfigGetParams; result: ConfigGetResult };
  'config/set': { params: ConfigSetParams; result: ConfigSetResult };
  'session/new': { params: SessionNewParams; result: SessionNewResult };
  'session/list': { params: SessionListParams; result: SessionListResult };
  'session/prompt': { params: SessionPromptParams; result: SessionPromptResult };
  'session/interrupt': { params: SessionInterruptParams; result: SessionInterruptResult };
  'session/history': { params: SessionHistoryParams; result: SessionHistoryResult };
  'memory/put': { params: MemoryPutParams; result: MemoryPutResult };
  'memory/search': { params: MemorySearchParams; result: MemorySearchResult };
  'memory/list': { params: MemoryListParams; result: MemoryListResult };
  'memory/forget': { params: MemoryForgetParams; result: MemoryForgetResult };
  'skills/list': { params: SkillsListParams; result: SkillsListResult };
  'skills/get': { params: SkillsGetParams; result: SkillsGetResult };
  'skills/set_enabled': { params: SkillsSetEnabledParams; result: SkillsSetEnabledResult };
  'evolution/list': { params: EvolutionListParams; result: EvolutionListResult };
  'trace/list': { params: TraceListParams; result: TraceListResult };
  'approval/respond': { params: ApprovalRespondParams; result: ApprovalRespondResult };
  'groups/list': { params: GroupsListParams; result: GroupsListResult };
  'groups/create': { params: GroupsCreateParams; result: GroupsCreateResult };
  'groups/update': { params: GroupsUpdateParams; result: GroupsUpdateResult };
  'groups/delete': { params: GroupsDeleteParams; result: GroupsDeleteResult };
  'groups/roundtable': { params: GroupsRoundtableParams; result: GroupsRoundtableResult };
}

export type MethodName = keyof MethodMap;
export type MethodParams<M extends MethodName> = MethodMap[M]['params'];
export type MethodResult<M extends MethodName> = MethodMap[M]['result'];

/* ------------------------------------------------------------------ */
/* Events (kernel → UI)                                                */
/* ------------------------------------------------------------------ */

export interface BaseKernelEvent extends Extensible {
  kind: string;
  /** status/error may omit session_id per contract. */
  session_id?: string;
}

export interface StatusEvent extends BaseKernelEvent {
  kind: 'status';
  text: string;
}

export interface TurnStartEvent extends BaseKernelEvent {
  kind: 'turn_start';
  session_id: string;
  turn_id: string;
}

export interface AssistantDeltaEvent extends BaseKernelEvent {
  kind: 'assistant_delta';
  session_id: string;
  text: string;
}

export interface AssistantMessageEvent extends BaseKernelEvent {
  kind: 'assistant_message';
  session_id: string;
  text: string;
}

export interface ToolCallStartEvent extends BaseKernelEvent {
  kind: 'tool_call_start';
  session_id: string;
  call_id: string;
  tool: string;
  /** ≤300 chars per contract. */
  args_preview: string;
}

export interface ToolCallEndEvent extends BaseKernelEvent {
  kind: 'tool_call_end';
  session_id: string;
  call_id: string;
  ok: boolean;
  /** ≤300 chars per contract. */
  result_preview: string;
  duration_ms: number;
}

export interface ApprovalRequestEvent extends BaseKernelEvent {
  kind: 'approval_request';
  session_id: string;
  call_id: string;
  tool: string;
  args_preview: string;
  reason: string;
}

export interface MemoryWrittenEvent extends BaseKernelEvent {
  kind: 'memory_written';
  session_id: string;
  id: number;
  type: MemoryType;
  summary: string;
}

/** v0.3: a skill was auto-applied to the current turn. */
export interface SkillAppliedEvent extends BaseKernelEvent {
  kind: 'skill_applied';
  session_id: string;
  skill_id: string;
  skill_name: string;
  turn_id: string;
}

/** v0.3: plan revision for a turn — full step list snapshot (replace semantics). */
export interface PlanUpdateEvent extends BaseKernelEvent {
  kind: 'plan_update';
  session_id: string;
  turn_id: string;
  steps: string[];
}

export interface TurnEndEvent extends BaseKernelEvent {
  kind: 'turn_end';
  session_id: string;
  turn_id: string;
  usage: TokenUsage;
  cost_usd: number;
  duration_ms: number;
}

export interface ErrorEvent extends BaseKernelEvent {
  kind: 'error';
  message: string;
  code?: string | number;
  session_id?: string;
}

export type KnownKernelEvent =
  | StatusEvent
  | TurnStartEvent
  | AssistantDeltaEvent
  | AssistantMessageEvent
  | ToolCallStartEvent
  | ToolCallEndEvent
  | ApprovalRequestEvent
  | MemoryWrittenEvent
  | SkillAppliedEvent
  | PlanUpdateEvent
  | TurnEndEvent
  | ErrorEvent;

/** Any event with an unknown kind — must be tolerated and ignored by UIs. */
export interface UnknownKernelEvent extends BaseKernelEvent {
  kind: string;
}

export type KernelEvent = KnownKernelEvent | UnknownKernelEvent;

export type KnownKernelEventKind = KnownKernelEvent['kind'];

/** All known kinds, for iteration / filtering. */
export const KERNEL_EVENT_KINDS: readonly KnownKernelEventKind[] = [
  'status',
  'turn_start',
  'assistant_delta',
  'assistant_message',
  'tool_call_start',
  'tool_call_end',
  'approval_request',
  'memory_written',
  'skill_applied',
  'plan_update',
  'turn_end',
  'error',
];

/**
 * Narrow an event to a known kind. Unknown kinds (forward-compat additions)
 * return null so callers can ignore them: `const d = isKind(e, 'assistant_delta'); if (d) …`.
 */
export function isKind<K extends KnownKernelEventKind>(
  e: KernelEvent,
  kind: K,
): Extract<KnownKernelEvent, { kind: K }> | null {
  return e.kind === kind ? (e as Extract<KnownKernelEvent, { kind: K }>) : null;
}

/** Parse untrusted event params into a KernelEvent (unknown kinds preserved). */
export function parseEvent(raw: unknown): KernelEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const params = (typeof obj.params === 'object' && obj.params !== null ? obj.params : obj) as Record<string, unknown>;
  if (typeof params.kind !== 'string') return null;
  return params as KernelEvent;
}
