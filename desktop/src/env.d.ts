/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Kernel gateway base URL (default http://127.0.0.1:47820). */
  readonly VITE_MOONSTRIDE_URL?: string;
  /** Set to "1" to use @moonstride/shared MockRpc for offline preview. */
  readonly VITE_MOCK?: string;
  /** Optional bearer token (otherwise read from localStorage "moonstride.token"). */
  readonly VITE_MOONSTRIDE_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.gif' {
  const src: string;
  export default src;
}
