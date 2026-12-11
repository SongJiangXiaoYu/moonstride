/**
 * App state: sessions, streaming chat items, events, config, memory, skills,
 * evolution, approvals, appearance, connection.
 * All kernel events flow through here (see rpc-protocol.md event table).
 * 新契约方法（skills/get、skills/set_enabled、evolution/list）在 mock / 旧内核下
 * 可能不存在——所有调用都必须优雅降级（空态 + 提示，不许白屏或崩溃）。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  isKind,
  type ConnectionState,
  type EvolutionEvent,
  type HealthResult,
  type KernelConfig,
  type KernelEvent,
  type MemoryItem,
  type MemoryType,
  type SessionSummary,
  type SkillDetail,
  type SkillInfo,
  type TokenUsage,
  type TraceEvent,
  pairAndConnect,
} from '@moonstride/shared';
import { createRpc, saveToken, loadToken, type RpcHandle } from '../rpc/client';

/* ---------------- chat item model ---------------- */

export interface ToolCardData {
  call_id: string;
  tool: string;
  args_preview: string;
  status: 'running' | 'ok' | 'failed';
  result_preview: string;
  duration_ms: number | null;
  expanded: boolean;
}

export interface MemoryBadgeData {
  key: string;
  memId: number;
  type: string;
  summary: string;
}

export interface PlanStepData {
  text: string;
  done: boolean;
}

export interface PlanCardData {
  key: string;
  turnId: string;
  steps: PlanStepData[];
  collapsed: boolean;
}

export interface SkillBadgeData {
  key: string;
  skillId: string;
  skillName: string;
  turnId: string;
}

export type ChatItem =
  | { id: string; kind: 'user'; text: string; ts: number }
  | { id: string; kind: 'status'; text: string; ts: number }
  | { id: string; kind: 'assistant'; text: string; streaming: boolean; ts: number }
  | { id: string; kind: 'tool'; card: ToolCardData; ts: number }
  | { id: string; kind: 'badge'; badge: MemoryBadgeData; ts: number }
  | { id: string; kind: 'plan'; plan: PlanCardData; ts: number }
  | { id: string; kind: 'skill'; skill: SkillBadgeData; ts: number }
  | { id: string; kind: 'error'; message: string; ts: number };

export type ApprovalRisk = 'dangerous' | 'elevated' | 'normal';

export interface ApprovalState {
  call_id: string;
  tool: string;
  args_preview: string;
  reason: string;
  session_id: string;
  ts: number;
  risk: ApprovalRisk;
}

export type ApprovalDecision = 'once' | 'always' | 'deny';

export interface TurnStats {
  usage: TokenUsage | null;
  costUsd: number | null;
  durationMs: number | null;
  turnId: string | null;
}

export type ViewName =
  | 'home'
  | 'console'
  | 'chat'
  | 'groups'
  | 'agents'
  | 'skills'
  | 'schedule'
  | 'runs'
  | 'remote'
  | 'memory'
  | 'settings'
  | 'user';

/** 圆桌小组（契约 groups/*，内核并行开发中；调用失败优雅降级空态）。 */
export interface GroupInfo {
  id: string;
  name: string;
  session_ids: string[];
  created_at: string;
}

/**
 * 已归档会话（客户端持久层：契约无 session/delete，内核会话保留）。
 * 归档 = 从侧栏/首页/控制台活跃列表移出，可恢复/删除。
 */
export interface ArchivedSession {
  session_id: string;
  title: string;
  archived_at: string;
}

/** 每会话运行元数据（控制台驾驶舱用；由 turn_start / turn_end 事件增量维护）。 */
export interface SessionRunMeta {
  /** 最近一次 send / turn_start 的时间戳（ms），用于运行时长 */
  startedAt: number | null;
  /** 会话累计费用（USD，UI 按线框图以 ¥ 展示） */
  costUsd: number;
  /** 会话累计工具时长（ms） */
  durationMs: number;
  /** 完成的轮数（turn_end 次数） */
  turns: number;
  /** 累计 token 用量 */
  tokens: TokenUsage;
  /** 已提交、等待 turn_start 的 pending turn（队列区） */
  queued: boolean;
}

const EMPTY_RUN_META: SessionRunMeta = {
  startedAt: null,
  costUsd: 0,
  durationMs: 0,
  turns: 0,
  tokens: { input_tokens: 0, output_tokens: 0 },
  queued: false,
};

export interface AppearancePrefs {
  /** 0.9 – 1.2，运行时缩放字号（不动 theme.ts token 本体） */
  fontScale: number;
  density: 'compact' | 'cozy';
  motion: boolean;
}

export const DEFAULT_APPEARANCE: AppearancePrefs = { fontScale: 1, density: 'cozy', motion: true };

const APPEARANCE_KEY = 'moonstride.appearance';

function loadAppearance(): AppearancePrefs {
  try {
    const raw = localStorage.getItem(APPEARANCE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<AppearancePrefs>;
    return {
      fontScale:
        typeof parsed.fontScale === 'number' && parsed.fontScale >= 0.9 && parsed.fontScale <= 1.2 ? parsed.fontScale : 1,
      density: parsed.density === 'compact' ? 'compact' : 'cozy',
      motion: parsed.motion !== false,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

let uid = 0;
const nextId = () => `item-${++uid}-${Date.now()}`;

const EMPTY_STATS: TurnStats = { usage: null, costUsd: null, durationMs: null, turnId: null };

/** 风险标注：按工具名 + 参数内容判定 dangerous / elevated / normal。 */
export function assessRisk(tool: string, argsPreview: string): ApprovalRisk {
  const hay = `${tool} ${argsPreview}`.toLowerCase();
  const dangerous = [
    'rm -rf', 'rm -fr', 'del /f', 'format ', 'mkfs', 'sudo ', 'reg add', 'registry',
    'shutdown', 'taskkill', 'chmod 777', 'drop table', 'truncate ',
  ];
  const elevated = [
    'rm ', 'delete', 'remove', 'unlink', 'write', 'edit', 'overwrite', 'move ', 'mv ',
    'kill', 'install', 'exec', 'spawn', 'curl ', 'wget ', 'http://', 'https://', 'force',
  ];
  if (dangerous.some((k) => hay.includes(k))) return 'dangerous';
  if (tool === 'run_command' || tool === 'shell' || tool === 'exec' || elevated.some((k) => hay.includes(k))) return 'elevated';
  return 'normal';
}

/* ---------------- context shape ---------------- */

export interface AppState {
  view: ViewName;
  setView: (v: ViewName) => void;

  connection: ConnectionState;
  isMock: boolean;
  baseUrl: string;

  sessions: SessionSummary[];
  activeSessionId: string | null;
  selectSession: (id: string) => void;
  newSession: () => Promise<void>;
  renameSession: (id: string, title: string) => void;
  deleteSession: (id: string) => void;
  archiveSession: (id: string) => void;
  pinSession: (id: string) => void;
  exportSession: (id: string, title: string) => void;
  clearSessionMessages: (id: string) => void;
  branchSession: (id: string, title: string) => void;
  archivedIds: string[];

  items: ChatItem[];
  running: boolean;
  send: (text: string) => Promise<void>;
  interrupt: () => Promise<void>;

  /** 驾驶舱扩展（薄封装，仅暴露既有内部状态）：跨会话转录与运行状态 */
  itemsBySession: Record<string, ChatItem[]>;
  runningBySession: Record<string, boolean>;
  sessionMeta: Record<string, SessionRunMeta>;
  /** 建会话 + 发消息一步完成（控制台命令栏 run「任务」；opts.navigate 时进入任务页） */
  runTask: (text: string, opts?: { navigate?: boolean }) => Promise<void>;
  /** 对指定会话发中断（控制台 pause / kill） */
  interruptSession: (sessionId: string) => Promise<void>;
  /** 圆桌小组（groups/* 契约；不支持时优雅降级：groups 为空 + groupsError 提示） */
  groups: GroupInfo[];
  groupsError: string | null;
  loadGroups: () => Promise<void>;
  createGroup: (name: string, sessionIds: string[]) => Promise<GroupInfo | null>;
  updateGroup: (id: string, patch: { name?: string; session_ids?: string[] }) => Promise<GroupInfo | null>;
  deleteGroup: (id: string) => Promise<boolean>;
  /** 对小组发任务（圆桌执行，按序跑）→ 返回 turn_ids；不支持时 null */
  roundtable: (groupId: string, task: string) => Promise<string[] | null>;
  /** 归档恢复（archivedIds 的逆操作；恢复后回到活跃会话列表） */
  unarchiveSession: (id: string) => void;
  /** 设置目的地跳转（如「配置模型」→ 用量与模型） */
  settingsJump: string | null;
  setSettingsJump: (target: string | null) => void;
  /** 通用 RPC 透传（薄封装；方法未实现时返回错误 envelope，永不抛出） */
  rpcCall: (method: string, params?: Record<string, unknown>) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
  /** trace/list 时间线（运行记录页 / 今日统计聚合） */
  tracesBySession: Record<string, TraceEvent[]>;
  loadTraces: (sessionId: string) => Promise<void>;
  /** 审批中心浮层开关（StatusBar 徽标 / 控制台入口打开；内联审批不依赖它） */
  approvalCenterOpen: boolean;
  setApprovalCenterOpen: (open: boolean) => void;
  toggleToolCard: (callId: string) => void;
  togglePlan: (itemId: string) => void;
  togglePlanStep: (itemId: string, stepIndex: number) => void;

  approvals: ApprovalState[];
  respondApproval: (callId: string, decision: ApprovalDecision, note?: string) => Promise<void>;

  stats: TurnStats;

  health: HealthResult | null;
  config: KernelConfig | null;
  saveConfig: (patch: Record<string, unknown>) => Promise<void>;

  memory: MemoryItem[];
  memoryTotal: number;
  loadMemory: (type?: MemoryType | string, query?: string) => Promise<void>;
  addMemory: (m: { type: MemoryType; content: string; summary?: string; source?: string; confidence?: number }) => Promise<void>;
  updateMemory: (id: number, patch: { content?: string; summary?: string; source?: string; confidence?: number }) => Promise<void>;
  deleteMemory: (id: number) => Promise<void>;

  skills: SkillInfo[];
  skillsError: string | null;
  skillsLoading: boolean;
  loadSkills: () => Promise<void>;
  setSkillEnabled: (id: string, enabled: boolean) => Promise<void>;
  skillDetail: SkillDetail | null;
  skillDetailLoading: boolean;
  openSkill: (id: string) => Promise<void>;
  closeSkill: () => void;

  evolution: EvolutionEvent[];
  evolutionError: string | null;
  loadEvolution: () => Promise<void>;

  appearance: AppearancePrefs;
  setAppearance: (patch: Partial<AppearancePrefs>) => void;

  theme: 'dark' | 'light';
  toggleTheme: () => void;

  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  pairOpen: boolean;
  setPairOpen: (open: boolean) => void;
  /** 配对成功后把新 token 应用到主客户端并立即重连。 */
  applyToken: (token: string) => Promise<void>;
}

const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

/* ---------------- provider ---------------- */

export function AppProvider({ children }: { children: ReactNode }) {
  const rpcRef = useRef<RpcHandle | null>(null);
  if (rpcRef.current === null) rpcRef.current = createRpc();
  const rpc = rpcRef.current;

  const [view, setView] = useState<ViewName>('home');
  const [connection, setConnection] = useState<ConnectionState>(rpc.client.state);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [itemsBySession, setItemsBySession] = useState<Record<string, ChatItem[]>>({});
  const [runningBySession, setRunningBySession] = useState<Record<string, boolean>>({});
  const [sessionMeta, setSessionMeta] = useState<Record<string, SessionRunMeta>>({});
  const [tracesBySession, setTracesBySession] = useState<Record<string, TraceEvent[]>>({});
  const [groups, setGroups] = useState<GroupInfo[]>([]);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [approvalCenterOpen, setApprovalCenterOpen] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalState[]>([]);
  const [stats, setStats] = useState<TurnStats>(EMPTY_STATS);
  const [health, setHealth] = useState<HealthResult | null>(null);
  const [config, setConfig] = useState<KernelConfig | null>(null);
  const [memory, setMemory] = useState<MemoryItem[]>([]);
  const [memoryTotal, setMemoryTotal] = useState(0);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillDetail, setSkillDetail] = useState<SkillDetail | null>(null);
  const [skillDetailLoading, setSkillDetailLoading] = useState(false);
  const [evolution, setEvolution] = useState<EvolutionEvent[]>([]);
  const [evolutionError, setEvolutionError] = useState<string | null>(null);
  const [appearance, setAppearanceState] = useState<AppearancePrefs>(loadAppearance);
  const [theme, setTheme] = useState<'dark' | 'light'>('light');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);

  /* -------- event routing (kernel → chat items) -------- */

  const handleEvent = useCallback(
    (e: KernelEvent) => {
      const sid = e.session_id ?? '__global__';
      // side effects live outside the items updater — updaters must stay pure
      const ar = isKind(e, 'approval_request');
      if (ar) {
        setApprovals((prev) => [
          ...prev.filter((a) => a.call_id !== ar.call_id),
          {
            call_id: ar.call_id,
            tool: ar.tool,
            args_preview: ar.args_preview,
            reason: ar.reason,
            session_id: ar.session_id,
            ts: Date.now(),
            risk: assessRisk(ar.tool, ar.args_preview),
          },
        ]);
      }
      const endEvt = isKind(e, 'turn_end');
      const startEvt = isKind(e, 'turn_start');
      if (startEvt) {
        setSessionMeta((m) => ({
          ...m,
          [sid]: { ...(m[sid] ?? EMPTY_RUN_META), startedAt: m[sid]?.startedAt ?? Date.now(), queued: false },
        }));
      }
      if (endEvt) {
        setStats({
          usage: endEvt.usage,
          costUsd: endEvt.cost_usd,
          durationMs: endEvt.duration_ms,
          turnId: endEvt.turn_id,
        });
        setRunningBySession((r) => ({ ...r, [sid]: false }));
        setSessionMeta((m) => {
          const cur = m[sid] ?? EMPTY_RUN_META;
          return {
            ...m,
            [sid]: {
              ...cur,
              costUsd: cur.costUsd + (endEvt.cost_usd ?? 0),
              durationMs: cur.durationMs + (endEvt.duration_ms ?? 0),
              turns: cur.turns + 1,
              tokens: {
                input_tokens: cur.tokens.input_tokens + (endEvt.usage?.input_tokens ?? 0),
                output_tokens: cur.tokens.output_tokens + (endEvt.usage?.output_tokens ?? 0),
              },
              queued: false,
            },
          };
        });
      }
      if (isKind(e, 'error')) {
        setRunningBySession((r) => ({ ...r, [sid]: false }));
        setSessionMeta((m) => ({ ...m, [sid]: { ...(m[sid] ?? EMPTY_RUN_META), queued: false } }));
      }

      setItemsBySession((prev) => {
        const list = [...(prev[sid] ?? [])];
        const ts = Date.now();
        const last = list[list.length - 1];

        const d = isKind(e, 'status');
        if (d) {
          if (last && last.kind === 'status') list[list.length - 1] = { ...last, text: d.text };
          else list.push({ id: nextId(), kind: 'status', text: d.text, ts });
          return { ...prev, [sid]: list };
        }
        if (isKind(e, 'turn_start')) {
          // drop trailing status hint once the turn starts
          if (last && last.kind === 'status') list.pop();
          return { ...prev, [sid]: list };
        }
        const delta = isKind(e, 'assistant_delta');
        if (delta) {
          const lastA = list[list.length - 1];
          if (lastA && lastA.kind === 'assistant' && lastA.streaming) {
            list[list.length - 1] = { ...lastA, text: lastA.text + delta.text };
          } else {
            list.push({ id: nextId(), kind: 'assistant', text: delta.text, streaming: true, ts });
          }
          return { ...prev, [sid]: list };
        }
        const full = isKind(e, 'assistant_message');
        if (full) {
          const lastA = list[list.length - 1];
          if (lastA && lastA.kind === 'assistant' && lastA.streaming) {
            list[list.length - 1] = { ...lastA, text: full.text, streaming: false };
          } else {
            list.push({ id: nextId(), kind: 'assistant', text: full.text, streaming: false, ts });
          }
          return { ...prev, [sid]: list };
        }
        const plan = isKind(e, 'plan_update');
        if (plan) {
          const idx = list.findIndex((it) => it.kind === 'plan' && it.plan.turnId === plan.turn_id);
          const prevSteps = idx >= 0 && list[idx].kind === 'plan' ? list[idx].plan.steps : [];
          const steps: PlanStepData[] = plan.steps.map((text, i) => ({
            text,
            done: Boolean(prevSteps[i] && prevSteps[i].text === text && prevSteps[i].done),
          }));
          if (idx >= 0 && list[idx].kind === 'plan') {
            list[idx] = { ...list[idx], plan: { ...list[idx].plan, steps } };
          } else {
            list.push({
              id: nextId(),
              kind: 'plan',
              ts,
              plan: { key: nextId(), turnId: plan.turn_id, steps, collapsed: false },
            });
          }
          return { ...prev, [sid]: list };
        }
        const sa = isKind(e, 'skill_applied');
        if (sa) {
          list.push({
            id: nextId(),
            kind: 'skill',
            ts,
            skill: { key: nextId(), skillId: sa.skill_id, skillName: sa.skill_name, turnId: sa.turn_id },
          });
          return { ...prev, [sid]: list };
        }
        const ts0 = isKind(e, 'tool_call_start');
        if (ts0) {
          list.push({
            id: nextId(),
            kind: 'tool',
            ts,
            card: {
              call_id: ts0.call_id,
              tool: ts0.tool,
              args_preview: ts0.args_preview,
              status: 'running',
              result_preview: '',
              duration_ms: null,
              expanded: false,
            },
          });
          return { ...prev, [sid]: list };
        }
        const te = isKind(e, 'tool_call_end');
        if (te) {
          const idx = [...list].reverse().findIndex((it) => it.kind === 'tool' && it.card.call_id === te.call_id);
          if (idx >= 0) {
            const pos = list.length - 1 - idx;
            const it = list[pos];
            if (it.kind === 'tool') {
              list[pos] = {
                ...it,
                card: {
                  ...it.card,
                  status: te.ok ? 'ok' : 'failed',
                  result_preview: te.result_preview,
                  duration_ms: te.duration_ms,
                  expanded: !te.ok ? true : it.card.expanded,
                },
              };
            }
          }
          return { ...prev, [sid]: list };
        }
        const mw = isKind(e, 'memory_written');
        if (mw) {
          list.push({
            id: nextId(),
            kind: 'badge',
            ts,
            badge: { key: nextId(), memId: mw.id, type: mw.type, summary: mw.summary },
          });
          return { ...prev, [sid]: list };
        }
        if (isKind(e, 'turn_end')) {
          const lastA = list[list.length - 1];
          if (lastA && lastA.kind === 'assistant' && lastA.streaming) {
            list[list.length - 1] = { ...lastA, streaming: false };
          }
          // 回合结束：该回合的计划卡逐项打钩（每项延迟由 CSS transition-delay 完成）
          if (endEvt) {
            for (let i = 0; i < list.length; i++) {
              const it = list[i];
              if (it.kind === 'plan' && it.plan.turnId === endEvt.turn_id) {
                list[i] = {
                  ...it,
                  plan: { ...it.plan, steps: it.plan.steps.map((s) => ({ ...s, done: true })) },
                };
              }
            }
          }
          return { ...prev, [sid]: list };
        }
        const err = isKind(e, 'error');
        if (err) {
          list.push({ id: nextId(), kind: 'error', message: err.message, ts });
          return { ...prev, [sid]: list };
        }
        // unknown kinds are ignored (contract forward-compatibility)
        return prev;
      });
    },
    [],
  );

  /* -------- lifecycle: connect + subscribe + bootstrap -------- */

  useEffect(() => {
    const client = rpc.client;
    const unsubEvents = client.subscribe(handleEvent);
    const unsubState = client.onStateChange(setConnection);
    void (async () => {
      try {
        await client.connect();
      } catch {
        /* connection state reflects failure; retry handled by HttpRpc */
      }
      // token 有效性自检：config/get 是鉴权接口——失败即 token 失效（内核重启/
      // gateway 段被覆盖都会换发新 token），立即自动重新配对（桌面端同机零操作），
      // 否则配置全读不到、界面落到「未配置模型/演示模型」（实测踩坑）。
      try {
        await client.call('config/get', {});
      } catch {
        const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        if (tauri && !rpc.isMock) {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            const code = (await invoke('pairing_info')) as string;
            const res = await pairAndConnect(rpc.baseUrl, code);
            res.client.disconnect();
            await applyToken(res.token);
          } catch {
            /* 换码失败：退回手动配对面板 */
          }
        }
      }
      try {
        const h = await client.call('app/health', {});
        setHealth(h);
      } catch {
        /* gateway not up yet — status bar shows disconnected */
      }
      try {
        const c = await client.call('config/get', {});
        setConfig(c.config);
      } catch {
        /* 传输层已带网络重试；仍失败则状态栏如实显示未配置 */
      }
      try {
        const l = await client.call('session/list', {});
        setSessions(l.sessions);
        if (l.sessions.length > 0) setActiveSessionId((cur) => cur ?? l.sessions[0].session_id);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      unsubEvents();
      unsubState();
      client.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = activeSessionId ? (itemsBySession[activeSessionId] ?? []) : [];
  const running = activeSessionId ? Boolean(runningBySession[activeSessionId]) : false;

  /* -------- health 刷新（薄封装） --------
   * 修复时序 bug：health 在配对前拉取失败后永不刷新，侧栏/模型下拉一直显示
   * 「内核未连接」。applyToken 成功后已有重拉；这里补上 10s 定期轮询 +
   * 连接建立（open）时立即刷新。 */
  const refreshHealth = useCallback(async () => {
    try {
      const h = await rpc.client.call('app/health', {});
      setHealth(h);
    } catch {
      /* 未连接时保持现状（状态栏显示连接态） */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      void refreshHealth();
    }, 10_000);
    return () => clearInterval(t);
  }, [refreshHealth]);

  useEffect(() => {
    if (connection === 'open') void refreshHealth();
  }, [connection, refreshHealth]);

  /* -------- actions -------- */

  /**
   * 「新建任务」：回到首页，由首页输入框发第一条消息时才真正创建会话（IA-B5）。
   * 不再直接建空会话进任务页。
   */
  const newSession = useCallback(async () => {
    setView('home');
  }, []);

  /** 本地会话管理（右键菜单）；内核契约未覆盖时仍保证界面可用 */
  const [archivedIds, setArchivedIds] = useState<string[]>([]);

  const renameSession = useCallback((id: string, title: string) => {
    const name = title.trim();
    if (!name) return;
    setSessions((prev) => prev.map((s) => (s.session_id === id ? { ...s, title: name } : s)));
    void rpc.client
      .call('session/update' as never, { session_id: id, title: name } as never)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const deleteSession = useCallback((id: string) => {
    setSessions((prev) => prev.filter((s) => s.session_id !== id));
    setArchivedIds((prev) => prev.filter((x) => x !== id));
    setActiveSessionId((cur) => (cur === id ? null : cur));
    void rpc.client
      .call('session/delete' as never, { session_id: id } as never)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const archiveSession = useCallback((id: string) => {
    setArchivedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    void rpc.client
      .call('session/update' as never, { session_id: id, archived: true } as never)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 归档恢复（settings→归档→已归档任务） */
  const unarchiveSession = useCallback((id: string) => {
    setArchivedIds((prev) => prev.filter((x) => x !== id));
    void rpc.client
      .call('session/update' as never, { session_id: id, archived: false } as never)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 设置目的地跳转（模型门禁「配置模型」→ 用量与模型） */
  const [settingsJump, setSettingsJump] = useState<string | null>(null);

  /** 通用 RPC 透传（skills/*、mcp/test、worktree/*、browser/clear_cache 等并行契约；未实现→错误 envelope） */
  const rpcCall = useCallback(async (method: string, params?: Record<string, unknown>) => {
    try {
      const result = await rpc.client.call(method as never, (params ?? {}) as never);
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pinSession = useCallback((id: string) => {
    setSessions((prev) => {
      const target = prev.find((x) => x.session_id === id);
      if (!target) return prev;
      return [target, ...prev.filter((x) => x.session_id !== id)];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportSession = useCallback((id: string, title: string) => {
    const items = itemsBySession[id] ?? [];
    const lines = items.map((it) => {
      if (it.kind === 'user') return `> ${it.text}`;
      if (it.kind === 'assistant') return it.text;
      if (it.kind === 'tool') return `[工具] ${(it.card as { name?: string; args_preview?: string }).name ?? ''} ${(it.card as { args_preview?: string }).args_preview ?? ''}`;
      if (it.kind === 'error') return `[错误] ${it.message}`;
      return '';
    });
    const text = `# ${title || '会话记录'}\n\n${lines.filter(Boolean).join('\n\n')}`;
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(title || 'session').replace(/[\\/:*?"<>|]/g, '_')}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsBySession]);

  const branchSession = useCallback((id: string, title: string) => {
    const src = sessions.find((x) => x.session_id === id);
    const newId = `mock-session-${Date.now()}`;
    const branchTitle = `${title || src?.title || '会话'}（分支）`;
    setSessions((prev) => [
      {
        session_id: newId,
        title: branchTitle,
        created_at: new Date().toISOString(),
        message_count: src?.message_count ?? 0,
      },
      ...prev,
    ]);
    setItemsBySession((prev) => ({ ...prev, [newId]: [...(prev[id] ?? [])] }));
    setActiveSessionId(newId);
    setView('chat');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  const clearSessionMessages = useCallback((id: string) => {
    setItemsBySession((prev) => ({ ...prev, [id]: [] }));
    setSessionMeta((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectSession = useCallback((id: string) => {
    setActiveSessionId(id);
    setView('chat');
    // hydrate history once (empty items only)
    setItemsBySession((prev) => {
      if (prev[id] && prev[id].length > 0) return prev;
      void rpc.client
        .call('session/history', { session_id: id, limit: 200 })
        .then((res) => {
          const mapped: ChatItem[] = res.messages.map((m): ChatItem => {
            const ts = Date.parse(m.ts) || Date.now();
            if (m.role === 'user') return { id: nextId(), kind: 'user', text: m.content, ts };
            if (m.role === 'assistant') return { id: nextId(), kind: 'assistant', text: m.content, streaming: false, ts };
            return { id: nextId(), kind: 'status', text: m.content, ts };
          });
          setItemsBySession((p2) => (p2[id] && p2[id].length > 0 ? p2 : { ...p2, [id]: mapped }));
        })
        .catch(() => undefined);
      return { ...prev, [id]: prev[id] ?? [] };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 内部：向指定会话发送（send / runTask 共用）。 */
  const sendTo = useCallback(async (sid: string, text: string) => {
    if (!sid || !text.trim()) return;
    setItemsBySession((prev) => ({
      ...prev,
      [sid]: [...(prev[sid] ?? []), { id: nextId(), kind: 'user', text, ts: Date.now() }],
    }));
    setRunningBySession((r) => ({ ...r, [sid]: true }));
    setSessionMeta((m) => ({
      ...m,
      [sid]: { ...(m[sid] ?? EMPTY_RUN_META), startedAt: Date.now(), queued: true },
    }));
    setStats(EMPTY_STATS);
    try {
      await rpc.client.call('session/prompt', { session_id: sid, text });
    } catch (err) {
      setItemsBySession((prev) => ({
        ...prev,
        [sid]: [
          ...(prev[sid] ?? []),
          { id: nextId(), kind: 'error', message: err instanceof Error ? err.message : String(err), ts: Date.now() },
        ],
      }));
      setRunningBySession((r) => ({ ...r, [sid]: false }));
      setSessionMeta((m) => ({ ...m, [sid]: { ...(m[sid] ?? EMPTY_RUN_META), queued: false } }));
    }
  }, []);

  const send = useCallback(
    async (text: string) => {
      const sid = activeSessionId;
      if (!sid) return;
      await sendTo(sid, text);
    },
    [activeSessionId, sendTo],
  );

  /**
   * 控制台命令栏 run「任务」/ 首页发送：建会话（标题取任务首行）+ 立即发消息，一步完成。
   * opts.navigate：首页发第一条消息后进入任务对话页。
   */
  const runTask = useCallback(
    async (text: string, opts?: { navigate?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const title = trimmed.split('\n')[0].slice(0, 24) || '新任务';
      try {
        const { session_id } = await rpc.client.call('session/new', { title });
        setSessions((prev) => [
          { session_id, title, created_at: new Date().toISOString(), message_count: 0 },
          ...prev,
        ]);
        setActiveSessionId(session_id);
        if (opts?.navigate) setView('chat');
        await sendTo(session_id, trimmed);
      } catch {
        /* 会话创建失败：静默（状态栏显示连接态） */
      }
    },
    [sendTo],
  );

  /** 控制台 pause / kill：对指定会话发 session/interrupt（kill 额外由 UI 标记）。 */
  const interruptSession = useCallback(async (sessionId: string) => {
    try {
      await rpc.client.call('session/interrupt', { session_id: sessionId });
      setSessionMeta((m) => ({ ...m, [sessionId]: { ...(m[sessionId] ?? EMPTY_RUN_META), queued: false } }));
    } catch {
      /* ignore */
    }
  }, []);

  /** trace/list：拉取单会话运行轨迹（运行记录页 + 今日统计聚合）。 */
  const loadTraces = useCallback(async (sessionId: string) => {
    try {
      const res = await rpc.client.call('trace/list', { session_id: sessionId, limit: 200 });
      setTracesBySession((prev) => ({ ...prev, [sessionId]: res.events ?? [] }));
    } catch {
      setTracesBySession((prev) => ({ ...prev, [sessionId]: prev[sessionId] ?? [] }));
    }
  }, []);

  /* -------- 圆桌小组（groups/* 契约 v0.3，内核并行开发中） --------
   * 调用失败（方法不存在/旧内核）→ 优雅降级：groups 置空、groupsError 给出
   * 安静提示，UI 停留在空态，不崩溃、不伪造数据。 */

  const loadGroups = useCallback(async () => {
    try {
      const res = await rpc.client.call('groups/list', {});
      setGroups(res.groups ?? []);
      setGroupsError(null);
    } catch (err) {
      setGroups([]);
      setGroupsError(err instanceof Error ? err.message : '内核未提供圆桌小组（groups/* 契约开发中）');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createGroup = useCallback(async (name: string, sessionIds: string[]): Promise<GroupInfo | null> => {
    try {
      const res = await rpc.client.call('groups/create', { name, session_ids: sessionIds });
      const g = res.group as GroupInfo | undefined;
      if (g) {
        setGroups((prev) => [g, ...prev]);
        setGroupsError(null);
      }
      return g ?? null;
    } catch (err) {
      setGroupsError(err instanceof Error ? err.message : '内核未提供 groups/create（契约开发中）');
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateGroup = useCallback(
    async (id: string, patch: { name?: string; session_ids?: string[] }): Promise<GroupInfo | null> => {
      try {
        const res = await rpc.client.call('groups/update', { id, ...patch });
        const g = res.group as GroupInfo | undefined;
        if (g) {
          setGroups((prev) => prev.map((x) => (x.id === id ? g : x)));
          setGroupsError(null);
        }
        return g ?? null;
      } catch (err) {
        setGroupsError(err instanceof Error ? err.message : '内核未提供 groups/update（契约开发中）');
        return null;
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [],
  );

  const deleteGroup = useCallback(async (id: string): Promise<boolean> => {
    try {
      await rpc.client.call('groups/delete', { id });
      setGroups((prev) => prev.filter((x) => x.id !== id));
      setGroupsError(null);
      return true;
    } catch (err) {
      setGroupsError(err instanceof Error ? err.message : '内核未提供 groups/delete（契约开发中）');
      return false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const roundtable = useCallback(async (groupId: string, task: string): Promise<string[] | null> => {
    try {
      const res = await rpc.client.call('groups/roundtable', { group_id: groupId, task });
      setGroupsError(null);
      return (res.turn_ids as string[] | undefined) ?? [];
    } catch (err) {
      setGroupsError(err instanceof Error ? err.message : '内核未提供 groups/roundtable（契约开发中）');
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const interrupt = useCallback(async () => {
    if (!activeSessionId) return;
    try {
      await rpc.client.call('session/interrupt', { session_id: activeSessionId });
    } catch {
      /* ignore */
    }
  }, [activeSessionId]);

  const toggleToolCard = useCallback((callId: string) => {
    setItemsBySession((prev) => {
      const next: Record<string, ChatItem[]> = {};
      for (const [sid, list] of Object.entries(prev)) {
        next[sid] = list.map((it) =>
          it.kind === 'tool' && it.card.call_id === callId ? { ...it, card: { ...it.card, expanded: !it.card.expanded } } : it,
        );
      }
      return next;
    });
  }, []);

  const togglePlan = useCallback((itemId: string) => {
    setItemsBySession((prev) => {
      const next: Record<string, ChatItem[]> = {};
      for (const [sid, list] of Object.entries(prev)) {
        next[sid] = list.map((it) =>
          it.id === itemId && it.kind === 'plan' ? { ...it, plan: { ...it.plan, collapsed: !it.plan.collapsed } } : it,
        );
      }
      return next;
    });
  }, []);

  const togglePlanStep = useCallback((itemId: string, stepIndex: number) => {
    setItemsBySession((prev) => {
      const next: Record<string, ChatItem[]> = {};
      for (const [sid, list] of Object.entries(prev)) {
        next[sid] = list.map((it) => {
          if (it.id !== itemId || it.kind !== 'plan') return it;
          const steps = it.plan.steps.map((s, i) => (i === stepIndex ? { ...s, done: !s.done } : s));
          return { ...it, plan: { ...it.plan, steps } };
        });
      }
      return next;
    });
  }, []);

  const respondApproval = useCallback(
    async (callId: string, decision: ApprovalDecision, note?: string) => {
      const target = approvals.find((a) => a.call_id === callId);
      setApprovals((prev) => prev.filter((a) => a.call_id !== callId));
      const approved = decision !== 'deny';
      try {
        await rpc.client.call('approval/respond', { call_id: callId, approved, note });
      } catch {
        /* ignore */
      }
      // 「总是允许」：把该工具写入 permissions.always_allow（config/set 浅合并）
      if (decision === 'always' && target) {
        try {
          const perms = (config?.permissions ?? {}) as Record<string, unknown>;
          const allow = Array.isArray(perms.always_allow) ? (perms.always_allow as string[]) : [];
          if (!allow.includes(target.tool)) {
            const res = await rpc.client.call('config/set', {
              patch: { permissions: { ...perms, always_allow: [...allow, target.tool] } },
            });
            setConfig(res.config);
          }
        } catch {
          /* ignore */
        }
      }
    },
    [approvals, config],
  );

  const saveConfig = useCallback(async (patch: Record<string, unknown>) => {
    try {
      const res = await rpc.client.call('config/set', { patch });
      setConfig(res.config);
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMemory = useCallback(
    async (type?: MemoryType | string, query?: string) => {
      try {
        if (query && query.trim()) {
          const res = await rpc.client.call('memory/search', { query, type, limit: 100 });
          setMemory(res.items);
          setMemoryTotal(res.items.length);
        } else {
          const res = await rpc.client.call('memory/list', { type, limit: 100, offset: 0 });
          setMemory(res.items);
          setMemoryTotal(res.total);
        }
      } catch {
        /* ignore */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const addMemory = useCallback(
    async (m: { type: MemoryType; content: string; summary?: string; source?: string; confidence?: number }) => {
      try {
        await rpc.client.call('memory/put', m);
        await loadMemory(m.type);
      } catch {
        /* ignore */
      }
    },
    [loadMemory],
  );

  /**
   * Contract has no memory/update — a correction is applied as
   * memory/put(修正内容) + memory/forget(原条目) (replace semantics).
   */
  const updateMemory = useCallback(
    async (id: number, patch: { content?: string; summary?: string; source?: string; confidence?: number }) => {
      const old = memory.find((m) => m.id === id);
      if (!old) return;
      try {
        await rpc.client.call('memory/put', {
          type: old.type,
          content: patch.content ?? old.content,
          summary: patch.summary ?? old.summary,
          source: patch.source ?? old.source,
          confidence: patch.confidence ?? old.confidence,
        });
        await rpc.client.call('memory/forget', { id });
        await loadMemory();
      } catch {
        /* ignore */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memory],
  );

  const deleteMemory = useCallback(
    async (id: number) => {
      try {
        await rpc.client.call('memory/forget', { id });
        await loadMemory();
      } catch {
        /* ignore */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /* -------- skills & evolution（新契约，必须优雅降级） -------- */

  const loadSkills = useCallback(async () => {
    setSkillsLoading(true);
    setSkillsError(null);
    try {
      const res = await rpc.client.call('skills/list', {});
      setSkills(res.skills ?? []);
    } catch (err) {
      setSkills([]);
      setSkillsError(err instanceof Error ? err.message : '内核未提供技能数据');
    } finally {
      setSkillsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSkillEnabled = useCallback(async (id: string, enabled: boolean) => {
    // 乐观更新，失败回滚
    setSkills((prev) => prev.map((s) => (s.id === id ? { ...s, enabled } : s)));
    try {
      const res = await rpc.client.call('skills/set_enabled', { id, enabled });
      if (res.skill) {
        setSkills((prev) => prev.map((s) => (s.id === id ? { ...res.skill, ...s, enabled } : s)));
      }
    } catch (err) {
      setSkills((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !enabled } : s)));
      setSkillsError(err instanceof Error ? err.message : '技能开关失败');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openSkill = useCallback(async (id: string) => {
    setSkillDetailLoading(true);
    setSkillDetail(null);
    try {
      const detail = (await rpc.client.call('skills/get', { id })) as SkillDetail;
      setSkillDetail(detail);
    } catch (err) {
      // 降级：内核不支持 skills/get → 抽屉显示列表项信息 + 提示
      setSkillsError(err instanceof Error ? err.message : '技能详情不可用');
    } finally {
      setSkillDetailLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeSkill = useCallback(() => setSkillDetail(null), []);

  const loadEvolution = useCallback(async () => {
    setEvolutionError(null);
    try {
      const res = await rpc.client.call('evolution/list', { limit: 100 });
      setEvolution(res.events ?? []);
    } catch (err) {
      setEvolution([]);
      setEvolutionError(err instanceof Error ? err.message : '内核未提供进化事件');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* -------- appearance（本地偏好，不动主题 token 本体） -------- */

  const setAppearance = useCallback((patch: Partial<AppearancePrefs>) => {
    setAppearanceState((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  /**
   * 配对成功后必须把新 token 应用到主客户端并立刻重连：
   * 否则 SSE 重连循环仍持旧（空）token，/events 持续 401，界面卡在「重连中」，
   * 只有刷新页面（loadToken 读 localStorage）才能恢复——这是实测踩到的 bug。
   */
  const applyToken = useCallback(
    async (token: string) => {
      saveToken(token);
      const client = rpc.client as unknown as {
        setToken?: (t: string) => void;
        disconnect: () => void;
        connect: () => Promise<void>;
        call: (m: string, p?: Record<string, unknown>) => Promise<unknown>;
      };
      client.setToken?.(token);
      client.disconnect();
      try {
        await client.connect();
      } catch {
        /* connection state reflects failure */
      }
      try {
        const h = (await client.call('app/health', {})) as HealthResult;
        setHealth(h);
      } catch {
        /* status bar shows connection state */
      }
    },
    [rpc],
  );

  /**
   * Tauri 桌面端首启自动配对：内核就在同一台机器上（由 main.rs 拉起并生成一次性配对码），
   * 通过 invoke('pairing_info') 取码换 token——桌面端零操作直连，配对码只留给手机扫码用。
   */
  useEffect(() => {
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    if (!tauri || rpc.isMock || loadToken()) return;
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const code = (await invoke('pairing_info')) as string;
        const res = await pairAndConnect(rpc.baseUrl, code);
        res.client.disconnect();
        await applyToken(res.token);
      } catch {
        /* 非 Tauri 环境或换码失败：退回手动配对面板 */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<AppState>(
    () => ({
      view,
      setView,
      connection,
      isMock: rpc.isMock,
      baseUrl: rpc.baseUrl,
      sessions,
      activeSessionId,
      selectSession,
      newSession,
      renameSession,
      deleteSession,
      archiveSession,
      unarchiveSession,
      settingsJump,
      setSettingsJump,
      rpcCall,
      pinSession,
      exportSession,
      clearSessionMessages,
      branchSession,
      archivedIds,
      items,
      running,
      send,
      interrupt,
      itemsBySession,
      runningBySession,
      sessionMeta,
      runTask,
      interruptSession,
      groups,
      groupsError,
      loadGroups,
      createGroup,
      updateGroup,
      deleteGroup,
      roundtable,
      tracesBySession,
      loadTraces,
      approvalCenterOpen,
      setApprovalCenterOpen,
      toggleToolCard,
      togglePlan,
      togglePlanStep,
      approvals,
      respondApproval,
      stats,
      health,
      config,
      saveConfig,
      memory,
      memoryTotal,
      loadMemory,
      addMemory,
      updateMemory,
      deleteMemory,
      skills,
      skillsError,
      skillsLoading,
      loadSkills,
      setSkillEnabled,
      skillDetail,
      skillDetailLoading,
      openSkill,
      closeSkill,
      evolution,
      evolutionError,
      loadEvolution,
      appearance,
      setAppearance,
      theme,
      toggleTheme,
      paletteOpen,
      setPaletteOpen,
      pairOpen,
      setPairOpen,
      applyToken,
    }),
    [
      view, connection, rpc.isMock, rpc.baseUrl, sessions, activeSessionId, selectSession, newSession,
      renameSession, deleteSession, archiveSession, unarchiveSession, settingsJump, setSettingsJump, rpcCall, pinSession, exportSession, clearSessionMessages, branchSession, archivedIds,
      items, running, send, interrupt, itemsBySession, runningBySession, sessionMeta, runTask, interruptSession,
      groups, groupsError, loadGroups, createGroup, updateGroup, deleteGroup, roundtable,
      tracesBySession, loadTraces, approvalCenterOpen, setApprovalCenterOpen,
      toggleToolCard, togglePlan, togglePlanStep, approvals, respondApproval,
      stats, health, config, saveConfig, memory, memoryTotal, loadMemory, addMemory, updateMemory, deleteMemory,
      skills, skillsError, skillsLoading, loadSkills, setSkillEnabled, skillDetail, skillDetailLoading, openSkill,
      closeSkill, evolution, evolutionError, loadEvolution, appearance, setAppearance, theme, toggleTheme,
      paletteOpen, pairOpen, applyToken,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Exported for pairing flow (token persistence lives in rpc/client). */
export { saveToken };
