/**
 * 审批中心（参考 02-approval.html）：
 * - 待审批队列（多条并行排队，点选切换）
 * - 每个工具调用的参数：结构化 key/value 高亮 + 原始 JSON 展开（「参数 diff/展开」）
 * - 风险标注（dangerous / elevated / normal）+ 警示说明
 * - 三种决定：拒绝 / 允许一次 / 总是允许（写入 permissions.always_allow）
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useApp, type ApprovalDecision, type ApprovalRisk, type ApprovalState } from '../state/store';

const RISK_LABEL: Record<ApprovalRisk, string> = {
  dangerous: 'DANGEROUS',
  elevated: 'ELEVATED',
  normal: 'NORMAL',
};

const RISK_DESC: Record<ApprovalRisk, string> = {
  dangerous: '该操作不可撤销或影响面大，命中高危档位，请仔细核对参数。',
  elevated: '该操作会修改文件、执行命令或访问网络，请确认参数符合预期。',
  normal: '该操作风险较低，仍需人工确认一次。',
};

/** 参数中值得高亮的关键字段。 */
const HOT_KEYS = ['command', 'cmd', 'path', 'file', 'dir', 'url', 'target', 'dest', 'pattern', 'force', 'recursive'];

interface ArgRow {
  key: string;
  value: string;
  hot: boolean;
}

function parseArgs(preview: string): { rows: ArgRow[]; pretty: string } {
  try {
    const obj = JSON.parse(preview) as unknown;
    const rows: ArgRow[] = [];
    const walk = (v: unknown, prefix: string) => {
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) walk(val, prefix ? `${prefix}.${k}` : k);
      } else {
        const leaf = prefix.split('.').pop() ?? prefix;
        rows.push({
          key: prefix,
          value: Array.isArray(v) ? JSON.stringify(v) : String(v),
          hot: HOT_KEYS.some((h) => leaf.toLowerCase().includes(h)),
        });
      }
    };
    walk(obj, '');
    return { rows, pretty: JSON.stringify(obj, null, 2) };
  } catch {
    return { rows: [], pretty: preview };
  }
}

function RiskGlyph({ risk }: { risk: ApprovalRisk }) {
  return (
    <span className={`risk-glyph risk-${risk}`} aria-hidden="true">
      {risk === 'dangerous' ? (
        <svg viewBox="0 0 24 24">
          <path d="M12 3.5l9 16H3z" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" />
          <path d="M12 10v4M12 17h.01" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" />
        </svg>
      ) : risk === 'elevated' ? (
        <svg viewBox="0 0 24 24">
          <path d="M12 3l7 3v6c0 4.5-3 8-7 9-4-1-7-4.5-7-9V6z" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" />
          <path d="M12 8.5v4M12 15.5h.01" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth={1.7} />
          <path d="M8.5 12.2l2.4 2.4 4.6-4.8" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

function ApprovalDetail({ approval, onRespond }: { approval: ApprovalState; onRespond: (callId: string, d: ApprovalDecision, note?: string) => void }) {
  const [note, setNote] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const { rows, pretty } = useMemo(() => parseArgs(approval.args_preview), [approval.args_preview]);

  return (
    <div className="approval-detail">
      <div className="approval-title">
        <RiskGlyph risk={approval.risk} />
        <div className="approval-title-text">
          <h2>需要确认 · {approval.tool}</h2>
          <p>{approval.reason || RISK_DESC[approval.risk]}</p>
        </div>
        <span className={`risk-tag risk-${approval.risk}`}>{RISK_LABEL[approval.risk]}</span>
      </div>

      {approval.risk !== 'normal' ? (
        <div className={`warnbox warnbox-${approval.risk}`}>
          <RiskGlyph risk={approval.risk} />
          <div>{RISK_DESC[approval.risk]}</div>
        </div>
      ) : null}

      <div className="approval-args">
        <div className="approval-args-head">
          <span className="tool-label">参数预览</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setShowRaw((v) => !v)}>
            {showRaw ? '收起原始 JSON' : '展开原始 JSON'}
          </button>
        </div>
        {rows.length > 0 ? (
          <div className="args-grid">
            {rows.map((r) => (
              <div key={r.key} className={`args-row ${r.hot ? 'hot' : ''}`}>
                <span className="args-key mono">{r.key}</span>
                <span className="args-val mono">{r.value}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div className={`raw-json ${showRaw ? 'open' : ''}`}>
          <pre>{pretty}</pre>
        </div>
      </div>

      <label className="field">
        <span className="field-label">备注（可选，随审批决定一起提交）</span>
        <textarea
          className="field-input"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="例如：仅允许读取，不要修改"
        />
      </label>

      <div className="modal-actions approval-actions">
        <button className="btn btn-danger" onClick={() => onRespond(approval.call_id, 'deny', note || undefined)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="btn-ic">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
          </svg>
          拒绝
        </button>
        <span className="approval-hint">
          「总是允许」会把 <code>{approval.tool}</code> 加入白名单
          <br />
          高危档位建议只选「允许这一次」
        </span>
        <button className="btn btn-ghost" onClick={() => onRespond(approval.call_id, 'always', note || undefined)}>
          总是允许
        </button>
        <button className="btn btn-primary" onClick={() => onRespond(approval.call_id, 'once', note || undefined)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="btn-ic">
            <path d="M4 12.5l5 5L20 6.5" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
          允许这一次
        </button>
      </div>
    </div>
  );
}

function QueueRow({ approval, active, onSelect }: { approval: ApprovalState; active: boolean; onSelect: () => void }) {
  return (
    <button className={`approval-queue-row ${active ? 'active' : ''}`} onClick={onSelect}>
      <RiskGlyph risk={approval.risk} />
      <span className="approval-queue-tool mono">{approval.tool}</span>
      <span className="approval-queue-arg mono">{approval.args_preview.slice(0, 34)}</span>
      <span className={`risk-dot risk-${approval.risk}`} />
    </button>
  );
}

export function ApprovalCenter() {
  const { approvals, respondApproval } = useApp();
  const [activeIdx, setActiveIdx] = useState(0);
  const idx = Math.min(activeIdx, Math.max(0, approvals.length - 1));
  const active = approvals[idx];

  const respond = (callId: string, d: ApprovalDecision, note?: string): void => {
    setActiveIdx(0);
    void respondApproval(callId, d, note);
  };

  return (
    <div className="modal-overlay approval-overlay" role="dialog" aria-modal="true" aria-label="审批中心">
      <div className="approval-center">
        {approvals.length > 1 ? (
          <aside className="approval-queue">
            <div className="approval-queue-head">
              审批队列 <span className="tag">{approvals.length}</span>
            </div>
            {approvals.map((a, i) => (
              <QueueRow key={a.call_id} approval={a} active={i === idx} onSelect={() => setActiveIdx(i)} />
            ))}
          </aside>
        ) : null}
        {active ? (
          <ApprovalDetail key={active.call_id} approval={active} onRespond={respond} />
        ) : (
          <div className="approval-detail approval-empty">队列已清空</div>
        )}
      </div>
    </div>
  );
}

/** 供 StatusBar 使用的迷你风险摘要。 */
export function riskIcon(risk: ApprovalRisk): ReactNode {
  return <RiskGlyph risk={risk} />;
}
