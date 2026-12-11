/**
 * 控制台（线框图 2）：任务驾驶舱。
 * 顶行：控制台 + 计数徽点（运行中/待审批/队列，真实会话与 approval/queue）+ 今日统计
 * （trace/list 聚合，降级用运行时 turn_end 累计）。
 * 分区：运行中（#id 标题 当前工具 · 进度条（plan 步数）· 耗时 · 费用 · attach/pause/kill）、
 * 等待你审批（左橙线块 + 警示行 + 拒绝/批准并继续 → approval/respond）、
 * 队列（pending turn 会话，流式小字）。
 * 底部命令栏：harness › run「描述任务」· attach #n · approve #n · pause/kill #n · / 技能，
 * 回车执行，↑↓ 历史。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, type ApprovalState } from '../state/store';
import {
  argSummary,
  fmtClock,
  fmtCost,
  lastTextOf,
  lastToolOf,
  planProgressOf,
  parseCommand,
  sessionLabel,
  sessionNum,
  type Command,
} from '../lib/cockpit';
import { workspaceName } from '../lib/kernel-config';
import { RunsTimeline } from './RunsPage';
import { useModelGate } from './ModelGate';

/** 警示行文案（按风险档位，务实短句）。 */
function warnLine(a: ApprovalState): string {
  const head = a.risk === 'dangerous' ? '不可逆操作' : a.risk === 'elevated' ? '修改型操作' : '需人工确认';
  return `! ${head}${a.reason ? ` · ${a.reason.slice(0, 24)}` : ''}`;
}

export function ConsolePage() {
  const {
    sessions,
    itemsBySession,
    runningBySession,
    sessionMeta,
    approvals,
    respondApproval,
    selectSession,
    runTask,
    interruptSession,
    tracesBySession,
    loadTraces,
    health,
    connection,
    isMock,
    setView,
  } = useApp();

  const [now, setNow] = useState(Date.now());
  const [killed, setKilled] = useState<Record<string, boolean>>({});
  /** 运行记录并入控制台：驾驶舱 / 运行记录 两个视图 */
  const [conView, setConView] = useState<'cockpit' | 'runs'>('cockpit');
  const [cmd, setCmd] = useState('');
  const { gateActive } = useModelGate();
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [cmdError, setCmdError] = useState('');
  const cmdRef = useRef<HTMLInputElement | null>(null);

  // 计时器：有运行中会话时每秒刷新（耗时列 tabular-nums 平滑走秒）
  const anyRunning = Object.values(runningBySession).some(Boolean);
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);

  // 今日统计：trace/list 聚合（每个会话拉一次，按 ts 日期过滤）
  useEffect(() => {
    for (const s of sessions) void loadTraces(s.session_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.length]);

  const today = useMemo(() => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const t0 = startOfDay.getTime();
    let runs = 0;
    let cost = 0;
    let fromTrace = false;
    for (const s of sessions) {
      for (const ev of tracesBySession[s.session_id] ?? []) {
        if (ev.kind !== 'turn_end') continue;
        const ts = Date.parse(ev.ts);
        if (Number.isNaN(ts) || ts < t0) continue;
        fromTrace = true;
        runs += 1;
        const data = ev.data as Record<string, unknown>;
        cost += typeof data.cost_usd === 'number' ? data.cost_usd : 0;
      }
    }
    if (!fromTrace) {
      // 降级：trace 不可用时用本次运行 turn_end 累计
      for (const m of Object.values(sessionMeta)) {
        runs += m.turns;
        cost += m.costUsd;
      }
    }
    return { runs, cost };
  }, [sessions, tracesBySession, sessionMeta]);

  const rows = useMemo(
    () =>
      sessions.map((s) => {
        const items = itemsBySession[s.session_id] ?? [];
        const meta = sessionMeta[s.session_id];
        const running = Boolean(runningBySession[s.session_id]);
        const queued = Boolean(meta?.queued) && !running;
        const plan = planProgressOf(items);
        const tool = lastToolOf(items);
        return {
          session: s,
          running,
          queued,
          plan,
          tool,
          elapsedMs: meta?.startedAt ? now - meta.startedAt : 0,
          costUsd: meta?.costUsd ?? 0,
          preview: lastTextOf(items),
        };
      }),
    [sessions, itemsBySession, runningBySession, sessionMeta, now],
  );

  const runningRows = rows.filter((r) => r.running && !killed[r.session.session_id]);
  const queuedOrKilled = rows.filter((r) => r.queued || killed[r.session.session_id]);

  /** 命令栏执行（真解析，见 lib/cockpit.parseCommand）。 */
  const execCmd = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    setHistory((h) => [text, ...h].slice(0, 50));
    setHistIdx(-1);
    setCmd('');
    setCmdError('');
    const command: Command = parseCommand(text);
    const findByNum = (num: number) => sessions.find((s) => sessionNum(s.session_id) === num);

    switch (command.kind) {
      case 'run':
        // 模型真实性门禁：未配置模型时拦截 run
        if (gateActive) {
          setCmdError('尚未配置模型——请到设置 → 用量与模型配置，或先用演示模式体验');
          break;
        }
        void runTask(command.text);
        break;
      case 'attach': {
        const target = findByNum(command.num);
        if (target) selectSession(target.session_id);
        else setCmdError(`没有编号 ${command.num} 的任务`);
        break;
      }
      case 'approve': {
        const target = findByNum(command.num);
        const approval = target ? approvals.find((a) => a.session_id === target.session_id) : approvals[0];
        if (approval) void respondApproval(approval.call_id, 'once');
        else setCmdError(`#${command.num} 没有待审批请求`);
        break;
      }
      case 'pause': {
        const target = findByNum(command.num);
        if (target) void interruptSession(target.session_id);
        else setCmdError(`没有编号 ${command.num} 的任务`);
        break;
      }
      case 'kill': {
        const target = findByNum(command.num);
        if (target) {
          void interruptSession(target.session_id);
          setKilled((k) => ({ ...k, [target.session_id]: true }));
        } else setCmdError(`没有编号 ${command.num} 的任务`);
        break;
      }
      case 'skills':
        setView('skills');
        break;
      default:
        setCmdError(`无法识别：${text}（支持 run / attach / approve / pause / kill / / 技能）`);
    }
  };

  return (
    <section className="console">
      <header className="con-head">
        <h1 className="con-title">控制中心</h1>
        <div className="con-view-seg" role="tablist" aria-label="控制台视图">
          <button
            role="tab"
            aria-selected={conView === 'cockpit'}
            className={`con-view-btn ${conView === 'cockpit' ? 'active' : ''}`}
            onClick={() => setConView('cockpit')}
          >
            驾驶舱
          </button>
          <button
            role="tab"
            aria-selected={conView === 'runs'}
            className={`con-view-btn ${conView === 'runs' ? 'active' : ''}`}
            onClick={() => setConView('runs')}
          >
            运行记录
          </button>
        </div>
        {conView === 'cockpit' ? (
          <div className="con-badges mono">
            <span className="con-badge">
              <span className="status-dot dot-blue" /> 运行中 {runningRows.length}
            </span>
            <span className="con-badge">
              <span className="status-dot dot-orange" /> 待审批 {approvals.length}
            </span>
            <span className="con-badge">
              <span className="status-dot dot-gray" /> 队列 {queuedOrKilled.length}
            </span>
          </div>
        ) : null}
        <div className="con-today mono">
          今日 {today.runs} runs <span className="home-status-sep">·</span> {fmtCost(today.cost)}
        </div>
      </header>

      <div className="con-scroll">
        {conView === 'runs' ? (
          <RunsTimeline />
        ) : (
        <>
        <div className="con-section">
          <div className="con-section-label">运行中</div>
          {runningRows.length === 0 ? (
            <div className="con-empty">当前没有运行中的任务——用下方命令栏 run「描述任务」开始。</div>
          ) : (
            runningRows.map((r) => (
              <div key={r.session.session_id} className="con-row" data-flip-id={`run-${r.session.session_id}`}>
                <span className="con-row-id mono">{sessionLabel(r.session.session_id)}</span>
                <div className="con-row-main">
                  <div className="con-row-line">
                    <span className="con-row-title">{r.session.title || '未命名任务'}</span>
                    {r.tool ? (
                      <span className="con-row-tool mono">
                        {r.tool.tool}({argSummary(r.tool.args_preview)})
                      </span>
                    ) : null}
                  </div>
                  <div className="con-row-progress" aria-hidden="true">
                    <i
                      style={{
                        ['--p' as string]: r.plan && r.plan.total > 0 ? String(r.plan.done / r.plan.total) : '0.18',
                      }}
                    />
                  </div>
                </div>
                <span className="con-row-elapsed mono num">{fmtClock(r.elapsedMs)}</span>
                <span className="con-row-cost mono num">{fmtCost(r.costUsd)}</span>
                <span className="con-row-actions">
                  <button className="con-act lift" onClick={() => selectSession(r.session.session_id)}>
                    attach
                  </button>
                  <span className="con-act-sep">·</span>
                  <button
                    className="con-act lift"
                    onClick={() => void interruptSession(r.session.session_id)}
                    title="session/interrupt"
                  >
                    pause
                  </button>
                  <span className="con-act-sep">·</span>
                  <button
                    className="con-act con-act-kill lift"
                    title="interrupt + 终止标记"
                    onClick={() => {
                      void interruptSession(r.session.session_id);
                      setKilled((k) => ({ ...k, [r.session.session_id]: true }));
                    }}
                  >
                    kill
                  </button>
                </span>
              </div>
            ))
          )}
        </div>

        <div className="con-section">
          <div className="con-section-label">等待你审批</div>
          {approvals.length === 0 ? (
            <div className="con-empty">没有待审批的请求。</div>
          ) : (
            approvals.map((a) => (
              <div key={a.call_id} className="con-approval">
                <div className="con-approval-head">
                  <span className="mono">
                    <span className="con-row-id">{sessionLabel(a.session_id)}</span>
                    <span className="con-approval-sep"> · </span>
                    {sessions.find((s) => s.session_id === a.session_id)?.title ?? '任务'}
                  </span>
                  <span className="con-approval-req">
                    请求执行 <code className="mono">{a.args_preview.slice(0, 60)}</code>
                  </span>
                </div>
                <div className="con-approval-warn">{warnLine(a)}</div>
                <div className="con-approval-actions">
                  <button className="btn btn-ghost btn-sm lift" onClick={() => void respondApproval(a.call_id, 'deny')}>
                    拒绝
                  </button>
                  <button className="btn btn-primary btn-sm lift" onClick={() => void respondApproval(a.call_id, 'once')}>
                    批准并继续
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="con-section">
          <div className="con-section-label">队列</div>
          {queuedOrKilled.length === 0 ? (
            <div className="con-empty">队列为空。</div>
          ) : (
            <div className="con-queue-line mono">
              {queuedOrKilled.map((r) => (
                <button key={r.session.session_id} className="con-queue-item lift" onClick={() => selectSession(r.session.session_id)}>
                  <span className="con-row-id">{sessionLabel(r.session.session_id)}</span> {r.session.title || '未命名任务'}
                  <span className="con-queue-preview">
                    {' '}
                    {killed[r.session.session_id] ? '已终止' : r.preview || '等待执行…'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        </>
        )}
      </div>

      <div className="cmd-bar glass">
        <div className="cmd-line">
          <span className="cmd-prefix mono">harness</span>
          <span className="cmd-chevron">›</span>
          <input
            ref={cmdRef}
            className="cmd-input mono"
            placeholder={'run「描述任务」· attach #1042 · approve #1040'}
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                execCmd(cmd);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const next = Math.min(history.length - 1, histIdx + 1);
                if (next >= 0) {
                  setHistIdx(next);
                  setCmd(history[next]);
                }
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = histIdx - 1;
                setHistIdx(next);
                setCmd(next >= 0 ? history[next] : '');
              }
            }}
          />
        </div>
        <div className="cmd-foot">
          <span className="cmd-hint mono">
            run <span className="home-status-sep">·</span> attach <span className="home-status-sep">·</span> approve{' '}
            <span className="home-status-sep">·</span> pause <span className="home-status-sep">·</span> kill{' '}
            <span className="home-status-sep">·</span> / 技能
          </span>
          {cmdError ? <span className="cmd-error">{cmdError}</span> : null}
          <span className="cmd-right mono">
            <span className={`conn-dot conn-${connection}`} /> kernel {health ? 'connected' : isMock ? 'mock' : 'offline'}
            <span className="home-status-sep"> · </span>
            {workspaceName(health)}
          </span>
        </div>
      </div>
    </section>
  );
}
