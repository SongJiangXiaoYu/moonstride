/**
 * 设置页共享控件（行式设置项 / 分段 / 开关 / 取色 / 保存条）。
 * 覆盖语义全站统一：右侧行式 = 标题 + 描述 + 控件。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Seg<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="seg-control" role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          className={`seg-item ${value === o.value ? 'active' : ''}`}
          title={o.hint}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <span className="switch-knob" />
    </button>
  );
}

export function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-row-text">
        <div className="setting-row-title">{title}</div>
        {hint ? <div className="setting-row-hint">{hint}</div> : null}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  );
}

/** 兼容旧命名（组件同源，改一处全站生效） */
export const SettingRow = Row;

/**
 * 分区卡（MiniMax 成组卡片法）：分区标题在卡外上方（16px 加粗），
 * 条目包进柔和底色圆角卡；卡内行仅靠间距与 hover 区分，无任何分隔线。
 * bare = 内容自带卡片（如模式双卡），不再包一层卡底。
 */
export function SectionCard({ title, bare, children }: { title: string; bare?: boolean; children: ReactNode }) {
  return (
    <section className={`settings-group${bare ? ' bare' : ''}`}>
      <h3 className="settings-group-title">{title}</h3>
      {bare ? children : <div className="settings-group-card">{children}</div>}
    </section>
  );
}

export function SaveBar({ onSave, label = '保存设置' }: { onSave: () => void; label?: string }) {
  return (
    <div className="modal-actions">
      <button className="btn btn-primary lift" onClick={onSave}>
        {label}
      </button>
    </div>
  );
}

/** 取色器（按模式覆盖的强调色/背景色/前景色） */
export function ColorField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="color-field">
      <span className="field-label">{label}</span>
      <span className="color-row">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        <input className="field-input mono" value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
    </label>
  );
}

/** 快捷键录入行（按键捕获 → combo 文本；清除/恢复默认） */
export function ShortcutField({
  value,
  onChange,
  onClear,
  onReset,
  captureCombo,
}: {
  value: string;
  onChange: (v: string) => void;
  onClear: () => void;
  onReset: () => void;
  captureCombo: (e: KeyboardEvent) => string;
}) {
  const [capturing, setCapturing] = useState(false);
  useEffect(() => {
    if (!capturing) return;
    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      const combo = captureCombo(e);
      if (combo) onChange(combo);
      setCapturing(false);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing]);
  return (
    <span className="shortcut-field">
      <button className={`field-input mono shortcut-capture ${capturing ? 'capturing' : ''}`} onClick={() => setCapturing(true)}>
        {capturing ? '按下快捷键…' : value || '未设置'}
      </button>
      <button className="btn btn-ghost btn-sm" onClick={onClear} title="清除快捷键">
        清除
      </button>
      <button className="btn btn-ghost btn-sm" onClick={onReset} title="恢复默认">
        默认
      </button>
    </span>
  );
}

/** 数字/文本字段行 */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {hint ? <span className="field-dim">{hint}</span> : null}
      {children}
    </label>
  );
}


/** 主题化下拉：与首页「权限确认」同款（按钮 + 浮层），替代原生 select */
export function StyledSelect({
  value,
  options,
  onChange,
  ariaLabel,
  width,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
  ariaLabel: string;
  width?: number;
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
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="menu-select" ref={wrapRef} style={width ? { width } : undefined}>
      <button
        type="button"
        className={`menu-select-btn ${open ? 'open' : ''}`}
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
                <span className="menu-select-item-label">{o.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
