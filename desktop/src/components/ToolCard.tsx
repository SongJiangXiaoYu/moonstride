/** Collapsible tool-call card with height/opacity animation. */
import type { ToolCardData } from '../state/store';

export function ToolCard({ card, onToggle }: { card: ToolCardData; onToggle: (callId: string) => void }) {
  const statusLabel = card.status === 'running' ? '运行中' : card.status === 'ok' ? '完成' : '失败';
  return (
    <div className={`tool-card tool-card-${card.status}`} data-expanded={card.expanded}>
      <button className="tool-card-head" onClick={() => onToggle(card.call_id)} aria-expanded={card.expanded}>
        <span className={`tool-status tool-status-${card.status}`}>
          {card.status === 'running' ? <span className="tool-spinner" /> : card.status === 'ok' ? '✓' : '✕'}
        </span>
        <span className="tool-name">{card.tool}</span>
        <span className="tool-meta">
          {statusLabel}
          {card.duration_ms !== null ? ` · ${card.duration_ms}ms` : ''}
        </span>
        <span className={`tool-chevron ${card.expanded ? 'open' : ''}`}>▾</span>
      </button>
      <div className="tool-card-body">
        <div className="tool-card-body-inner">
          <div className="tool-args">
            <div className="tool-label">参数</div>
            <pre>{card.args_preview}</pre>
          </div>
          {card.result_preview ? (
            <div className="tool-result">
              <div className="tool-label">结果</div>
              <pre>{card.result_preview}</pre>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
