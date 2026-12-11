/**
 * 运行记录（并入控制台的区块/视图）：trace/list 时间线聚合——按会话分组、
 * 新→旧展示每个事件（ts · kind · 摘要）。真实数据，没有则空态。
 */
import { useEffect, useMemo } from 'react';
import { useApp } from '../state/store';
import { fmtTimeOfDay, sessionLabel } from '../lib/cockpit';

const KIND_LABEL: Record<string, string> = {
  turn_start: '回合开始',
  turn_end: '回合结束',
  tool_call_start: '工具调用',
  tool_call_end: '工具结束',
  approval_request: '请求审批',
  assistant_message: '助手输出',
  memory_written: '记忆写入',
  skill_applied: '技能应用',
  plan_update: '计划更新',
  error: '错误',
};

function evSummary(kind: string, data: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, 60) : '');
  if (kind === 'tool_call_start' || kind === 'tool_call_end') {
    return `${s(data.tool)}${data.args_preview ? ` · ${s(data.args_preview)}` : ''}`;
  }
  if (kind === 'assistant_message') return s(data.text);
  if (kind === 'memory_written') return s(data.summary);
  if (kind === 'plan_update') return Array.isArray(data.steps) ? `${data.steps.length} 步` : '';
  if (kind === 'turn_end') {
    const usage = data.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    return `usage ${usage?.input_tokens ?? 0}+${usage?.output_tokens ?? 0} · cost ${typeof data.cost_usd === 'number' ? data.cost_usd.toFixed(4) : '—'}`;
  }
  if (kind === 'error') return s(data.message);
  return s(data.text ?? data.summary ?? '');
}

export function RunsTimeline() {
  const { sessions, tracesBySession, loadTraces, selectSession } = useApp();

  useEffect(() => {
    for (const s of sessions) void loadTraces(s.session_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.length]);

  const groups = useMemo(
    () =>
      sessions
        .map((s) => ({
          session: s,
          events: [...(tracesBySession[s.session_id] ?? [])].reverse(),
        }))
        .filter((g) => g.events.length > 0),
    [sessions, tracesBySession],
  );

  return (
    <div className="runs-page">
      {groups.length === 0 ? (
        <div className="page-empty">还没有运行轨迹。发起一次任务后，这里会按会话展示完整时间线。</div>
      ) : (
        groups.map((g) => (
          <div key={g.session.session_id} className="runs-group">
            <button className="runs-group-head lift" onClick={() => selectSession(g.session.session_id)}>
              <span className="mono runs-group-id">{sessionLabel(g.session.session_id)}</span>
              <span className="runs-group-title">{g.session.title || '未命名任务'}</span>
              <span className="runs-group-count mono num">{g.events.length} 条</span>
            </button>
            <ul className="runs-timeline">
              {g.events.map((ev, i) => (
                <li key={`${ev.ts}-${i}`} className="runs-item">
                  <span className="runs-ts mono num">{fmtTimeOfDay(Date.parse(ev.ts) || Date.now())}</span>
                  <span className={`runs-kind runs-kind-${ev.kind}`}>{KIND_LABEL[ev.kind] ?? ev.kind}</span>
                  <span className="runs-ev mono">{evSummary(ev.kind, ev.data ?? {})}</span>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}
