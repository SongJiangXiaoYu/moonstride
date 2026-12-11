/**
 * 计划卡（plan_update 事件）：可折叠步骤清单。
 * - 折叠/展开用 grid-template-rows 0fr→1fr 过渡（高度自适应、无布局跳动）
 * - 完成项打钩：SVG 路径描边动画 + 逐项 transition-delay 错峰
 * - 进度条随完成率伸展
 */
import { memo } from 'react';
import type { PlanCardData } from '../state/store';

interface PlanCardProps {
  itemId: string;
  plan: PlanCardData;
  onToggle: (itemId: string) => void;
  onToggleStep: (itemId: string, stepIndex: number) => void;
}

export const PlanCard = memo(function PlanCard({ itemId, plan, onToggle, onToggleStep }: PlanCardProps) {
  const doneCount = plan.steps.filter((s) => s.done).length;
  const total = plan.steps.length;
  const allDone = total > 0 && doneCount === total;

  return (
    <div className={`plan-card ${allDone ? 'plan-done' : ''}`} data-expanded={!plan.collapsed}>
      <button
        className="plan-head"
        onClick={() => onToggle(itemId)}
        aria-expanded={!plan.collapsed}
        title={plan.collapsed ? '展开计划' : '折叠计划'}
      >
        <span className="plan-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M8 6h12M8 12h12M8 18h12" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
            <path d="M3.5 6l1.2 1.2L7 4.8M3.5 12l1.2 1.2L7 10.8M3.5 18l1.2 1.2L7 16.8" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
        </span>
        <span className="plan-title">计划</span>
        <span className="plan-count mono">
          {doneCount}/{total}
        </span>
        <span className="plan-progress" aria-hidden="true">
          <i style={{ width: total ? `${Math.round((doneCount / total) * 100)}%` : '0%' }} />
        </span>
        <span className={`plan-chevron ${plan.collapsed ? '' : 'open'}`} aria-hidden="true">
          ▾
        </span>
      </button>
      <div className="plan-body">
        <div className="plan-body-inner">
          <ul className="plan-steps">
            {plan.steps.map((step, i) => (
              <li key={`${i}-${step.text.slice(0, 12)}`} className={`plan-step ${step.done ? 'done' : ''}`} style={{ transitionDelay: `${Math.min(i * 70, 420)}ms` }}>
                <button
                  className="plan-check"
                  role="checkbox"
                  aria-checked={step.done}
                  aria-label={step.text}
                  onClick={() => onToggleStep(itemId, i)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle className="plan-check-ring" cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth={1.5} />
                    <path className="plan-check-tick" d="M8 12.2l2.6 2.6L16 9.4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <span className="plan-step-text">{step.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
});
