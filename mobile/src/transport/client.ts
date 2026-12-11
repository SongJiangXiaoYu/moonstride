// 网关客户端：POST /rpc、POST /pair、GET /events（对齐 docs/rpc-protocol.md 网络传输映射 v0.2）
import AsyncStorage from '@react-native-async-storage/async-storage';

import { toKernelEvent, type JsonRpcNotification, type JsonRpcResponse, type KernelEvent } from '../protocol';
import { openEventStream, type CloseHandle, type LinkState } from './sse';

export type { CloseHandle, LinkState };

export interface ConnectionInfo {
  host: string;
  port: number;
  baseUrl: string;
  token: string;
}

export class RpcError extends Error {
  code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

let reqId = 0;

/** 通用 JSON-RPC 调用：POST /rpc，同步返回单个响应对象。 */
export async function rpcCall<T>(
  conn: ConnectionInfo,
  method: string,
  params?: Record<string, unknown>,
): Promise<T> {
  const body = {
    jsonrpc: '2.0',
    id: ++reqId,
    method,
    params: params ?? {},
  };
  let res: Response;
  try {
    res = await fetch(`${conn.baseUrl}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${conn.token}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new RpcError(-32002, `无法连接网关 ${conn.baseUrl}（请确认同一 WiFi 且内核已启动）`);
  }
  if (res.status === 401) {
    throw new RpcError(-32001, '鉴权失败（401）：token 无效，请重新配对');
  }
  let json: JsonRpcResponse;
  try {
    json = (await res.json()) as JsonRpcResponse;
  } catch {
    throw new RpcError(-32002, `网关返回无效响应（HTTP ${res.status}）`);
  }
  if (json.error) {
    throw new RpcError(json.error.code, json.error.message);
  }
  return json.result as T;
}

/** 解析桌面端二维码：moonstride://<host>:<port>?token=<token> */
export function parseMoonstrideUri(uri: string): ConnectionInfo | null {
  const m = uri.trim().match(/^moonstride:\/\/([^:/?#]+):(\d+)\/?\?(.*)$/i);
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const token = new URLSearchParams(m[3]).get('token');
  if (!token) return null;
  return makeConnection(m[1], port, token);
}

export function makeConnection(host: string, port: number, token: string): ConnectionInfo {
  return { host, port, token, baseUrl: `http://${host}:${port}` };
}

/** 手动配对：POST /pair {code} → {token, port}（配对码 10 分钟有效、一次性）。 */
export async function pairWithCode(host: string, port: number, code: string): Promise<ConnectionInfo> {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) {
    throw new RpcError(-32003, '配对码应为 6 位数字');
  }
  if (!host.trim()) {
    throw new RpcError(-32003, '请填写 PC 的局域网地址');
  }
  let res: Response;
  try {
    res = await fetch(`http://${host.trim()}:${port}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: trimmed }),
    });
  } catch {
    throw new RpcError(-32002, `无法连接 ${host}:${port}（请确认同一 WiFi 且网关已启动）`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new RpcError(-32003, '配对码无效或已过期（10 分钟内一次性有效）');
  }
  if (!res.ok) {
    throw new RpcError(-32003, `配对失败（HTTP ${res.status}）`);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new RpcError(-32003, '配对响应不是合法 JSON');
  }
  const record = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const token = typeof record.token === 'string' ? record.token : '';
  if (!token) throw new RpcError(-32003, '配对响应缺少 token');
  const serverPort = typeof record.port === 'number' ? record.port : port;
  return makeConnection(host.trim(), serverPort, token);
}

export interface GatewayEventHandlers {
  onEvent: (ev: KernelEvent) => void;
  onLinkState?: (state: LinkState) => void;
}

/** 打开事件流 GET /events（SSE），解析并派发内核事件通知。 */
export function openGatewayEvents(conn: ConnectionInfo, handlers: GatewayEventHandlers): CloseHandle {
  return openEventStream(`${conn.baseUrl}/events`, conn.token, {
    onLinkState: handlers.onLinkState,
    onMessage: (data: string) => {
      let note: JsonRpcNotification;
      try {
        note = JSON.parse(data) as JsonRpcNotification;
      } catch {
        return; // 非法帧直接忽略
      }
      if (note.method !== 'event') return;
      const ev = toKernelEvent(note.params);
      if (ev) handlers.onEvent(ev);
    },
  });
}

// ---------- 连接持久化（AsyncStorage） ----------

const CONN_KEY = 'moonstride.connection.v1';
const SESSION_KEY = 'moonstride.session.v1';

export async function loadConnection(): Promise<ConnectionInfo | null> {
  try {
    const raw = await AsyncStorage.getItem(CONN_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw) as Record<string, unknown>;
    const host = typeof rec.host === 'string' ? rec.host : '';
    const port = typeof rec.port === 'number' ? rec.port : 0;
    const token = typeof rec.token === 'string' ? rec.token : '';
    if (!host || !port || !token) return null;
    return makeConnection(host, port, token);
  } catch {
    return null;
  }
}

export async function saveConnection(conn: ConnectionInfo): Promise<void> {
  await AsyncStorage.setItem(
    CONN_KEY,
    JSON.stringify({ host: conn.host, port: conn.port, token: conn.token }),
  );
}

export async function clearConnection(): Promise<void> {
  await AsyncStorage.multiRemove([CONN_KEY, SESSION_KEY]);
}

export async function loadSessionId(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export async function saveSessionId(sessionId: string): Promise<void> {
  await AsyncStorage.setItem(SESSION_KEY, sessionId);
}
