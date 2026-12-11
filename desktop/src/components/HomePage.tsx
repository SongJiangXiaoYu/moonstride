import brandGif from '../assets/brand-moonstride.gif';
/**
 * 首页（线框图 3）：居中 mono wordmark + 头像钮；状态行（真实 evolution/turn 数据）；
 * serif 时态大问候；建议式输入（轮播建议句 + 打字机效果）；工具行
 * （@ 引用 / 工具授权下拉 / 模型 / 发送）；接着做（真实会话状态）；快捷芯片行；
 * 底行 connected + tokens/cost。提交 = runTask（建会话并发消息）。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../state/store';
import { approvalPatch, getApprovalMode } from '../lib/kernel-config';
import { fmtCost, fmtTokens, greeting, planProgressOf, modelLabelOf, DEMO_MODEL, isDemoModel, mergeModelOptions, specOf, specSubtitle, EFFORT_LEVELS, effortLabel, fmtContext } from '../lib/cockpit';
import { Toast, MicButton, useModelGate } from './ModelGate';
import { workspaceName } from '../lib/kernel-config';

/** 轮播建议句（务实中文，打字机效果展示）。 */
const SUGGESTIONS = [
  '把桌面上那份 Excel 的异常数据找出来',
  '读取 notes.md 写个总结',
  '扫描 %TEMP% 里的大文件，列出可清理清单',
  '把本周的运行记录整理成周报草稿',
  '帮我把这个目录的文件按类型归档',
];

/** 快捷芯片（点击 = 填入开头提示词）。 */
const QUICK_CHIPS: Array<{ label: string; prompt: string }> = [
  { label: '代码助手', prompt: '帮我写一段代码：' },
  { label: '自动化任务', prompt: '帮我把下面这个流程自动化：' },
  { label: '文档总结', prompt: '请总结以下文档的核心内容，列出要点：' },
  { label: '资料检索', prompt: '帮我检索并整理关于以下主题的资料：' },
];

/** 用户头像（扁平插画 SVG，随主题浅色底）。 */
const avatarUrl =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#A3CDB7"/>
      <stop offset="100%" stop-color="#4F7A66"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="32" fill="url(#g)"/>
  <circle cx="32" cy="25" r="11" fill="#F4F7F4" fill-opacity="0.95"/>
  <path d="M10 58c3.2-11.2 12-18 22-18s18.8 6.8 22 18" fill="#F4F7F4" fill-opacity="0.95"/>
</svg>`,
  );

/** 主题化下拉：按钮 + 浮层菜单（替代原生 select 的系统蓝） */
function MenuSelect({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  className,
}: {
  value: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  onChange: (v: string) => void;
  ariaLabel: string;
  title?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = options.findIndex((o) => o.value === value);
        const next = e.key === 'ArrowDown' ? Math.min(options.length - 1, idx + 1) : Math.max(0, idx - 1);
        onChange(options[next]?.value ?? value);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, options, value, onChange]);

  return (
    <div className={`menu-select ${className ?? ''}`} ref={wrapRef}>
      <button
        type="button"
        className={`menu-select-btn ${open ? 'open' : ''}`}
        title={title ?? ariaLabel}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="menu-select-value">{current?.label ?? ''}</span>
        <svg viewBox="0 0 12 12" aria-hidden="true" width="11" height="11" className="menu-select-caret">
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className="menu-select-pop" role="listbox" aria-label={ariaLabel}>
          {options.map((o) => {
            const on = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={on}
                className={`menu-select-item ${on ? 'on' : ''}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <span className="menu-select-check" aria-hidden="true">
                  {on ? (
                    <svg viewBox="0 0 12 12" width="12" height="12">
                      <path d="M2.5 6.5l2.5 2.5 4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : null}
                </span>
                <span className="menu-select-item-label">
                  {o.label}
                  {o.hint ? <span className="menu-select-item-hint">{o.hint}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** 模型菜单（参考 StepChat 样式）：搜索 + 能力副标题 + 上下文窗口 + 思考强度 */
function ModelMenu({
  value,
  options,
  effort,
  contextWindow,
  onModel,
  onEffort,
  onContext,
  onOpenKeys,
  gateTitle,
  className,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  effort: string;
  contextWindow: number;
  onModel: (value: string) => void;
  onEffort: (v: string) => void;
  onContext: (tokens: number) => void;
  onOpenKeys: () => void;
  gateTitle?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.value === value) ?? options[0];
  const spec = specOf(value);
  const segContexts = spec?.contextOptions ?? [];
  const segEfforts = EFFORT_LEVELS.filter((e) => (spec?.efforts ?? []).includes(e.value));

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const kw = q.trim().toLowerCase();
  const filtered = kw ? options.filter((o) => `${o.label} ${o.value}`.toLowerCase().includes(kw)) : options;

  // 首次遇到支持思考/上下文档位的模型时，把默认档写入配置（中档 / 最大窗口）——
  // 输入条徽标与内核请求参数才有真实落点，不做纯装饰
  useEffect(() => {
    const efforts = spec?.efforts ?? [];
    if (efforts.length > 0 && !effort) {
      onEffort(efforts.includes('medium') ? 'medium' : efforts[0]);
      return;
    }
    const opts = spec?.contextOptions ?? [];
    if (opts.length > 0 && !contextWindow) {
      onContext(Math.max(...opts));
    }
  }, [spec, effort, contextWindow, onEffort, onContext]);

  return (
    <div className={`menu-select model-menu ${className ?? ''}`} ref={wrapRef}>
      <button
        type="button"
        className={`menu-select-btn ${open ? 'open' : ''}`}
        title={gateTitle ?? '选择模型'}
        aria-label="选择模型"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="menu-select-value">
          {current?.label ?? ''}
          {segEfforts.length > 0 && effort ? (
            <em className="model-effort-chip" title="思考强度">
              {effortLabel(effort)}
            </em>
          ) : null}
        </span>
        <svg viewBox="0 0 12 12" aria-hidden="true" width="11" height="11" className="menu-select-caret">
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className="model-menu-pop" role="listbox" aria-label="选择模型">
          <button type="button" className="model-menu-keyrow" onClick={() => { setOpen(false); onOpenKeys(); }}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <rect x="1.5" y="1.5" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.85" />
              <rect x="9.5" y="1.5" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.45" />
              <rect x="1.5" y="9.5" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.45" />
              <rect x="9.5" y="9.5" width="5" height="5" rx="1.2" fill="currentColor" opacity="0.85" />
            </svg>
            <span className="model-menu-keyrow-title">API Key</span>
            <span className="model-menu-keyrow-chip">API</span>
            <span className="model-menu-keyrow-arrow" aria-hidden="true">›</span>
          </button>
          <div className="model-menu-searchwrap">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              className="model-menu-search"
              placeholder="搜索模型..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="搜索模型"
            />
          </div>
          <div className="model-menu-seclabel">模型</div>
          <div className="model-menu-list">
            {filtered.map((o) => {
              const s = specOf(o.value);
              const on = o.value === value;
              const sub = specSubtitle(s);
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`model-menu-item ${on ? 'on' : ''}`}
                  onClick={() => {
                    onModel(o.value);
                    setOpen(false);
                  }}
                >
                  <span className="model-menu-item-main">
                    <span className="model-menu-item-label">{o.label}</span>
                    {sub ? <span className="model-menu-item-spec">{sub}</span> : null}
                  </span>
                  <span className="model-menu-item-check" aria-hidden="true">
                    {on ? (
                      <svg viewBox="0 0 12 12" width="13" height="13">
                        <path d="M2.5 6.5l2.5 2.5 4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          {segContexts.length > 0 ? (
            <>
              <div className="model-menu-seclabel">上下文窗口</div>
              <div className="model-menu-seg">
                {segContexts.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`model-menu-seg-btn ${contextWindow === t ? 'on' : ''}`}
                    onClick={() => onContext(t)}
                  >
                    {fmtContext(t)}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {segEfforts.length > 0 ? (
            <>
              <div className="model-menu-seclabel">思考强度</div>
              <div className="model-menu-seg">
                {segEfforts.map((e) => (
                  <button
                    key={e.value}
                    type="button"
                    className={`model-menu-seg-btn ${effort === e.value ? 'on' : ''}`}
                    onClick={() => onEffort(e.value)}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 附件类型（+ 菜单） */
const ATTACH_KINDS: Array<{
  id: 'image' | 'audio' | 'video' | 'file';
  label: string;
  accept: string;
  icon: ReactNode;
}> = [
  {
    id: 'image',
    label: '图片',
    accept: 'image/*',
    icon: (
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="9" cy="10" r="1.6" fill="currentColor" />
        <path d="M4 17l5-5 4 4 3-2 4 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: 'audio',
    label: '音频',
    accept: 'audio/*',
    icon: (
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path d="M9 18V6l10-2v12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="7" cy="18" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="17" cy="16" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    ),
  },
  {
    id: 'video',
    label: '视频',
    accept: 'video/*',
    icon: (
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <rect x="3" y="6" width="13" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M16 10l5-3v10l-5-3z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: 'file',
    label: '文件',
    accept: '*/*',
    icon: (
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M14 3v5h4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    ),
  },
];

function useTypewriter(phrases: string[], enabled: boolean): string {
  const [idx, setIdx] = useState(0);
  const [shown, setShown] = useState(enabled ? '' : phrases[0]);

  useEffect(() => {
    if (!enabled) {
      setShown(phrases[0]);
      return;
    }
    let cancelled = false;
    let charIdx = 0;
    let phase: 'typing' | 'holding' | 'erasing' = 'typing';
    let hold = 0;
    const tick = () => {
      if (cancelled) return;
      const full = phrases[idx % phrases.length];
      if (phase === 'typing') {
        charIdx = Math.min(full.length, charIdx + 1);
        setShown(full.slice(0, charIdx));
        if (charIdx >= full.length) {
          phase = 'holding';
          hold = 0;
        }
      } else if (phase === 'holding') {
        hold += 1;
        if (hold > 30) phase = 'erasing';
      } else {
        charIdx = Math.max(0, charIdx - 2);
        setShown(full.slice(0, charIdx));
        if (charIdx <= 0) {
          setIdx((i) => i + 1);
          phase = 'typing';
          return;
        }
      }
      timer = window.setTimeout(tick, phase === 'holding' ? 90 : 42);
    };
    let timer = window.setTimeout(tick, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [idx, enabled, phrases]);

  return shown;
}

export function HomePage() {
  const {
    sessions,
    itemsBySession,
    runningBySession,
    sessionMeta,
    selectSession,
    runTask,
    connection,
    isMock,
    health,
    config,
    saveConfig,
    setView,
    appearance,
  } = useApp();
  const [draft, setDraft] = useState('');
  const [committed, setCommitted] = useState('');
  const [ctxMenu, setCtxMenu] = useState<'workspace' | 'env' | null>(null);
  const [attachMenu, setAttachMenu] = useState(false);
  const attachWrapRef = useRef<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState('');
  const [envMode, setEnvMode] = useState<'local' | 'cloud'>(() => {
    try {
      return localStorage.getItem('moonstride.env') === 'cloud' ? 'cloud' : 'local';
    } catch {
      return 'local';
    }
  });
  const [workspaceLabel, setWorkspaceLabel] = useState(() => {
    try {
      return localStorage.getItem('moonstride.workspace') || workspaceName(health);
    } catch {
      return workspaceName(health);
    }
  });

  /** 选择桌面/任意文件夹作为工作区（浏览器目录选择器，Tauri 下走原生对话框） */
  /** 选择附件并写入输入框（@文件名） */
  const pickAttach = async (kind: (typeof ATTACH_KINDS)[number]) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = kind.accept;
    input.multiple = true;
    input.onchange = () => {
      const names = Array.from(input.files ?? []).map((f) => f.name);
      if (names.length === 0) return;
      const tag = names.map((n) => `@${n}`).join(' ');
      setDraft((d) => (d ? `${d} ${tag}` : tag));
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    input.click();
  };

  const pickWorkspaceFolder = async () => {
    setCtxMenu(null);
    try {
      const w = window as unknown as {
        showDirectoryPicker?: () => Promise<{ name: string }>;
        __TAURI_INTERNALS__?: unknown;
      };
      if (typeof w.showDirectoryPicker === 'function') {
        const handle = await w.showDirectoryPicker();
        const label = handle.name || '已选文件夹';
        setWorkspaceLabel(label);
        try {
          localStorage.setItem('moonstride.workspace', label);
        } catch {
          /* ignore */
        }
        void saveConfig({ workspace: label } as Record<string, unknown>);
        return;
      }
      // 回退：webkitdirectory 输入（可选桌面或任意文件夹）
      const input = document.createElement('input');
      input.type = 'file';
      input.webkitdirectory = true;
      input.onchange = () => {
        const file = input.files?.[0];
        const rel = (file as unknown as { webkitRelativePath?: string })?.webkitRelativePath || '';
        const label = rel.split('/')[0] || file?.name || '已选文件夹';
        setWorkspaceLabel(label);
        try {
          localStorage.setItem('moonstride.workspace', label);
        } catch {
          /* ignore */
        }
        void saveConfig({ workspace: label } as Record<string, unknown>);
      };
      input.click();
    } catch {
      setNotice('未选择文件夹');
      window.setTimeout(() => setNotice(''), 1800);
    }
  };
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const motionOn = appearance.motion;
  const ctxWrapRef = useRef<HTMLDivElement | null>(null);

  // 点击外部 / Esc 关闭上下文菜单与附件菜单
  useEffect(() => {
    if (!ctxMenu && !attachMenu) return;
    const onDown2 = (e: MouseEvent) => {
      if (attachWrapRef.current && !attachWrapRef.current.contains(e.target as Node)) setAttachMenu(false);
    };
    const onKey2 = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAttachMenu(false);
    };
    window.addEventListener('mousedown', onDown2);
    window.addEventListener('keydown', onKey2);
    return () => {
      window.removeEventListener('mousedown', onDown2);
      window.removeEventListener('keydown', onKey2);
    };
  }, [attachMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      const el = ctxWrapRef.current;
      if (el && !el.contains(e.target as Node)) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const suggested = useTypewriter(SUGGESTIONS, motionOn);


  /** 接着做：真实会话状态 —— 进行中（进度 + 步数）/ 已完成·待查看。最多 3 条（用户要求）。 */
  const nextUps = useMemo(() => {
    return sessions.slice(0, 3).map((s) => {
      const items = itemsBySession[s.session_id] ?? [];
      const running = Boolean(runningBySession[s.session_id]);
      const plan = planProgressOf(items);
      const meta = sessionMeta[s.session_id];
      return {
        id: s.session_id,
        title: s.title || '未命名会话',
        running,
        hasItems: items.length > 0 || s.message_count > 0,
        plan,
        percent: plan && plan.total > 0 ? Math.round((plan.done / plan.total) * 100) : running ? 20 : 100,
        costUsd: meta?.costUsd ?? 0,
      };
    });
  }, [sessions, itemsBySession, runningBySession, sessionMeta]);

  const authMode = getApprovalMode(config);
  const models = health?.models ?? [];
  const current = config?.model;
  const totalTokens = Object.values(sessionMeta).reduce((n, m) => n + m.tokens.input_tokens + m.tokens.output_tokens, 0);
  const totalCost = Object.values(sessionMeta).reduce((n, m) => n + m.costUsd, 0);
  const { gateActive } = useModelGate();
  const [toast, setToast] = useState('');

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    // 模型真实性门禁：未配置模型时拦截发送——提示走 toast（不占首页版面）
    if (gateActive) {
      setToast('尚未配置模型：可在模型选择器中选择真实模型，或选「演示模式」体验');
      return;
    }
    setCommitted(text);
    setDraft('');
    // 首页发第一条消息：此刻才创建会话，并进入任务对话页（IA-B5）
    void runTask(text, { navigate: true });
  };

  const applyChip = (prompt: string) => {
    setDraft(prompt);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(prompt.length, prompt.length);
    });
  };

  return (
    <section className="home">
      <header className="home-top">
        <button className="home-avatar" title="打开用户中心" aria-label="打开用户中心" onClick={() => setView('user')}>
          <img className="home-avatar-img" src={avatarUrl} alt="" width={28} height={28} />
        </button>
      </header>

      <div className="home-hero">
        <div className="home-brand" aria-label="Moonstride">
          <img className="home-brand-gif" src={brandGif} alt="Moonstride" draggable={false} />
        </div>

        <h1 className="home-greeting">{greeting()}呀，卡住的代码发来看看。</h1>

        <div className="home-input-wrap">
          <div className="home-input-line">
            <span className="home-input-caret mono">›</span>
            <textarea
              ref={inputRef}
              className="home-input"
              rows={1}
              placeholder={committed ? '继续说，或换个任务…' : `试试：${suggested}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </div>

          <div className="home-tool-row">
            <div className="menu-select" ref={attachWrapRef}>
              <button
                type="button"
                className={`home-tool-btn ${attachMenu ? 'open' : ''}`}
                title="添加图片 / 音频 / 视频 / 文件"
                aria-label="添加附件"
                aria-haspopup="menu"
                aria-expanded={attachMenu}
                onClick={() => setAttachMenu((v) => !v)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" width="15" height="15">
                  <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
                </svg>
              </button>
              {attachMenu ? (
                <div className="menu-select-pop attach-pop" role="menu">
                  {ATTACH_KINDS.map((k) => (
                    <button
                      key={k.id}
                      type="button"
                      role="menuitem"
                      className="menu-select-item"
                      onClick={() => {
                        setAttachMenu(false);
                        void pickAttach(k);
                      }}
                    >
                      <span className="menu-select-check" aria-hidden="true">
                        {k.icon}
                      </span>
                      <span className="menu-select-item-label">{k.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <MenuSelect
              className="home-auth-menu"
              ariaLabel="工具授权"
              title="工具授权"
              value={authMode}
              options={[
                { value: 'auto', label: '始终授权', hint: '工具自动通过' },
                { value: 'confirm', label: '权限确认', hint: '危险操作需确认' },
                { value: 'deny', label: '拒绝工具', hint: '仅纯对话' },
              ]}
              onChange={(v) => void saveConfig(approvalPatch(config, v as 'auto' | 'confirm' | 'deny'))}
            />
            <span className="home-tool-spacer" />
            <ModelMenu
              className="home-model-menu"
              gateTitle={gateActive ? '尚未配置模型——请选择真实模型，或选「演示模式」体验' : '选择模型'}
              value={current ? `${current.provider}:${current.id}` : ''}
              options={mergeModelOptions(models, DEMO_MODEL).map((o) => ({
                value: o.value,
                label: modelLabelOf(o.label, o.value),
              }))}
              effort={String((current as Record<string, unknown> | undefined)?.reasoning_effort ?? '')}
              contextWindow={Number((current as Record<string, unknown> | undefined)?.context_window ?? 0)}
              onModel={(v) => {
                const [provider, id] = v.split(':');
                if (!provider || !id) return;
                const s = specOf(v);
                const efforts = s?.efforts ?? [];
                // 切模型：思考强度/上下文窗口重置为该模型默认（中档 / 最大窗口）
                const effort = efforts.length > 0 ? (efforts.includes('medium') ? 'medium' : efforts[0]) : '';
                const contextWindow = s?.contextOptions?.length ? Math.max(...s.contextOptions) : 0;
                void saveConfig({ model: { provider, id, reasoning_effort: effort, context_window: contextWindow } });
              }}
              onEffort={(v) => {
                const m = (current ?? {}) as Record<string, unknown>;
                void saveConfig({ model: { ...m, reasoning_effort: v } });
              }}
              onContext={(t) => {
                const m = (current ?? {}) as Record<string, unknown>;
                void saveConfig({ model: { ...m, context_window: t } });
              }}
              onOpenKeys={() => setView('settings')}
            />
            {gateActive ? (
              <span className="model-warn-dot" title="尚未配置模型——请选择真实模型，或选「演示模式」体验" aria-hidden="true" />
            ) : null}
            <MicButton
              onTranscript={(t) => {
                setDraft((d) => (d && !d.endsWith(' ') ? `${d} ${t}` : d + t).slice(0, 4000));
              }}
            />
            <button className="home-send" title="发送 (Enter)" aria-label="发送" onClick={submit} disabled={!draft.trim()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>

        <div className="home-context-bar" aria-label="工作区上下文" ref={ctxWrapRef}>
          <div className="ctx-menu-wrap">
            <button
              type="button"
              className="home-ctx-item home-ctx-btn"
              title="选择工作区文件夹"
              aria-haspopup="menu"
              aria-expanded={ctxMenu === 'workspace'}
              onClick={() => setCtxMenu((m) => (m === 'workspace' ? null : 'workspace'))}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" width="13" height="13">
                <path d="M3 7.5h6l2 2.5h10v9.5H3z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
              <span className="ctx-label">{workspaceLabel}</span>
              <svg viewBox="0 0 24 24" aria-hidden="true" width="10" height="10" className="ctx-caret">
                <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {ctxMenu === 'workspace' ? (
              <div className="ctx-menu" role="menu">
                <div className="ctx-menu-hint">当前：{workspaceLabel}</div>
                <button type="button" role="menuitem" className="ctx-menu-item" onClick={() => void pickWorkspaceFolder()}>
                  选择文件夹…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="ctx-menu-item"
                  onClick={() => {
                    setWorkspaceLabel(workspaceName(health));
                    try {
                      localStorage.removeItem('moonstride.workspace');
                    } catch {
                      /* ignore */
                    }
                    setCtxMenu(null);
                  }}
                >
                  恢复默认工作区
                </button>
              </div>
            ) : null}
          </div>

          <div className="ctx-menu-wrap">
            <button
              type="button"
              className="home-ctx-item home-ctx-btn"
              title="切换运行环境"
              aria-haspopup="menu"
              aria-expanded={ctxMenu === 'env'}
              onClick={() => setCtxMenu((m) => (m === 'env' ? null : 'env'))}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" width="13" height="13">
                <rect x="4" y="6" width="16" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M8 20h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <span className="ctx-label">{envMode === 'local' ? '本地' : '云端'}</span>
              <svg viewBox="0 0 24 24" aria-hidden="true" width="10" height="10" className="ctx-caret">
                <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {ctxMenu === 'env' ? (
              <div className="ctx-menu" role="menu">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={envMode === 'local'}
                  className={`ctx-menu-item ${envMode === 'local' ? 'on' : ''}`}
                  onClick={() => {
                    setEnvMode('local');
                    try {
                      localStorage.setItem('moonstride.env', 'local');
                    } catch {
                      /* ignore */
                    }
                    setCtxMenu(null);
                  }}
                >
                  本地环境
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={envMode === 'cloud'}
                  className="ctx-menu-item"
                  onClick={() => {
                    setCtxMenu(null);
                    setNotice('云端环境正在开发中');
                    window.setTimeout(() => setNotice(''), 2200);
                  }}
                >
                  云端环境
                  <span className="ctx-menu-tag">开发中</span>
                </button>
              </div>
            ) : null}
          </div>

          {notice ? (
            <div className="ctx-notice" role="status">
              {notice}
            </div>
          ) : null}
        </div>

        <div className="home-next">
          <div className="home-next-label">接着做</div>
          <div className="home-next-rows">
            {nextUps.length === 0 ? (
              <div className="home-next-empty">还没有任务——上面输入一句话即可开始。</div>
            ) : (
              nextUps.map((n) => (
                <button key={n.id} className="home-next-row lift" onClick={() => selectSession(n.id)}>
                  <span className={`status-dot ${n.running ? 'dot-blue' : 'dot-gray'}`} />
                  <span className="home-next-title">{n.title}</span>
                  <span className="home-next-meta mono">
                    {n.running
                      ? `${n.percent}% · 第 ${Math.min((n.plan?.done ?? 0) + 1, n.plan?.total || 1)} 步`
                      : n.hasItems
                        ? '已完成 · 待查看'
                        : '未开始'}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="home-chips">
          {QUICK_CHIPS.map((c) => (
            <button key={c.label} className="home-chip lift" onClick={() => applyChip(c.prompt)}>
              {c.label}
            </button>
          ))}
          <button className="home-chip home-chip-more lift" title="更多快捷指令" onClick={() => setView('console')}>
            ›
          </button>
        </div>
      </div>

      <footer className="home-foot">
        <span className={`conn-chip conn-${connection}`}>
          <span className="conn-dot" /> {connection === 'open' ? 'connected' : connection === 'connecting' ? 'connecting' : 'offline'}
          {isMock ? ' · MOCK' : ''}
        </span>
        <span className="home-foot-right mono">
          {gateActive ? (
            <span className="home-foot-nomodel">未配置模型 · 请在设置 → 用量与模型中配置</span>
          ) : (
            <>
              tokens {fmtTokens(totalTokens)} <span className="home-status-sep">·</span> cost {fmtCost(totalCost)}
              {isDemoModel(current) ? <span className="home-status-sep"> · 演示模型</span> : null}
            </>
          )}
        </span>
      </footer>
      {toast ? <Toast message={toast} onClose={() => setToast('')} /> : null}
    </section>
  );
}
