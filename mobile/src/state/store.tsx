// 驾驶舱状态：连接、会话事件流、审批、统计
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react';

import type { HistoryMessage, KernelEvent, PromptAccepted } from '../protocol';
import {
  clearConnection,
  loadConnection,
  loadSessionId,
  openGatewayEvents,
  rpcCall,
  saveConnection,
  saveSessionId,
  type CloseHandle,
  type ConnectionInfo,
  type LinkState,
} from '../transport/client';

// ---------- 数据模型 ----------

export type StreamItem =
  | { id: string; type: 'user'; text: string }
  | { id: string; type: 'text'; chunks: string[]; done: boolean }
  | {
      id: string;
      type: 'tool';
      callId: string;
      tool: string;
      argsPreview: string;
      running: boolean;
      ok: boolean | null;
      resultPreview: string | null;
      durationMs: number | null;
    }
  | { id: string; type: 'status'; text: string }
  | { id: string; type: 'memory'; memoryId: number; memType: string; summary: string }
  | { id: string; type: 'error'; message: string };

export interface ApprovalItem {
  callId: string;
  tool: string;
  argsPreview: string;
  reason: string;
  ts: number;
}

export interface Stats {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  lastDurationMs: number | null;
}

export interface CockpitState {
  conn: ConnectionInfo | null;
  linkState: LinkState | null;
  sessionId: string | null;
  stream: StreamItem[];
  approvals: ApprovalItem[];
  running: boolean;
  statusText: string | null;
  stats: Stats;
  memoryPulse: number; // 记忆落库徽标脉冲计数
  fatalError: string | null;
}

const initialState: CockpitState = {
  conn: null,
  linkState: null,
  sessionId: null,
  stream: [],
  approvals: [],
  running: false,
  statusText: null,
  stats: { inputTokens: 0, outputTokens: 0, costUsd: 0, lastDurationMs: null },
  memoryPulse: 0,
  fatalError: null,
};

let seq = 0;
function uid(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

// ---------- Reducer ----------

type Action =
  | { type: 'conn/set'; conn: ConnectionInfo | null }
  | { type: 'link'; linkState: LinkState }
  | { type: 'session/set'; sessionId: string }
  | { type: 'event'; ev: KernelEvent }
  | { type: 'history/load'; messages: HistoryMessage[] }
  | { type: 'user/push'; text: string }
  | { type: 'running/set'; running: boolean }
  | { type: 'approval/remove'; callId: string }
  | { type: 'stream/clear' }
  | { type: 'fatal'; message: string };

function applyEvent(state: CockpitState, ev: KernelEvent): CockpitState {
  switch (ev.kind) {
    case 'status':
      return { ...state, statusText: ev.text || null };

    case 'turn_start':
      return { ...state, running: true, statusText: null };

    case 'assistant_delta': {
      const stream = state.stream.slice();
      const last = stream[stream.length - 1];
      if (last && last.type === 'text' && !last.done) {
        stream[stream.length - 1] = { ...last, chunks: [...last.chunks, ev.text] };
      } else {
        stream.push({ id: uid('t'), type: 'text', chunks: [ev.text], done: false });
      }
      return { ...state, stream };
    }

    case 'assistant_message': {
      const stream = state.stream.slice();
      const last = stream[stream.length - 1];
      if (last && last.type === 'text' && !last.done) {
        stream[stream.length - 1] = { ...last, chunks: [ev.text], done: true };
      } else {
        stream.push({ id: uid('t'), type: 'text', chunks: [ev.text], done: true });
      }
      return { ...state, stream };
    }

    case 'tool_call_start':
      return {
        ...state,
        stream: [
          ...state.stream,
          {
            id: uid('k'),
            type: 'tool',
            callId: ev.call_id,
            tool: ev.tool,
            argsPreview: ev.args_preview,
            running: true,
            ok: null,
            resultPreview: null,
            durationMs: null,
          },
        ],
      };

    case 'tool_call_end':
      return {
        ...state,
        stream: state.stream.map((item) =>
          item.type === 'tool' && item.callId === ev.call_id
            ? {
                ...item,
                running: false,
                ok: ev.ok,
                resultPreview: ev.result_preview,
                durationMs: ev.duration_ms,
              }
            : item,
        ),
      };

    case 'approval_request':
      return {
        ...state,
        approvals: [
          ...state.approvals.filter((a) => a.callId !== ev.call_id),
          {
            callId: ev.call_id,
            tool: ev.tool,
            argsPreview: ev.args_preview,
            reason: ev.reason,
            ts: Date.now(),
          },
        ],
      };

    case 'memory_written':
      return {
        ...state,
        memoryPulse: state.memoryPulse + 1,
        stream: [
          ...state.stream,
          {
            id: uid('m'),
            type: 'memory',
            memoryId: ev.id,
            memType: ev.type,
            summary: ev.summary,
          },
        ],
      };

    case 'turn_end':
      return {
        ...state,
        running: false,
        statusText: null,
        stats: {
          inputTokens: state.stats.inputTokens + ev.usage.input_tokens,
          outputTokens: state.stats.outputTokens + ev.usage.output_tokens,
          costUsd: state.stats.costUsd + ev.cost_usd,
          lastDurationMs: ev.duration_ms,
        },
      };

    case 'error':
      return {
        ...state,
        running: false,
        statusText: null,
        stream: [...state.stream, { id: uid('e'), type: 'error', message: ev.message }],
      };

    default:
      return state;
  }
}

function reducer(state: CockpitState, action: Action): CockpitState {
  switch (action.type) {
    case 'conn/set':
      return { ...state, conn: action.conn, fatalError: null };
    case 'link':
      return { ...state, linkState: action.linkState };
    case 'session/set':
      return { ...state, sessionId: action.sessionId };
    case 'event':
      return applyEvent(state, action.ev);
    case 'history/load':
      return {
        ...state,
        stream: action.messages.map((m) => historyToItem(m)),
      };
    case 'user/push':
      return { ...state, stream: [...state.stream, { id: uid('u'), type: 'user', text: action.text }] };
    case 'running/set':
      return { ...state, running: action.running };
    case 'approval/remove':
      return { ...state, approvals: state.approvals.filter((a) => a.callId !== action.callId) };
    case 'stream/clear':
      return { ...state, stream: [], stats: initialState.stats };
    case 'fatal':
      return { ...state, fatalError: action.message };
    default:
      return state;
  }
}

function historyToItem(m: HistoryMessage): StreamItem {
  if (m.role === 'user') return { id: uid('u'), type: 'user', text: m.content };
  if (m.role === 'assistant') return { id: uid('t'), type: 'text', chunks: [m.content], done: true };
  return { id: uid('s'), type: 'status', text: `工具输出：${m.content.slice(0, 200)}` };
}

// ---------- Context ----------

export interface CockpitApi {
  state: CockpitState;
  connect: (conn: ConnectionInfo) => Promise<void>;
  forgetPairing: () => Promise<void>;
  newSession: () => Promise<void>;
  sendPrompt: (text: string) => Promise<void>;
  interrupt: () => Promise<void>;
  respondApproval: (callId: string, approved: boolean, note?: string) => Promise<void>;
}

const CockpitContext = createContext<CockpitApi | null>(null);

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function CockpitProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, initialState);
  const linkRef = useRef<CloseHandle | null>(null);
  const connRef = useRef<ConnectionInfo | null>(null);
  const sessionRef = useRef<string | null>(null);
  connRef.current = state.conn;
  sessionRef.current = state.sessionId;

  const attachGateway = useCallback((conn: ConnectionInfo) => {
    linkRef.current?.close();
    linkRef.current = openGatewayEvents(conn, {
      onLinkState: (linkState) => dispatch({ type: 'link', linkState }),
      onEvent: (ev) => {
        // status/error 不带会话归属；其余只处理当前会话
        if (ev.kind === 'status' || ev.kind === 'error') {
          dispatch({ type: 'event', ev });
          return;
        }
        const sid = sessionRef.current;
        if (sid && ev.session_id && ev.session_id !== sid) return;
        dispatch({ type: 'event', ev });
      },
    });
  }, []);

  const setupSession = useCallback(async (conn: ConnectionInfo): Promise<void> => {
    const stored = await loadSessionId();
    if (stored) {
      try {
        const history = await rpcCall<{ messages: HistoryMessage[] }>(conn, 'session/history', {
          session_id: stored,
          limit: 50,
        });
        dispatch({ type: 'session/set', sessionId: stored });
        dispatch({ type: 'history/load', messages: history.messages ?? [] });
        return;
      } catch {
        // 旧会话失效则新建
      }
    }
    const created = await rpcCall<{ session_id: string }>(conn, 'session/new', {});
    await saveSessionId(created.session_id);
    dispatch({ type: 'session/set', sessionId: created.session_id });
  }, []);

  const connect = useCallback(
    async (conn: ConnectionInfo): Promise<void> => {
      dispatch({ type: 'conn/set', conn });
      attachGateway(conn);
      await saveConnection(conn);
      try {
        await setupSession(conn);
      } catch (e) {
        dispatch({ type: 'fatal', message: `连接网关失败：${errMsg(e)}` });
        throw e;
      }
    },
    [attachGateway, setupSession],
  );

  const forgetPairing = useCallback(async (): Promise<void> => {
    linkRef.current?.close();
    linkRef.current = null;
    await clearConnection();
    dispatch({ type: 'conn/set', conn: null });
    dispatch({ type: 'stream/clear' });
    dispatch({ type: 'session/set', sessionId: '' });
    sessionRef.current = null;
  }, []);

  const newSession = useCallback(async (): Promise<void> => {
    const conn = connRef.current;
    if (!conn) return;
    try {
      const created = await rpcCall<{ session_id: string }>(conn, 'session/new', {});
      await saveSessionId(created.session_id);
      sessionRef.current = created.session_id;
      dispatch({ type: 'session/set', sessionId: created.session_id });
      dispatch({ type: 'stream/clear' });
    } catch (e) {
      dispatch({ type: 'event', ev: { kind: 'error', session_id: '', message: errMsg(e) } });
    }
  }, []);

  const sendPrompt = useCallback(async (text: string): Promise<void> => {
    const conn = connRef.current;
    const sid = sessionRef.current;
    const trimmed = text.trim();
    if (!conn || !sid || !trimmed) return;
    dispatch({ type: 'user/push', text: trimmed });
    dispatch({ type: 'running/set', running: true });
    try {
      // 契约：session/prompt 立即返回 {accepted:true, turn_id}，终态经事件流 turn_end/error
      const res = await rpcCall<PromptAccepted>(conn, 'session/prompt', {
        session_id: sid,
        text: trimmed,
      });
      if (res && res.accepted !== true && res.status) {
        // 同步返回（非网关模式兜底）：直接收尾
        dispatch({ type: 'running/set', running: false });
        dispatch({
          type: 'event',
          ev: {
            kind: 'turn_end',
            session_id: sid,
            turn_id: res.turn_id ?? '',
            usage: res.usage ?? { input_tokens: 0, output_tokens: 0 },
            cost_usd: res.cost_usd ?? 0,
            duration_ms: 0,
          },
        });
      }
    } catch (e) {
      dispatch({ type: 'running/set', running: false });
      dispatch({ type: 'event', ev: { kind: 'error', session_id: sid, message: errMsg(e) } });
    }
  }, []);

  const interrupt = useCallback(async (): Promise<void> => {
    const conn = connRef.current;
    const sid = sessionRef.current;
    if (!conn || !sid) return;
    try {
      await rpcCall<{ ok: boolean }>(conn, 'session/interrupt', { session_id: sid });
    } catch (e) {
      dispatch({ type: 'event', ev: { kind: 'error', session_id: sid, message: `中断失败：${errMsg(e)}` } });
    }
  }, []);

  const respondApproval = useCallback(
    async (callId: string, approved: boolean, note?: string): Promise<void> => {
      const conn = connRef.current;
      if (!conn) return;
      try {
        await rpcCall<{ ok: boolean }>(conn, 'approval/respond', {
          call_id: callId,
          approved,
          ...(note && note.trim() ? { note: note.trim() } : {}),
        });
      } catch (e) {
        dispatch({ type: 'event', ev: { kind: 'error', session_id: '', message: `审批失败：${errMsg(e)}` } });
        return;
      }
      dispatch({ type: 'approval/remove', callId });
    },
    [],
  );

  // 启动：恢复已保存的连接
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const conn = await loadConnection();
      if (cancelled || !conn) return;
      try {
        await connect(conn);
      } catch {
        /* fatal 已记录 */
      }
    })();
    return () => {
      cancelled = true;
      linkRef.current?.close();
      linkRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const api = useMemo<CockpitApi>(
    () => ({ state, connect, forgetPairing, newSession, sendPrompt, interrupt, respondApproval }),
    [state, connect, forgetPairing, newSession, sendPrompt, interrupt, respondApproval],
  );

  return <CockpitContext.Provider value={api}>{children}</CockpitContext.Provider>;
}

export function useCockpit(): CockpitApi {
  const ctx = useContext(CockpitContext);
  if (!ctx) throw new Error('useCockpit 必须在 CockpitProvider 内使用');
  return ctx;
}
