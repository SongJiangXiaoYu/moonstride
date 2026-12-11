/**
 * FLIP 列表动画：子项（[data-flip-id]）位置变化时先量后动（First-Last-Invert-Play），
 * 新进入项淡入上移。用 offsetTop/offsetLeft（布局坐标，不受滚动影响）。
 * 尊重 prefers-reduced-motion 与设置页「动效」开关（data-motion="off" 时直接跳变）。
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';

function motionOff(): boolean {
  if (typeof window === 'undefined') return true;
  if (document.documentElement.dataset.motion === 'off') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function FlipGroup({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const prev = useRef<Map<string, { top: number; left: number }>>(new Map());

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const next = new Map<string, { top: number; left: number }>();
    const nodes = el.querySelectorAll<HTMLElement>('[data-flip-id]');
    nodes.forEach((n) => {
      const id = n.dataset.flipId;
      if (id) next.set(id, { top: n.offsetTop, left: n.offsetLeft });
    });
    if (!motionOff()) {
      next.forEach((pos, id) => {
        const node = el.querySelector<HTMLElement>(`[data-flip-id="${id}"]`);
        if (!node) return;
        const old = prev.current.get(id);
        if (old) {
          const dx = old.left - pos.left;
          const dy = old.top - pos.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            node.animate(
              [
                { transform: `translate(${dx}px, ${dy}px)` },
                { transform: 'translate(0, 0)' },
              ],
              { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
            );
          }
        } else {
          node.animate(
            [
              { opacity: 0, transform: 'translateY(6px)' },
              { opacity: 1, transform: 'translateY(0)' },
            ],
            { duration: 200, easing: 'cubic-bezier(0, 0, 0, 1)' },
          );
        }
      });
    }
    prev.current = next;
  });

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
