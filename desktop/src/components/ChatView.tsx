/**
 * 任务对话页（线框图 1）：
 * 顶部任务行（#序号 标题 · attached · 第 x/N 步 + 耗时/费用 + detach/pause）；
 * 转录紧凑化：用户指令带元信息行、助手短句（流式微淡入）、工具单行
 * （✓ name(参数摘要) · 结果摘要 · 耗时，点击展开）、文件写入 mono 预览块 + 绿加号摘要行、
 * 计划卡融入「第 x/N 步」、内联审批块（左橙线，拒绝/修改后批准/批准）、暂停态行；
 * 底部上下文输入（#id › 追加指令，或 approve 批准当前请求…）。
 * 长会话性能：分页渲染（默认 120 条，顶部「加载更早」），行组件 memo 化。
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, type ApprovalState, type ChatItem, type ToolCardData } from '../state/store';
import { MarkdownBlocks } from './MarkdownBlocks';
import { PlanCard } from './PlanCard';
import { DemoBadge, Toast, MicButton, useModelGate } from './ModelGate';
import { speak } from '../lib/voice';
import {
  argSummary,
  filePreviewOf,
  fmtClock,
  fmtCost,
  fmtDurationMs,
  fmtTimeOfDay,
  planProgressOf,
  resultSummary,
} from '../lib/cockpit';
import { workspaceName } from '../lib/kernel-config';

const PAGE_SIZE = 120;

/* ---------------- 工具单行（✓ name(参数) · 结果 · 耗时，点击展开） ---------------- */

const ToolLine = memo(function ToolLine({ card, onToggle }: { card: ToolCardData; onToggle: (id: string) => void }) {
  const preview = filePreviewOf(card);
  return (
    <div className={`tool-line tool-line-${card.status}`} data-expanded={card.expanded}>
      <button className="tool-line-head" onClick={() => onToggle(card.call_id)} aria-expanded={card.expanded}>
        <span className={`tool-line-status tool-status-${card.status}`} key={card.status}>
          {card.status === 'running' ? (
            <span className="tool-spinner" />
          ) : card.status === 'ok' ? (
            <svg viewBox="0 0 24 24" aria-hidden="true" className="tool-check">
              <path
                className="tool-check-path"
                d="M5 12.5l4.2 4.2L19 7"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <span className="tool-line-x">✕</span>
          )}
        </span>
        <span className="tool-line-name">{card.tool}</span>
        {argSummary(card.args_preview) ? <span className="tool-line-arg mono">({argSummary(card.args_preview)})</span> : null}
        {card.result_preview ? (
          <>
            <span className="tool-line-sep">·</span>
            <span className="tool-line-result">{resultSummary(card.result_preview)}</span>
          </>
        ) : null}
        {card.duration_ms !== null ? (
          <>
            <span className="tool-line-sep">·</span>
            <span className="tool-line-dur mono num">{fmtDurationMs(card.duration_ms)}</span>
          </>
        ) : null}
      </button>
      {preview ? (
        <div className="file-preview">
          <div className="file-preview-name mono">{preview.filename}</div>
          {preview.lines.map((l, i) => (
            <div key={i} className="file-preview-line">
              <span className="file-preview-plus">+</span> {l}
            </div>
          ))}
        </div>
      ) : null}
      <div className="tool-line-body">
        <div className="tool-line-body-inner">
          <div className="tool-label">参数</div>
          <pre className="tool-line-pre mono">{card.args_preview}</pre>
          {card.result_preview ? (
            <>
              <div className="tool-label">结果</div>
              <pre className="tool-line-pre mono">{card.result_preview}</pre>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
});

/* ---------------- 内联审批块（左橙线 · 三决策） ---------------- */

function InlineApproval({
  approval,
  onRespond,
}: {
  approval: ApprovalState;
  onRespond: (id: string, d: 'deny' | 'once', note?: string) => void;
}) {
  const [modifying, setModifying] = useState(false);
  const [edited, setEdited] = useState('');
  const warn =
    approval.risk === 'dangerous'
      ? '! 不可逆操作 · 请确认参数'
      : approval.risk === 'elevated'
        ? '! 修改型操作 · 请核对参数'
        : `! ${approval.reason || '需人工批准'}`;
  return (
    <div className="approval-inline">
      <div className="approval-inline-req">
        请求执行 <code className="mono">{approval.args_preview}</code>{' '}
        <span className="approval-inline-tag">· 需人工批准</span>
      </div>
      <div className="approval-inline-warn">{warn}</div>
      {modifying ? (
        <div className="approval-inline-edit">
          <input
            className="approval-inline-input mono"
            value={edited || approval.args_preview}
            onChange={(e) => setEdited(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onRespond(approval.call_id, 'once', edited || approval.args_preview);
              }
            }}
          />
          <button
            className="btn btn-primary btn-sm lift"
            onClick={() => onRespond(approval.call_id, 'once', edited || approval.args_preview)}
          >
            确认批准
          </button>
        </div>
      ) : (
        <div className="approval-inline-actions">
          <button className="btn btn-ghost btn-sm lift" onClick={() => onRespond(approval.call_id, 'deny')}>
            拒绝
          </button>
          <button className="btn btn-ghost btn-sm lift" onClick={() => setModifying(true)}>
            修改后批准
          </button>
          <button className="btn btn-primary btn-sm lift" onClick={() => onRespond(approval.call_id, 'once')}>
            批准
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------------- 转录行 ---------------- */

const ItemView = memo(function ItemView({
  item,
  workspace,
  onToggleTool,
  onTogglePlan,
  onTogglePlanStep,
}: {
  item: ChatItem;
  workspace: string;
  onToggleTool: (id: string) => void;
  onTogglePlan: (id: string) => void;
  onTogglePlanStep: (id: string, step: number) => void;
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="chat-row chat-row-user">
          <div className="user-instr">
            <span className="user-instr-caret">›</span>
            <div className="user-instr-body">
              <div className="user-instr-text">{item.text}</div>
              <div className="user-instr-meta mono">
                {fmtTimeOfDay(item.ts)} <span className="home-status-sep">·</span> 手动输入{' '}
                <span className="home-status-sep">·</span> 工作区{workspace && workspace !== '工作区' ? ` ${workspace}` : ''}
              </div>
            </div>
          </div>
        </div>
      );
    case 'assistant':
      return (
        <div className="chat-row chat-row-assistant">
          <div className="assistant-body">
            <MarkdownBlocks text={item.text} />
            {item.streaming ? <span className="stream-caret" aria-hidden="true" /> : null}
          </div>
        </div>
      );
    case 'tool':
      return (
        <div className="chat-row chat-row-tool">
          <ToolLine card={item.card} onToggle={onToggleTool} />
        </div>
      );
    case 'plan':
      return (
        <div className="chat-row chat-row-plan">
          <PlanCard itemId={item.id} plan={item.plan} onToggle={onTogglePlan} onToggleStep={onTogglePlanStep} />
        </div>
      );
    case 'skill':
      return (
        <div className="chat-row chat-row-badge">
          <span className="skill-badge" title={`技能 ${item.skill.skillName} 已应用到回合 ${item.skill.turnId}`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            技能已应用
            <span className="skill-badge-name">{item.skill.skillName}</span>
          </span>
        </div>
      );
    case 'badge':
      return (
        <div className="chat-row chat-row-badge">
          <span className="mem-badge" title={`memory #${item.badge.memId}`}>
            <span className="mem-badge-dot" /> 记忆已写入 · {item.badge.type}
            <span className="mem-badge-summary">{item.badge.summary}</span>
          </span>
        </div>
      );
    case 'status':
      return (
        <div className="chat-row chat-row-status">
          <span className="status-hint">{item.text}</span>
        </div>
      );
    case 'error':
      return (
        <div className="chat-row chat-row-error">
          <div className="error-item">{item.message}</div>
        </div>
      );
    default:
      return null;
  }
});

/* ---------------- 页面 ---------------- */

export function ChatView() {
  const {
    items,
    running,
    send,
    interrupt,
    toggleToolCard,
    togglePlan,
    togglePlanStep,
    activeSessionId,
    sessions,
    sessionMeta,
    approvals,
    respondApproval,
    setView,
    health,
    interruptSession,
    groups,
    loadGroups,
    config,
  } = useApp();
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState(PAGE_SIZE);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const empty = items.length === 0;

  const session = sessions.find((s) => s.session_id === activeSessionId);
  const meta = activeSessionId ? sessionMeta[activeSessionId] : undefined;
  const plan = planProgressOf(items);
  const myApprovals = activeSessionId ? approvals.filter((a) => a.session_id === activeSessionId) : [];
  /** 所属圆桌小组（头部徽标，IA-D10） */
  const myGroup = activeSessionId ? groups.find((g) => g.session_ids.includes(activeSessionId)) : undefined;
  /** 等待审批 = 内核阻塞在 approval_request，进程保留中 */
  const awaiting = myApprovals.length > 0;
  const paused = awaiting;
  const [now, setNow] = useState(Date.now());

  // 运行走秒（顶部 01:38 · ¥0.31）
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // 圆桌小组徽标：拉取小组列表（groups/* 不支持时静默降级）
  useEffect(() => {
    void loadGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 语音朗读（voice.tts_enabled 时朗读助手回复，voice.rate 生效；每个回复只朗读一次）
  const spokenRef = useRef<Set<string>>(new Set());
  const voiceCfg = (config as Record<string, unknown> | undefined)?.voice as { tts_enabled?: boolean; rate?: number } | undefined;
  useEffect(() => {
    if (!voiceCfg?.tts_enabled) return;
    const last = [...items].reverse().find((it) => it.kind === 'assistant' && !it.streaming);
    if (last && last.kind === 'assistant' && !spokenRef.current.has(last.id) && last.text.trim()) {
      spokenRef.current.add(last.id);
      speak(last.text, voiceCfg.rate ?? 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, voiceCfg?.tts_enabled, voiceCfg?.rate]);

  const hidden = Math.max(0, items.length - page);
  const visible = useMemo(() => (hidden > 0 ? items.slice(hidden) : items), [items, hidden]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  useEffect(() => {
    setPage(PAGE_SIZE);
  }, [activeSessionId]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const { gateActive } = useModelGate();
  const [toast, setToast] = useState('');

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    // 模型真实性门禁：未配置模型时拦截发送——提示走 toast（不占版面）
    if (gateActive) {
      setToast('尚未配置模型：可在设置 → 用量与模型配置，或选「演示模式」体验');
      return;
    }
    stickRef.current = true;
    setDraft('');
    void send(text);
  };

  const onRespond = (callId: string, d: 'deny' | 'once', note?: string) => {
    void respondApproval(callId, d, note);
    stickRef.current = true;
  };

  return (
    <section className="task-view">
      <header className="task-head">
        <div className="task-head-left">

          <span className="task-title">{session?.title || '未命名任务'}</span>
          <DemoBadge />
          {myGroup ? (
            <span className="task-group-badge mono" title={`所属圆桌小组：${myGroup.name}`}>
              ◈ {myGroup.name}
            </span>
          ) : null}
          <span className="task-attached mono">
            {awaiting ? 'paused' : running ? 'attached' : 'detached'} <span className="home-status-sep">·</span>{' '}
            {plan
              ? `第 ${Math.min(plan.done + (plan.done < plan.total ? 1 : 0), plan.total || 1)} / ${plan.total} 步`
              : '未开始'}
          </span>
        </div>
        <div className="task-head-right mono">
          <span className="num">{fmtClock(meta?.startedAt && running ? now - meta.startedAt : meta?.durationMs ?? 0)}</span>
          <span className="home-status-sep"> · </span>
          <span className="num">{fmtCost(meta?.costUsd ?? 0)}</span>
          <button className="con-act lift" title="回到控制中心" onClick={() => setView('console')}>
            detach
          </button>
          <button
            className="con-act lift"
            title="session/interrupt"
            onClick={() => {
              if (activeSessionId) void interruptSession(activeSessionId);
              else void interrupt();
            }}
          >
            pause
          </button>
        </div>
      </header>

      <div className="chat-scroll task-scroll" ref={scrollRef} onScroll={onScroll}>
        {empty ? (
          <div className="task-empty">从下方输入第一条指令开始。</div>
        ) : (
          <>
            {hidden > 0 ? (
              <button className="load-earlier" onClick={() => setPage((p) => p + PAGE_SIZE)}>
                加载更早的 {Math.min(hidden, PAGE_SIZE)} 条（共 {hidden} 条未显示）
              </button>
            ) : null}
            {visible.map((item) => (
              <ItemView
                key={item.id}
                item={item}
                workspace={workspaceName(health)}
                onToggleTool={toggleToolCard}
                onTogglePlan={togglePlan}
                onTogglePlanStep={togglePlanStep}
              />
            ))}
          </>
        )}

        {myApprovals.map((a) => (
          <InlineApproval key={a.call_id} approval={a} onRespond={onRespond} />
        ))}

        {paused ? (
          <div className="paused-row">
            <span className="paused-icon">‖</span> 已暂停，等待你的批准 <span className="home-status-sep">·</span> 进程保留中
          </div>
        ) : null}
      </div>

      <div className="ctx-bar">
        <span className="ctx-chevron">›</span>
        <input
          ref={inputRef}
          className="ctx-input"
          placeholder={
            myApprovals.length > 0 ? '追加指令，或 approve 批准当前请求…' : running ? '追加指令…' : '追加指令，回车发送…'
          }
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              const t = draft.trim();
              if (t === 'approve' && myApprovals.length > 0) {
                setDraft('');
                onRespond(myApprovals[0].call_id, 'once');
              } else {
                submit();
              }
            }
          }}
        />
        <MicButton
          onTranscript={(t) => {
            setDraft((d) => (d && !d.endsWith(' ') ? `${d} ${t}` : d + t).slice(0, 4000));
          }}
        />
      </div>
      {toast ? <Toast message={toast} onClose={() => setToast('')} /> : null}
    </section>
  );
}
