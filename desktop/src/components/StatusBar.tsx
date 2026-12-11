/** Bottom status bar: model state (honest), token usage / cost / turn duration / connection / pending approvals. */
import { useApp } from '../state/store';
import { DemoBadge, useModelGate } from './ModelGate';

export function StatusBar() {
  const { stats, health, connection, isMock, baseUrl, approvals, setApprovalCenterOpen, setView } = useApp();
  const { gateActive } = useModelGate();
  const connLabel =
    connection === 'open' ? '已连接' : connection === 'reconnecting' ? '重连中…' : connection === 'connecting' ? '连接中…' : '未连接';
  return (
    <footer className="statusbar">
      <span className={`conn-chip conn-${connection}`}>
        <span className="conn-dot" /> {connLabel}
        {isMock ? ' · MOCK' : ''}
      </span>
      <DemoBadge />
      {gateActive ? (
        <span className="status-item status-dim">未配置模型 · 请在设置 → 用量与模型中配置</span>
      ) : (
        <>
          <span className="status-dot-sep">·</span>
          <span className="status-item" title="最近一轮 token 用量">
            tokens {stats.usage ? `${stats.usage.input_tokens} in / ${stats.usage.output_tokens} out` : '—'}
          </span>
          <span className="status-dot-sep">·</span>
          <span className="status-item" title="最近一轮成本">
            cost {stats.costUsd !== null ? `$${stats.costUsd.toFixed(4)}` : '—'}
          </span>
          <span className="status-dot-sep">·</span>
          <span className="status-item" title="最近一轮耗时">
            turn {stats.durationMs !== null ? `${(stats.durationMs / 1000).toFixed(2)}s` : '—'}
          </span>
        </>
      )}
      <span className="status-spacer" />
      {approvals.length > 0 ? (
        <button className="approval-chip lift" title="打开审批中心" onClick={() => setApprovalCenterOpen(true)}>
          <span className="approval-chip-dot" /> 待审批 {approvals.length}
        </button>
      ) : null}
      <span className="status-dot-sep">·</span>
      <span className="status-item status-dim">{health ? `kernel ${health.kernel_version}` : baseUrl}</span>
      <button className="icon-btn status-gear lift" title="设置" aria-label="打开设置" onClick={() => setView('settings')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth={1.5} />
          <path
            d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </svg>
      </button>
    </footer>
  );
}
