/**
 * Scripted MockRpc — offline preview stand-in for the kernel gateway.
 * Implements the RpcClient interface and plays back a realistic turn:
 * status → turn_start → streaming assistant deltas (markdown) → tool cards →
 * memory_written badge → turn_end, with an optional approval_request gate
 * (paused until approval/respond is called).
 */

import { EventHub, type CallOptions, type ConnectionState, type RpcClient, type SubscribeOptions } from './http-rpc.js';
import type {
  KernelConfig,
  KernelEvent,
  MemoryItem,
  MemoryType,
  MethodName,
  MethodParams,
  MethodResult,
  SessionSummary,
} from './types.js';

export interface MockScriptOptions {
  /** Emit an approval_request mid-turn and pause until approval/respond. Default true. */
  withApproval?: boolean;
  /** Delay between scripted events in ms. Default 220. */
  stepMs?: number;
  /** Session id used when none is provided. */
  sessionId?: string;
}

export interface MockTurnResult {
  turn_id: string;
  done: Promise<void>;
}

const SCRIPT_MD = [
  '## 流式输出预览',
  '',
  '这是 **MockRpc** 的离线演示流。文本按块逐段揭示，支持 `行内代码` 与列表：',
  '',
  '- 聊天面板：流式 delta 逐块揭示',
  '- 工具卡片：高度/透明度动画，可折叠展开',
  '- 记忆徽标：`memory_written` 落库提示',
  '',
  '```ts',
  "const client = new HttpRpc({ baseUrl: 'http://127.0.0.1:47820' });",
  'await client.connect();',
  '```',
  '',
  '连接就绪后即可切换为真实内核。↑ 回车发送，Ctrl+K 打开命令面板。',
].join('\n');

const PROVIDERS = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'qwen', label: '通义千问' },
  { id: 'moonshot', label: 'Kimi / Moonshot' },
  { id: 'zhipu', label: '智谱 GLM' },
  { id: 'doubao', label: '豆包 / 火山' },
  { id: 'minimax', label: 'MiniMax' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'ollama', label: 'Ollama (本地)' },
];

interface MockSkill {
  id: string;
  name: string;
  description: string;
  version: string;
  triggers: string[];
  enabled: boolean;
  uses: number;
  success_rate: number;
  source: string;
  keywords: string[];
  created_at: string;
  body: string;
  history: Array<{ at: string; event: string }>;
}

function mockSkills(): MockSkill[] {
  return [
    {
      id: 'sk-1',
      name: 'daily-brief',
      description: '生成每日简报：汇总昨日会话、待办与风险点',
      version: '0.1.0',
      triggers: ['简报', 'brief'],
      enabled: true,
      uses: 12,
      success_rate: 0.92,
      source: 'extracted',
      keywords: ['简报', '日报', '汇总'],
      created_at: nowIso(),
      body: '# daily-brief\n\n1. 读取昨日会话转录\n2. 按「完成 / 阻塞 / 风险」分组\n3. 输出不超过 10 行的简报',
      history: [
        { at: nowIso(), event: '由 3 次成功会话提炼晋升' },
        { at: nowIso(), event: '命中 12 次，成功 11 次' },
      ],
    },
    {
      id: 'sk-2',
      name: 'code-review',
      description: '代码审查流程：安全、性能、可维护性三档检查',
      version: '0.1.0',
      triggers: ['review', '审查'],
      enabled: true,
      uses: 7,
      success_rate: 0.86,
      source: 'user',
      keywords: ['review', '审查', 'diff'],
      created_at: nowIso(),
      body: '# code-review\n\n- 安全：密钥、注入、越权\n- 性能：N+1、热路径分配\n- 可维护：命名、边界、测试覆盖',
      history: [{ at: nowIso(), event: '用户手动创建' }],
    },
    {
      id: 'sk-3',
      name: 'windows-proc-tree',
      description: 'Windows 进程树回收：退出时连带清理子进程，避免孤儿控制台',
      version: '0.2.0',
      triggers: ['进程', 'taskkill'],
      enabled: false,
      uses: 3,
      success_rate: 1,
      source: 'extracted',
      keywords: ['windows', '进程', '回收'],
      created_at: nowIso(),
      body: '# windows-proc-tree\n\n用 Job Object 绑定子进程，Agent 退出时统一回收。',
      history: [{ at: nowIso(), event: '由重复操作自动提炼' }],
    },
    {
      id: 'sk-4',
      name: 'npmmirror-fallback',
      description: '国内网络下的 npm 二进制镜像回退清单',
      version: '0.1.0',
      triggers: ['npm', '镜像', '下载失败'],
      enabled: true,
      uses: 5,
      success_rate: 1,
      source: 'extracted',
      keywords: ['npm', '镜像', '网络'],
      created_at: nowIso(),
      body: '# npmmirror-fallback\n\nElectron / Playwright / Node 运行时优先走 npmmirror。',
      history: [{ at: nowIso(), event: '由网络重试成功模式提炼' }],
    },
  ];
}

function nowIso(): string {
  return new Date().toISOString();
}

export class MockRpc implements RpcClient {
  private hub = new EventHub();
  private stateValue: ConnectionState = 'idle';
  private stateHandlers = new Set<(s: ConnectionState) => void>();
  private sessions = new Map<string, SessionSummary>();
  private histories = new Map<string, Array<{ role: 'user' | 'assistant' | 'tool'; content: string; ts: string }>>();
  private memories: MemoryItem[] = [];
  private nextMemoryId = 1;
  private nextSessionId = 1;
  private nextTurnId = 1;
  private config: KernelConfig;
  private skills: MockSkill[];
  private evolution: Array<{ id: string; kind: string; summary: string; evidence?: string; created_at: string }>;
  private nextEvolutionId = 1;
  private activeTimers = new Set<ReturnType<typeof setTimeout>>();
  private approvalGate: { call_id: string; resolve: (approved: boolean, note?: string) => void } | null = null;
  private interrupted = false;
  private options: Required<MockScriptOptions>;

  constructor(options: MockScriptOptions = {}) {
    this.options = {
      withApproval: options.withApproval ?? true,
      stepMs: options.stepMs ?? 220,
      sessionId: options.sessionId ?? 'mock-session',
    };
    this.config = {
      model: { provider: 'moonshot', id: 'kimi-k2' },
      permissions: { network: 'prompt', filesystem: 'prompt', command: 'prompt' },
      budget: { max_turns: 24, max_cost_usd: 2.5 },
      providers: {},
    };
    this.sessions.set(this.options.sessionId, {
      session_id: this.options.sessionId,
      title: '离线预览会话',
      created_at: nowIso(),
      message_count: 0,
    });
    this.memories.push({
      id: this.nextMemoryId++,
      type: 'semantic',
      content: 'Moonstride 是本地优先的 AI Harness：Python 内核 + Tauri 桌面壳 + React Web UI。',
      summary: '项目定位',
      source: 'mock',
      confidence: 0.98,
      created_at: nowIso(),
    });
    this.memories.push({
      id: this.nextMemoryId++,
      type: 'procedural',
      content: '危险操作必须先经 approval_request 事件请求人工审批，超时 300s 视为拒绝。',
      summary: '安全审批流程',
      source: 'mock',
      confidence: 0.95,
      created_at: nowIso(),
    });
    this.memories.push({
      id: this.nextMemoryId++,
      type: 'episodic',
      content: '2026-12-04：完成 desktop UI 首版（流式聊天、工具卡、审批、记忆、设置、配对）。',
      summary: '今日里程碑',
      source: 'mock',
      confidence: 0.8,
      created_at: nowIso(),
    });
    this.memories.push({
      id: this.nextMemoryId++,
      type: 'working',
      content: '当前任务：验证 shared 包与 desktop 前端构建通过。',
      summary: '工作记忆',
      source: 'mock',
      confidence: 0.7,
      created_at: nowIso(),
    });
    this.skills = mockSkills();
    this.evolution = [
      {
        id: `evo-${this.nextEvolutionId++}`,
        kind: 'skill_promoted',
        summary: '技能「daily-brief」由重复成功模式晋升入库',
        evidence: '近 7 天命中 3 次，全部成功',
        created_at: nowIso(),
      },
      {
        id: `evo-${this.nextEvolutionId++}`,
        kind: 'memory_consolidated',
        summary: '合并 4 条零散工作记忆为 1 条项目上下文',
        evidence: '语义去重相似度 0.93',
        created_at: nowIso(),
      },
      {
        id: `evo-${this.nextEvolutionId++}`,
        kind: 'behavior_tuned',
        summary: '工具重试策略调优：网络类工具退避上限 8s → 15s',
        evidence: '重试成功率 0.62 → 0.88',
        created_at: nowIso(),
      },
      {
        id: `evo-${this.nextEvolutionId++}`,
        kind: 'skill_retired',
        summary: '技能「old-git-flow」长期未命中，已退休归档',
        evidence: '连续 30 天零命中',
        created_at: nowIso(),
      },
    ];
  }

  /* ---------------- RpcClient ---------------- */

  get state(): ConnectionState {
    return this.stateValue;
  }

  onStateChange(cb: (s: ConnectionState) => void): () => void {
    this.stateHandlers.add(cb);
    return () => this.stateHandlers.delete(cb);
  }

  private setState(s: ConnectionState): void {
    this.stateValue = s;
    for (const cb of this.stateHandlers) {
      try {
        cb(s);
      } catch {
        /* ignore */
      }
    }
  }

  async connect(): Promise<void> {
    this.setState('connecting');
    this.setState('open');
  }

  disconnect(): void {
    for (const t of this.activeTimers) clearTimeout(t);
    this.activeTimers.clear();
    this.setState('closed');
  }

  subscribe(handler: (e: KernelEvent) => void, opts?: SubscribeOptions): () => void {
    return this.hub.subscribe(handler, opts);
  }

  async call<M extends MethodName>(method: M, params: MethodParams<M>, _opts?: CallOptions): Promise<MethodResult<M>> {
    return (await this.callRaw(method, params as Record<string, unknown>)) as MethodResult<M>;
  }

  async callRaw(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    switch (method) {
      case 'app/health':
        return {
          ok: true,
          kernel_version: 'mock-0.1.0',
          providers: PROVIDERS.map((p) => ({ ...p, configured: p.id === this.config.model.provider })),
          tools: [
            { name: 'read_file', description: '读取文件内容', requires_approval: false },
            { name: 'web_search', description: '网络搜索', requires_approval: false },
            { name: 'run_command', description: '执行 shell 命令', requires_approval: true },
          ],
          memory: { count: this.memories.length },
          models: [
            { provider: 'moonshot', id: 'kimi-k2', label: 'Kimi K2' },
            { provider: 'openai', id: 'gpt-5.2', label: 'GPT-5.2' },
            { provider: 'anthropic', id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5' },
            { provider: 'deepseek', id: 'deepseek-v4', label: 'DeepSeek V4' },
          ],
        };
      case 'config/get':
        return { config: this.config };
      case 'config/set': {
        const patch = (params.patch ?? {}) as Record<string, unknown>;
        this.config = { ...this.config, ...patch } as KernelConfig;
        return { config: this.config };
      }
      case 'session/new': {
        const id = `mock-session-${this.nextSessionId++}`;
        this.sessions.set(id, {
          session_id: id,
          title: (params.title as string) || '新会话',
          created_at: nowIso(),
          message_count: 0,
        });
        return { session_id: id };
      }
      case 'session/list':
        return { sessions: [...this.sessions.values()] };
      case 'session/prompt': {
        const sid = (params.session_id as string) || this.options.sessionId;
        const text = (params.text as string) ?? '';
        const turnId = `mock-turn-${this.nextTurnId++}`;
        const record = this.histories.get(sid) ?? [];
        record.push({ role: 'user', content: text, ts: nowIso() });
        this.histories.set(sid, record);
        const s = this.sessions.get(sid);
        if (s) s.message_count = record.length;
        void this.playScript(sid, turnId);
        return { accepted: true, turn_id: turnId };
      }
      case 'session/interrupt': {
        this.interrupted = true;
        if (this.approvalGate) {
          this.approvalGate.resolve(false, '用户中断');
          this.approvalGate = null;
        }
        return { ok: true };
      }
      case 'session/history': {
        const sid = params.session_id as string;
        return { messages: this.histories.get(sid) ?? [] };
      }
      case 'memory/put': {
        const item: MemoryItem = {
          id: this.nextMemoryId++,
          type: params.type as MemoryType,
          content: params.content as string,
          summary: params.summary as string | undefined,
          source: params.source as string | undefined,
          confidence: params.confidence as number | undefined,
          created_at: nowIso(),
        };
        this.memories.unshift(item);
        return { id: item.id };
      }
      case 'memory/search': {
        const q = String(params.query ?? '').toLowerCase();
        const type = params.type as string | undefined;
        const limit = (params.limit as number) ?? 20;
        const items = this.memories
          .filter((m) => (!type || m.type === type) && (!q || m.content.toLowerCase().includes(q) || (m.summary ?? '').toLowerCase().includes(q)))
          .slice(0, limit)
          .map((m) => ({ ...m, score: 0.9 }));
        return { items };
      }
      case 'memory/list': {
        const type = params.type as string | undefined;
        const limit = (params.limit as number) ?? 50;
        const offset = (params.offset as number) ?? 0;
        const filtered = this.memories.filter((m) => !type || m.type === type);
        return { items: filtered.slice(offset, offset + limit), total: filtered.length };
      }
      case 'memory/forget': {
        const id = params.id as number;
        const before = this.memories.length;
        this.memories = this.memories.filter((m) => m.id !== id);
        return { ok: this.memories.length < before };
      }
      case 'skills/list':
        return {
          skills: this.skills.map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            version: s.version,
            triggers: s.triggers,
            enabled: s.enabled,
            uses: s.uses,
            success_rate: s.success_rate,
            source: s.source,
            keywords: s.keywords,
            created_at: s.created_at,
          })),
        };
      case 'skills/get': {
        const skill = this.skills.find((s) => s.id === (params.id as string));
        if (!skill) throw new Error(`mock: skill not found: ${String(params.id)}`);
        return skill;
      }
      case 'skills/set_enabled': {
        const skill = this.skills.find((s) => s.id === (params.id as string));
        if (!skill) throw new Error(`mock: skill not found: ${String(params.id)}`);
        skill.enabled = Boolean(params.enabled);
        skill.history.unshift({ at: nowIso(), event: skill.enabled ? '已启用' : '已停用' });
        return { ok: true, skill };
      }
      case 'evolution/list': {
        const limit = (params.limit as number) ?? 50;
        return { events: this.evolution.slice(0, limit) };
      }
      case 'trace/list': {
        const sid = params.session_id as string;
        return {
          events: this.hub
            .snapshot()
            .filter((e) => e.session_id === sid)
            .map((e) => ({ ts: nowIso(), kind: e.kind, data: e as Record<string, unknown> })),
        };
      }
      case 'approval/respond': {
        const approved = Boolean(params.approved);
        const note = params.note as string | undefined;
        if (this.approvalGate && this.approvalGate.call_id === (params.call_id as string)) {
          this.approvalGate.resolve(approved, note);
          this.approvalGate = null;
        }
        return { ok: true };
      }
      default:
        throw new Error(`mock: unknown method ${method}`);
    }
  }

  /* ---------------- scripted turn playback ---------------- */

  private emit(e: KernelEvent): void {
    this.hub.push(e);
  }

  private schedule(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.activeTimers.delete(t);
      if (!this.interrupted) fn();
    }, ms);
    this.activeTimers.add(t);
  }

  private async playScript(sessionId: string, turnId: string): Promise<void> {
    this.interrupted = false;
    const step = this.options.stepMs;
    const usage = { input_tokens: 1523, output_tokens: 486 };
    const startedAtMs = Date.now();

    this.emit({ kind: 'status', text: '思考中…', session_id: sessionId });
    this.emit({ kind: 'turn_start', turn_id: turnId, session_id: sessionId });

    // plan_update: step checklist card in the transcript.
    let delay = step;
    this.schedule(() => {
      this.emit({
        kind: 'plan_update',
        session_id: sessionId,
        turn_id: turnId,
        steps: [
          '定位识别流水线中的误报来源',
          '运行相关测试确认失败用例',
          '修正回退阈值逻辑并补充测试',
          '复跑测试并总结改动',
        ],
      });
    }, delay);

    // skill_applied: auto-applied skill badge.
    delay += step;
    this.schedule(() => {
      const sk = this.skills[0];
      sk.uses += 1;
      sk.history.unshift({ at: nowIso(), event: `应用于回合 ${turnId}` });
      this.evolution.unshift({
        id: `evo-${this.nextEvolutionId++}`,
        kind: 'skill_applied',
        summary: `技能「${sk.name}」应用于回合 ${turnId}`,
        evidence: sk.description,
        created_at: nowIso(),
      });
      this.emit({
        kind: 'skill_applied',
        session_id: sessionId,
        skill_id: sk.id,
        skill_name: sk.name,
        turn_id: turnId,
      });
    }, delay);

    // Streaming markdown, chunked into "blocks" like a real model.
    const chunks = SCRIPT_MD.split('\n');
    for (const line of chunks) {
      this.schedule(() => {
        this.emit({ kind: 'assistant_delta', text: line + '\n', session_id: sessionId });
      }, delay);
      delay += Math.max(40, Math.round(step / 2));
    }

    // Tool card #1 (auto-approved tool)
    delay += step;
    const call1 = `${turnId}-call-1`;
    this.schedule(() => {
      this.emit({
        kind: 'tool_call_start',
        call_id: call1,
        tool: 'read_file',
        args_preview: '{"path": "docs/rpc-protocol.md", "limit": 50}',
        session_id: sessionId,
      });
    }, delay);
    delay += step * 2;
    this.schedule(() => {
      this.emit({
        kind: 'tool_call_end',
        call_id: call1,
        ok: true,
        result_preview: '114 lines, 5738 bytes — Moonstride RPC Protocol v0.1',
        duration_ms: 87,
        session_id: sessionId,
      });
    }, delay);

    // Tool card #2 (requires approval) — gates the rest of the script.
    if (this.options.withApproval) {
      delay += step;
      const call2 = `${turnId}-call-2`;
      this.schedule(() => {
        this.emit({
          kind: 'approval_request',
          call_id: call2,
          tool: 'run_command',
          args_preview: '{"command": "ls -la ~/.moonstride"}',
          reason: '该命令会访问文件系统，需要人工批准',
          session_id: sessionId,
        });
        void new Promise<void>((resolve) => {
          this.approvalGate = {
            call_id: call2,
            resolve: (approved, note) => {
              this.emit({
                kind: 'tool_call_start',
                call_id: call2,
                tool: 'run_command',
                args_preview: '{"command": "ls -la ~/.moonstride"}',
                session_id: sessionId,
              });
              this.emit({
                kind: 'tool_call_end',
                call_id: call2,
                ok: approved,
                result_preview: approved
                  ? 'memory.db  traces/  audit/  skills/ (4 entries)'
                  : `操作被拒绝${note ? `：${note}` : ''}`,
                duration_ms: 42,
                session_id: sessionId,
              });
              this.finishTurn(sessionId, turnId, usage, startedAtMs);
              resolve();
            },
          };
        });
      }, delay);
      return;
    }

    delay += step;
    this.schedule(() => this.finishTurn(sessionId, turnId, usage, startedAtMs), delay);
  }

  private finishTurn(
    sessionId: string,
    turnId: string,
    usage: { input_tokens: number; output_tokens: number },
    startMs: number,
  ): void {
    this.emit({
      kind: 'assistant_message',
      text: SCRIPT_MD,
      session_id: sessionId,
    });
    this.emit({
      kind: 'memory_written',
      id: 91001,
      type: 'episodic',
      summary: '预览会话：完成了一次流式回合演示',
      session_id: sessionId,
    });
    this.emit({
      kind: 'turn_end',
      turn_id: turnId,
      usage,
      cost_usd: 0.0124,
      duration_ms: Math.max(600, Date.now() - startMs),
      session_id: sessionId,
    });
    const record = this.histories.get(sessionId) ?? [];
    record.push({ role: 'assistant', content: SCRIPT_MD, ts: nowIso() });
    this.histories.set(sessionId, record);
    const s = this.sessions.get(sessionId);
    if (s) s.message_count = record.length;
  }
}
