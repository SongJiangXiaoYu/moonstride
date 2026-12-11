/**
 * rpc.ts — JSON-RPC 2.0 over NDJSON（stdin/stdout）内核客户端。
 *
 * - 按行缓冲 stdout，每行一个 JSON 对象
 * - request(method, params) -> Promise（自增 id）
 * - onEvent(cb) 订阅内核推送的 `event` 通知
 * - stderr 仅调试日志（内存环形缓冲；MOONSTRIDE_UI_DEBUG=<path> 时同时落盘）
 * - 未知字段/未知 kind 由上层忽略（本层原样透传 kind 为字符串的事件）
 */
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import fs from 'node:fs';

export type RpcEvent = {kind: string; [key: string]: unknown};

export type EventHandler = (event: RpcEvent) => void;

export interface RpcClient {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onEvent(handler: EventHandler): void;
  close(): void;
}

export class RpcError extends Error {
  code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

const DEBUG_RING_LIMIT = 500;

export class KernelRpc implements RpcClient {
  readonly child: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private handlers = new Set<EventHandler>();
  private debugRing: string[] = [];
  private debugStream: fs.WriteStream | null = null;
  private closed = false;

  constructor(command: string, args: string[], cwd: string) {
    this.child = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;

    const debugPath = process.env.MOONSTRIDE_UI_DEBUG;
    if (debugPath) {
      try {
        this.debugStream = fs.createWriteStream(debugPath, {flags: 'a'});
      } catch {
        this.debugStream = null;
      }
    }

    const stdout = createInterface({input: this.child.stdout});
    stdout.on('line', (line) => this.handleLine(line));

    const stderr = createInterface({input: this.child.stderr});
    stderr.on('line', (line) => this.debug(`[kernel:stderr] ${line}`));

    this.child.on('error', (err) => this.debug(`[kernel] spawn error: ${String(err)}`));
    this.child.on('exit', (code) => {
      this.debug(`[kernel] exited with code ${String(code)}`);
      for (const [, p] of this.pending) {
        p.reject(new RpcError(`kernel exited (code ${String(code)})`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.closed) {
        reject(new RpcError('rpc client closed'));
        return;
      }
      const id = ++this.nextId;
      this.pending.set(id, {resolve, reject});
      const payload = JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n';
      this.child.stdin.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(new RpcError(`stdin write failed: ${String(err)}`));
        }
      });
    });
  }

  onEvent(handler: EventHandler): void {
    this.handlers.add(handler);
  }

  /** stderr 调试日志（环形缓冲） */
  getDebugLog(): string[] {
    return [...this.debugRing];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.stdin.end();
    } catch {
      /* ignore */
    }
    try {
      this.child.kill();
    } catch {
      /* ignore */
    }
    if (this.debugStream) {
      try {
        this.debugStream.end();
      } catch {
        /* ignore */
      }
      this.debugStream = null;
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      this.debug(`[rpc] non-JSON line ignored: ${trimmed.slice(0, 120)}`);
      return;
    }
    const obj = msg as Record<string, unknown> | null;
    if (!obj || typeof obj !== 'object') return;

    // 事件通知：{"jsonrpc":"2.0","method":"event","params":{kind:...}}
    if (obj.method === 'event') {
      const params = obj.params as Record<string, unknown> | undefined;
      if (params && typeof params.kind === 'string') {
        const ev = params as RpcEvent;
        for (const handler of this.handlers) {
          try {
            handler(ev);
          } catch (err) {
            this.debug(`[rpc] event handler error: ${String(err)}`);
          }
        }
      }
      return;
    }

    // 响应
    if (typeof obj.id === 'number') {
      const pending = this.pending.get(obj.id);
      if (!pending) return;
      this.pending.delete(obj.id);
      const error = obj.error as {message?: unknown; code?: unknown} | undefined;
      if (error) {
        pending.reject(
          new RpcError(String(error.message ?? 'rpc error'), typeof error.code === 'number' ? error.code : undefined),
        );
      } else {
        pending.resolve(obj.result ?? {});
      }
    }
  }

  private debug(line: string): void {
    this.debugRing.push(line);
    if (this.debugRing.length > DEBUG_RING_LIMIT) {
      this.debugRing.splice(0, this.debugRing.length - DEBUG_RING_LIMIT);
    }
    if (this.debugStream) {
      try {
        this.debugStream.write(line + '\n');
      } catch {
        /* ignore */
      }
    }
  }
}
