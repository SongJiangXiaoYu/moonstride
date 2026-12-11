/**
 * mock.ts — 与 rpc.ts 相同接口的 MockRpc。
 *
 * 脚本化事件流（对齐 docs/rpc-protocol.md 的事件字段）：
 *   status → turn_start → assistant_delta 逐词流式 → tool_call_start/end
 *   → memory_written → assistant_message → turn_end
 *
 * 供 --mock 演示与 UI 独立开发；未知字段由 UI 忽略。
 */
import type {EventHandler, RpcClient, RpcEvent} from './rpc.js';
import {RpcError} from './rpc.js';

const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

const PART_A = [
  '# Moonstride 终端界面已就绪',
  '',
  '基于 **ink 5** + `React 18` 构建，事件契约对齐 `docs/rpc-protocol.md`。',
  '',
  '- 流式文本逐块揭示，自动跟随滚动',
  '- 工具调用卡片可折叠展开（Tab 切换）',
  '- 记忆写入触发徽标动画',
  '',
  '```ts',
  "const rpc = new KernelRpc(python, ['-m', 'moonstride'], cwd);",
  '```',
  '',
  '先检索一下相关资料。',
].join('\n');

const PART_B = [
  '',
  '查完了：**5 条结果**，`ink` 的 diff 渲染是不闪屏的关键。',
].join('\n');

const FULL_TEXT = PART_A + PART_B;

function tokenize(text: string): string[] {
  return text.split(/(\s+)/).filter((tok) => tok.length > 0);
}

export interface MockRpcOptions {
  /** 时间倍率：>1 加速，<1 减速 */
  speed?: number;
}

export class MockRpc implements RpcClient {
  private handlers = new Set<EventHandler>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private nextId = 0;
  private memoryCount = 3;
  private closed = false;
  private interrupted = false;
  private turnSeq = 0;
  private config: Record<string, unknown>;
  private speed: number;

  constructor(opts: MockRpcOptions = {}) {
    this.speed = opts.speed ?? 1;
    this.config = {
      model: {provider: 'mock', id: 'mock-large'},
      permissions: {allow: ['read_file', 'web_search'], deny: []},
      budget: {max_turns: 20, max_cost_usd: 5},
    };
  }

  onEvent(handler: EventHandler): void {
    this.handlers.add(handler);
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.handlers.clear();
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    switch (method) {
      case 'app/health':
        return {
          ok: true,
          kernel_version: '0.1.0-mock',
          providers: [{id: 'mock', label: 'Mock Provider', configured: true}],
          tools: [
            {name: 'web_search', description: '检索网页资料', requires_approval: false},
            {name: 'read_file', description: '读取文件', requires_approval: false},
            {name: 'write_file', description: '写入文件（需审批）', requires_approval: true},
          ],
          memory: {count: this.memoryCount},
          models: [{provider: 'mock', id: 'mock-large', label: 'Mock Large'}],
        };
      case 'config/get':
        return {config: this.config};
      case 'config/set': {
        const patch = (params.patch ?? {}) as Record<string, unknown>;
        this.config = {...this.config, ...patch};
        return {config: this.config};
      }
      case 'session/new':
        return {session_id: `mock-session-${++this.nextId}`};
      case 'session/list':
        return {
          sessions: [
            {session_id: 'mock-session-1', title: '演示会话', created_at: new Date().toISOString(), message_count: 2},
          ],
        };
      case 'session/history':
        return {messages: []};
      case 'session/interrupt':
        this.interrupted = true;
        return {ok: true};
      case 'session/prompt':
        return this.runScript(String(params.text ?? ''), String(params.session_id ?? ''));
      case 'memory/put':
        this.memoryCount += 1;
        return {id: this.memoryCount};
      case 'memory/search':
        return {items: []};
      case 'memory/list':
        return {
          items: [
            {id: 1, type: 'semantic', content: 'Moonstride 用 RPC v0.1 与内核通信', summary: 'RPC 契约 v0.1', source: 'demo', confidence: 0.9, created_at: '2026-12-04T10:00:00Z', score: 0.9},
            {id: 2, type: 'procedural', content: 'UI 动画用 60-100ms 定时器帧，禁止忙等', summary: '动画帧规范', source: 'demo', confidence: 0.8, created_at: '2026-12-04T10:01:00Z', score: 0.8},
            {id: 3, type: 'working', content: '当前任务：构建 moonstride-ui', summary: '构建 moonstride-ui', source: 'demo', confidence: 1, created_at: '2026-12-04T10:02:00Z', score: 0.7},
          ],
          total: this.memoryCount,
        };
      case 'skills/list':
        return {
          skills: [
            {id: 'skill-1', name: 'streaming-render', description: '流式文本渲染技巧', version: '0.1.0', triggers: ['streaming', 'ink']},
            {id: 'skill-2', name: 'tool-cards', description: '工具卡片折叠交互', version: '0.1.0', triggers: ['tool', 'card']},
          ],
        };
      case 'trace/list':
        return {events: []};
      case 'approval/respond':
        return {ok: true};
      default:
        throw new RpcError(`mock: unknown method ${method}`, -32601);
    }
  }

  private emit(ev: RpcEvent): void {
    if (this.closed) return;
    for (const handler of this.handlers) {
      try {
        handler(ev);
      } catch {
        /* ignore listener errors */
      }
    }
  }

  private async later(ms: number): Promise<boolean> {
    await sleep(ms * this.speed);
    return !this.closed && !this.interrupted;
  }

  private async runScript(_text: string, sessionId: string): Promise<unknown> {
    this.interrupted = false;
    const turnId = `turn-${++this.turnSeq}`;
    const startedAt = Date.now();

    if (!(await this.later(250))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({kind: 'status', text: '思考中…', session_id: sessionId, unknown_field: 'ignore-me'});

    if (!(await this.later(350))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({kind: 'turn_start', turn_id: turnId, session_id: sessionId});

    if (!(await this.later(250))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({kind: 'status', text: '检索记忆…', session_id: sessionId});

    if (!(await this.later(350))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({kind: 'status', text: '生成回复…', session_id: sessionId});

    for (const tok of tokenize(PART_A)) {
      if (!(await this.later(26))) return this.finish(turnId, startedAt, 'interrupted');
      this.emit({kind: 'assistant_delta', text: tok, session_id: sessionId});
    }

    if (!(await this.later(300))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({
      kind: 'tool_call_start',
      call_id: 'call-1',
      tool: 'web_search',
      args_preview: '{"query":"ink terminal ui streaming animation"}',
      session_id: sessionId,
    });

    if (!(await this.later(850))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({
      kind: 'tool_call_end',
      call_id: 'call-1',
      ok: true,
      result_preview: '5 results · ink@5 diff rendering · braille spinner pacing · collapsible tool cards',
      duration_ms: 612,
      session_id: sessionId,
    });

    if (!(await this.later(280))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({
      kind: 'tool_call_start',
      call_id: 'call-2',
      tool: 'read_file',
      args_preview: '{"path":"docs/rpc-protocol.md","limit":40}',
      session_id: sessionId,
    });

    if (!(await this.later(650))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({
      kind: 'tool_call_end',
      call_id: 'call-2',
      ok: true,
      result_preview: '93 lines · RPC Protocol v0.1 · 12 methods · 11 event kinds · 未知 kind 必须忽略',
      duration_ms: 480,
      session_id: sessionId,
    });

    for (const tok of tokenize(PART_B)) {
      if (!(await this.later(26))) return this.finish(turnId, startedAt, 'interrupted');
      this.emit({kind: 'assistant_delta', text: tok, session_id: sessionId});
    }

    if (!(await this.later(300))) return this.finish(turnId, startedAt, 'interrupted');
    this.memoryCount += 1;
    this.emit({
      kind: 'memory_written',
      id: this.memoryCount,
      type: 'procedural',
      summary: 'Moonstride UI 用 Ink 5 流式渲染，Tab 折叠工具卡片',
      session_id: sessionId,
    });

    if (!(await this.later(350))) return this.finish(turnId, startedAt, 'interrupted');
    this.emit({kind: 'assistant_message', text: FULL_TEXT, session_id: sessionId});

    await this.later(250);
    return this.finish(turnId, startedAt, 'done');
  }

  private finish(turnId: string, startedAt: number, status: 'done' | 'interrupted'): unknown {
    this.emit({
      kind: 'turn_end',
      turn_id: turnId,
      usage: {input_tokens: 1284, output_tokens: 642},
      cost_usd: 0.0137,
      duration_ms: Date.now() - startedAt,
      session_id: 'mock-session',
    });
    return {
      status,
      turn_id: turnId,
      usage: {input_tokens: 1284, output_tokens: 642},
      cost_usd: 0.0137,
    };
  }
}
