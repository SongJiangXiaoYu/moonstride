/**
 * HTTP transport mapping (rpc-protocol.md v0.2):
 *   POST /rpc   — single JSON-RPC 2.0 request → single response.
 *                 session/prompt returns {accepted, turn_id} immediately;
 *                 turn_end/error events are the terminal signals for a turn.
 *   GET  /events — SSE (`event: rpc`, `data: <JSON-RPC notification>`), 15s heartbeats.
 *   POST /pair  — {code} → {token, port} (6-digit pairing code).
 * Auth: `Authorization: Bearer <token… `/pair).
 *
 * The event stream is opened through a pluggable `StreamAdapter` so React
 * Native can inject an XHR-based streaming implementation. The default
 * `FetchSseAdapter` uses fetch + ReadableStream (EventSource cannot send an
 * Authorization header, so it is provided as an opt-in fallback that passes
 * the token as a query parameter instead).
 */

import type {
  KernelEvent,
  MethodName,
  MethodParams,
  MethodResult,
  SessionPromptParams,
  SessionPromptResult,
} from './types.js';
import { parseEvent } from './types.js';

/* ------------------------------------------------------------------ */
/* Pluggable event-stream transport                                    */
/* ------------------------------------------------------------------ */

export interface StreamOpenOptions {
  url: string;
  headers: Record<string, string>;
  onOpen?: () => void;
  onMessage: (data: string) => void;
  onError: (err: unknown) => void;
}

export interface StreamHandle {
  close(): void;
}

export interface StreamAdapter {
  open(opts: StreamOpenOptions): StreamHandle;
}

function parseSseFrames(buffer: string): { messages: string[]; rest: string } {
  const messages: string[] = [];
  let rest = buffer.replace(/\r\n/g, '\n');
  let idx: number;
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    const frame = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    if (dataLines.length > 0) messages.push(dataLines.join('\n'));
  }
  return { messages, rest };
}

/** Default browser/RN adapter: fetch + ReadableStream SSE parsing with Bearer auth. */
export class FetchSseAdapter implements StreamAdapter {
  open(opts: StreamOpenOptions): StreamHandle {
    const controller = new AbortController();
    let closed = false;
    void (async () => {
      try {
        const res = await fetch(opts.url, {
          headers: { Accept: 'text/event-stream', ...opts.headers },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`SSE stream failed: HTTP ${res.status}`);
        if (!res.body) throw new Error('SSE stream has no body');
        opts.onOpen?.();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (closed) break;
          buf += decoder.decode(value, { stream: true });
          const { messages, rest } = parseSseFrames(buf);
          buf = rest;
          for (const m of messages) opts.onMessage(m);
        }
        if (!closed) opts.onError(new Error('SSE stream ended'));
      } catch (err) {
        if (!closed) opts.onError(err);
      }
    })();
    return {
      close() {
        closed = true;
        controller.abort();
      },
    };
  }
}

/**
 * EventSource-based fallback (no custom headers possible → token is appended
 * as a `token` query parameter for gateways that accept it).
 */
export class EventSourceAdapter implements StreamAdapter {
  open(opts: StreamOpenOptions): StreamHandle {
    const auth = opts.headers['Authorization'];
    let url = opts.url;
    if (auth && auth.startsWith('Bearer ')) {
      url += (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(auth.slice(7));
    }
    const es = new EventSource(url);
    es.onopen = () => opts.onOpen?.();
    es.onmessage = (ev: MessageEvent<string>) => opts.onMessage(ev.data);
    es.onerror = () => opts.onError(new Error('EventSource error'));
    return {
      close() {
        es.close();
      },
    };
  }
}

/* ------------------------------------------------------------------ */
/* Event hub: subscription + client-side replay buffer                  */
/* ------------------------------------------------------------------ */

export interface SubscribeOptions {
  /** Replay buffered events (default true) when subscribing late. */
  replay?: boolean;
}

export class EventHub {
  private handlers = new Set<(e: KernelEvent) => void>();
  private buffer: KernelEvent[] = [];
  private recentKeys = new Set<string>();

  constructor(private capacity = 200) {}

  /** Push an event; exact duplicates (reconnect replay) are dropped. */
  push(e: KernelEvent): boolean {
    const key = JSON.stringify(e);
    if (this.recentKeys.has(key)) return false;
    this.buffer.push(e);
    this.recentKeys.add(key);
    while (this.buffer.length > this.capacity) {
      const dropped = this.buffer.shift();
      if (dropped) this.recentKeys.delete(JSON.stringify(dropped));
    }
    for (const h of this.handlers) {
      try {
        h(e);
      } catch {
        /* handler errors must not break the stream */
      }
    }
    return true;
  }

  subscribe(handler: (e: KernelEvent) => void, opts?: SubscribeOptions): () => void {
    if (opts?.replay !== false) {
      for (const e of [...this.buffer]) {
        try {
          handler(e);
        } catch {
          /* ignore */
        }
      }
    }
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  /** All buffered events (replay buffer inspection). */
  snapshot(): KernelEvent[] {
    return [...this.buffer];
  }
}

/* ------------------------------------------------------------------ */
/* RpcClient interface                                                 */
/* ------------------------------------------------------------------ */

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface CallOptions {
  /** Per-request timeout in ms (default 30_000). */
  timeoutMs?: number;
}

export interface RpcClient {
  call<M extends MethodName>(method: M, params: MethodParams<M>, opts?: CallOptions): Promise<MethodResult<M>>;
  callRaw(method: string, params?: Record<string, unknown>, opts?: CallOptions): Promise<unknown>;
  subscribe(handler: (e: KernelEvent) => void, opts?: SubscribeOptions): () => void;
  connect(): Promise<void>;
  disconnect(): void;
  readonly state: ConnectionState;
  onStateChange(cb: (s: ConnectionState) => void): () => void;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export interface ReconnectPolicy {
  initialDelayMs: number;
  maxDelayMs: number;
  factor: number;
  jitter: number; // 0..1
}

export const DEFAULT_RECONNECT: ReconnectPolicy = {
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  factor: 2,
  jitter: 0.2,
};

/* ------------------------------------------------------------------ */
/* HttpRpc                                                             */
/* ------------------------------------------------------------------ */

export interface HttpRpcOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
  adapter?: StreamAdapter;
  requestTimeoutMs?: number;
  reconnect?: Partial<ReconnectPolicy>;
  eventBufferSize?: number;
  /** SSE endpoint accepts ?session_id= filtering; optional. */
  eventSessionFilter?: string;
}

export class HttpRpc implements RpcClient {
  readonly baseUrl: string;
  private token: string;
  private fetchImpl: typeof fetch;
  private adapter: StreamAdapter;
  private requestTimeoutMs: number;
  private policy: ReconnectPolicy;
  private hub: EventHub;
  private sessionFilter?: string;

  private nextId = 1;
  private handle: StreamHandle | null = null;
  private stateValue: ConnectionState = 'idle';
  private stateHandlers = new Set<(s: ConnectionState) => void>();
  private manualClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private connectWaiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

  constructor(opts: HttpRpcOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token ?? '';
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.adapter = opts.adapter ?? new FetchSseAdapter();
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
    this.policy = { ...DEFAULT_RECONNECT, ...opts.reconnect };
    this.hub = new EventHub(opts.eventBufferSize ?? 200);
    this.sessionFilter = opts.eventSessionFilter;
  }

  get state(): ConnectionState {
    return this.stateValue;
  }

  setToken(token: string): void {
    this.token = token;
  }

  getToken(): string {
    return this.token;
  }

  onStateChange(cb: (s: ConnectionState) => void): () => void {
    this.stateHandlers.add(cb);
    return () => this.stateHandlers.delete(cb);
  }

  private setState(s: ConnectionState): void {
    if (this.stateValue === s) return;
    this.stateValue = s;
    for (const cb of this.stateHandlers) {
      try {
        cb(s);
      } catch {
        /* ignore */
      }
    }
  }

  /* ---------------- requests ---------------- */

  async call<M extends MethodName>(
    method: M,
    params: MethodParams<M>,
    opts?: CallOptions,
  ): Promise<MethodResult<M>> {
    return (await this.callRaw(method, params as Record<string, unknown>, opts)) as MethodResult<M>;
  }

  async callRaw(method: string, params: Record<string, unknown> = {}, opts?: CallOptions): Promise<unknown> {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const controller = new AbortController();
    const timeoutMs = opts?.timeoutMs ?? this.requestTimeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // 网络层偶发断连（keep-alive 复用竞态等）自动重试一次；鉴权/RPC 错误不重试。
      let res: Response | null = null;
      for (let attempt = 0; attempt < 2 && !res; attempt += 1) {
        try {
          res = await this.fetchImpl(`${this.baseUrl}/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
            },
            body,
            signal: controller.signal,
          });
        } catch (netErr) {
          if (attempt === 0 && netErr instanceof Error && netErr.name !== 'AbortError') {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          throw netErr;
        }
      }
      if (!res) throw new RpcError('no response', -32002);
      if (res.status === 401) throw new RpcError('unauthorized', -32001);
      if (!res.ok) throw new RpcError(`HTTP ${res.status}`, -32002);
      const json = (await res.json()) as Record<string, unknown>;
      if (json && typeof json === 'object' && 'error' in json && json.error) {
        const err = json.error as { code?: number; message?: string; data?: unknown };
        throw new RpcError(err.message ?? 'rpc error', err.code ?? -32000, err.data);
      }
      return json.result;
    } catch (err) {
      if (err instanceof RpcError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RpcError(`request timeout after ${timeoutMs}ms`, -32003);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Typed convenience wrappers (same contract as call()). */
  sessionPrompt(params: SessionPromptParams, opts?: CallOptions): Promise<SessionPromptResult> {
    return this.call('session/prompt', params, opts);
  }

  /* ---------------- event stream ---------------- */

  subscribe(handler: (e: KernelEvent) => void, opts?: SubscribeOptions): () => void {
    return this.hub.subscribe(handler, opts);
  }

  async connect(): Promise<void> {
    if (this.stateValue === 'open') return;
    this.manualClose = false;
    this.setState(this.stateValue === 'idle' ? 'connecting' : 'reconnecting');
    return new Promise<void>((resolve, reject) => {
      this.connectWaiters.push({ resolve, reject });
      this.openStream();
    });
  }

  private openStream(): void {
    this.handle?.close();
    const url =
      `${this.baseUrl}/events` +
      (this.sessionFilter ? `?session_id=${encodeURIComponent(this.sessionFilter)}` : '');
    this.handle = this.adapter.open({
      url,
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
      onOpen: () => {
        this.reconnectAttempt = 0;
        this.setState('open');
        for (const w of this.connectWaiters.splice(0)) w.resolve();
      },
      onMessage: (data) => {
        let payload: unknown;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        const ev = parseEvent(payload);
        if (ev) this.hub.push(ev);
      },
      onError: (err) => {
        if (this.manualClose) return;
        for (const w of this.connectWaiters.splice(0)) w.reject(err);
        this.scheduleReconnect();
      },
    });
  }

  private scheduleReconnect(): void {
    this.setState('reconnecting');
    if (this.reconnectTimer) return;
    const { initialDelayMs, maxDelayMs, factor, jitter } = this.policy;
    const base = Math.min(maxDelayMs, initialDelayMs * Math.pow(factor, this.reconnectAttempt));
    const delay = Math.round(base * (1 + (Math.random() * 2 - 1) * jitter));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose) this.openStream();
    }, delay);
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.handle?.close();
    this.handle = null;
    this.setState('closed');
    for (const w of this.connectWaiters.splice(0)) w.reject(new Error('disconnected'));
  }
}

/* ------------------------------------------------------------------ */
/* Pairing                                                             */
/* ------------------------------------------------------------------ */

export interface PairResponse {
  token: string;
  port: number;
}

export interface PairedClient {
  client: HttpRpc;
  token: string;
  port: number;
}

/**
 * POST /pair with the 6-digit code, then build and connect an authenticated
 * HttpRpc client against <host>:<returned port>.
 */
export async function pairAndConnect(
  url: string,
  code: string,
  opts?: Omit<HttpRpcOptions, 'baseUrl' | 'token'>,
): Promise<PairedClient> {
  const base = new URL(url.includes('://') ? url : `http://${url}`);
  const fetchImpl = opts?.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const res = await fetchImpl(`${base.origin}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw new RpcError(`pairing failed: HTTP ${res.status}`, -32010);
  const data = (await res.json()) as Partial<PairResponse>;
  if (!data.token || !data.port) throw new RpcError('pairing failed: bad response', -32011);
  const target = new URL(base.origin);
  target.port = String(data.port);
  const client = new HttpRpc({ ...opts, baseUrl: target.toString().replace(/\/+$/, ''), token: data.token });
  await client.connect();
  return { client, token: data.token, port: data.port };
}

/** Build the mobile deep link encoded into the pairing QR code. */
export function moonstrideLink(host: string, port: number, token: string): string {
  return `moonstride://${host}:${port}?token=${encodeURIComponent(token)}`;
}
