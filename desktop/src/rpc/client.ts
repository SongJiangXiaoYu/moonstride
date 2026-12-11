/**
 * RPC client wiring for the desktop UI:
 *   VITE_MOCK=1            → MockRpc (offline preview, no kernel needed)
 *   otherwise              → HttpRpc against VITE_MOONSTRIDE_URL with Bearer token
 */
import { HttpRpc, MockRpc, type ConnectionState, type RpcClient } from '@moonstride/shared';

export const IS_MOCK = import.meta.env.VITE_MOCK === '1';
export const BASE_URL = import.meta.env.VITE_MOONSTRIDE_URL || 'http://127.0.0.1:47820';
const TOKEN_KEY = 'moonstride.token';

export function loadToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? import.meta.env.VITE_MOONSTRIDE_TOKEN ?? '';
  } catch {
    return import.meta.env.VITE_MOONSTRIDE_TOKEN ?? '';
  }
}

export function saveToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable (should not happen in webview) */
  }
}

export interface RpcHandle {
  client: RpcClient;
  isMock: boolean;
  baseUrl: string;
}

export function createRpc(): RpcHandle {
  if (IS_MOCK) {
    return { client: new MockRpc(), isMock: true, baseUrl: 'mock://moonstride' };
  }
  return {
    client: new HttpRpc({ baseUrl: BASE_URL, token: loadToken() }),
    isMock: false,
    baseUrl: BASE_URL,
  };
}

export type { ConnectionState };
