/**
 * 右侧活动栏：后台任务 · 进度 · Subagents。
 * 与左侧功能区相对——这里只展示运行状态，不承载导航。
 */
import { useMemo, useState } from 'react';
import { useApp } from '../state/store';

function SectionHead({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="rail-section-head" onClick={onToggle} aria-expanded={open}>
      <span>{label}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true" width="12" height="12" className={`rail-chevron ${open ? 'open' : ''}`}>
        <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

function CheckIcon() {
  return (
    <span className="rail-check" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="12" height="12">
        <circle cx="12" cy="12" r="10" fill="currentColor" />
        <path d="M7.5 12.5l3 3 6-6.5" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export function RightRail() {
  const { sessions, runningBySession, sessionMeta, itemsBySession, activeSessionId, selectSession, archivedIds } = useApp();
  const [open, setOpen] = useState({ tasks: true, plan: true, agents: true });

  const tasks = useMemo(() => {
    return sessions
      .filter((s) => !archivedIds.includes(s.session_id))
      .slice(0, 6)
      .map((s) => {
        const running = Boolean(runningBySession[s.session_id]);
        return {
          id: s.session_id,
          title: s.title || '未命名会话',
          running,
          meta: sessionMeta[s.session_id],
        };
      });
  }, [sessions, runningBySession, sessionMeta, archivedIds]);

  /** 进度：当前/最近会话的计划步骤 */
  const plan = useMemo(() => {
    const ids = activeSessionId ? [activeSessionId] : sessions.slice(0, 1).map((s) => s.session_id);
    for (const id of ids) {
      const items = itemsBySession[id] ?? [];
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].kind === 'plan') {
          const p = items[i] as { plan: { steps: Array<{ text: string; done: boolean }> } };
          return p.plan.steps.map((st) => ({ text: st.text, done: st.done }));
        }
      }
    }
    return [];
  }, [itemsBySession, activeSessionId, sessions]);

  /** Subagents：由工具/技能流水近似（有则列，无则空） */
  const agents = useMemo(() => {
    const id = activeSessionId ?? sessions[0]?.session_id;
    const items = id ? itemsBySession[id] ?? [] : [];
    const rows: Array<{ id: string; label: string; done: boolean }> = [];
    for (const it of items.slice(-12)) {
      if (it.kind === 'tool') {
        rows.push({ id: it.id, label: (it.card as { name?: string }).name ?? '工具任务', done: true });
      } else if (it.kind === 'skill') {
        rows.push({ id: it.id, label: (it as { skill?: { skillName?: string } }).skill?.skillName ?? '技能任务', done: true });
      }
    }
    return rows.slice(0, 8);
  }, [itemsBySession, activeSessionId, sessions]);

  const runningCount = tasks.filter((t) => t.running).length;

  return (
    <aside className="right-rail" aria-label="后台活动">
      <div className="rail-scroll">
        <section className="rail-section">
          <SectionHead
            label={runningCount > 0 ? `后台任务 · ${runningCount}` : '后台任务'}
            open={open.tasks}
            onToggle={() => setOpen((v) => ({ ...v, tasks: !v.tasks }))}
          />
          {open.tasks ? (
            <ul className="rail-list">
              {tasks.length === 0 ? (
                <li className="rail-empty">暂无后台任务</li>
              ) : (
                tasks.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="rail-task" onClick={() => selectSession(t.id)} title={t.title}>
                      <span className="rail-task-title">{t.title}</span>
                      <span className={`rail-dot ${t.running ? 'run' : 'idle'}`} title={t.running ? '运行中' : '空闲'} />
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </section>

        <section className="rail-section">
          <SectionHead label="进度" open={open.plan} onToggle={() => setOpen((v) => ({ ...v, plan: !v.plan }))} />
          {open.plan ? (
            <ul className="rail-list">
              {plan.length === 0 ? (
                <li className="rail-empty">暂无计划进度</li>
              ) : (
                plan.map((st, i) => (
                  <li key={i} className={`rail-progress ${st.done ? 'done' : ''}`}>
                    {st.done ? (
                      <CheckIcon />
                    ) : (
                      <span className="rail-check idle" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="12" height="12">
                          <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
                        </svg>
                      </span>
                    )}
                    <span className="rail-progress-text">{st.text}</span>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </section>

        <section className="rail-section">
          <SectionHead label="Subagents" open={open.agents} onToggle={() => setOpen((v) => ({ ...v, agents: !v.agents }))} />
          {open.agents ? (
            <ul className="rail-list">
              {agents.length === 0 ? (
                <li className="rail-empty">暂无子代理</li>
              ) : (
                agents.map((a) => (
                  <li key={a.id} className="rail-agent">
                    <span className="rail-agent-avatar" aria-hidden="true">
                      S
                    </span>
                    <span className="rail-agent-label">{a.label}</span>
                    {a.done ? <CheckIcon /> : null}
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
