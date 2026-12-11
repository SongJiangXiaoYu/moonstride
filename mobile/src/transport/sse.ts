// SSE 传输层：RN 的 fetch 不支持流式响应体，
// 用 XMLHttpRequest 的 onprogress 逐块读取 responseText，解析 `event: rpc\ndata: <JSON>\n\n` 帧。

export type LinkState = 'connecting' | 'open' | 'reconnecting';

export interface CloseHandle {
  close(): void;
}

/**
 * 纯函数：从缓冲区切出完整 SSE 帧的数据体（data: 行拼接），返回剩余未完成部分。
 * 忽略注释行（以 ':' 开头的心跳）与未知字段行。
 */
export function parseSseFrames(buffer: string): { messages: string[]; rest: string } {
  const messages: string[] = [];
  let rest = buffer;
  for (;;) {
    const m = rest.match(/\r?\n\r?\n/);
    if (!m || m.index === undefined) break;
    const frame = rest.slice(0, m.index);
    rest = rest.slice(m.index + m[0].length);
    const dataLines: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith(':')) continue; // 心跳注释
      if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    if (dataLines.length > 0) messages.push(dataLines.join('\n'));
  }
  return { messages, rest };
}

export interface EventStreamHandlers {
  onMessage: (data: string) => void;
  onLinkState?: (state: LinkState) => void;
}

/**
 * 打开 SSE 长连接（XHR 逐步读取），断线自动指数退避重连。
 * 返回句柄以关闭连接。
 */
export function openEventStream(
  url: string,
  token: string,
  handlers: EventStreamHandlers,
): CloseHandle {
  let closed = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active: XMLHttpRequest | null = null;

  const scheduleReconnect = (): void => {
    if (closed || timer !== null) return;
    const delay = Math.min(500 * Math.pow(2, attempts), 15000);
    attempts += 1;
    handlers.onLinkState?.('reconnecting');
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, delay);
  };

  const connect = (): void => {
    if (closed) return;
    handlers.onLinkState?.(attempts > 0 ? 'reconnecting' : 'connecting');
    const xhr = new XMLHttpRequest();
    active = xhr;
    xhr.open('GET', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept', 'text/event-stream');
    xhr.setRequestHeader('Cache-Control', 'no-cache');
    xhr.timeout = 0; // 长连接，不设超时

    let consumed = 0;
    let buffer = '';

    xhr.onprogress = (): void => {
      const text = xhr.responseText;
      if (text.length <= consumed) return;
      buffer += text.slice(consumed);
      consumed = text.length;
      const { messages, rest } = parseSseFrames(buffer);
      buffer = rest;
      for (const msg of messages) {
        if (!closed) handlers.onMessage(msg);
      }
    };

    xhr.onreadystatechange = (): void => {
      if (xhr.readyState !== 2) return; // HEADERS_RECEIVED
      if (xhr.status === 200) {
        attempts = 0;
        handlers.onLinkState?.('open');
      }
    };

    xhr.onloadend = (): void => {
      if (closed) return;
      // 连接被服务端关闭或出错：进入重连
      scheduleReconnect();
    };

    try {
      xhr.send();
    } catch {
      scheduleReconnect();
    }
  };

  connect();

  return {
    close(): void {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (active) {
        try {
          active.abort();
        } catch {
          /* noop */
        }
        active = null;
      }
    },
  };
}
