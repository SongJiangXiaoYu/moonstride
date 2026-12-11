/**
 * Ctrl+K 命令面板（浮层玻璃）：动作 / 会话 / 记忆搜索。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../state/store';

interface PaletteEntry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette() {
  const app = useApp();
  const { setPaletteOpen, sessions, selectSession, newSession, setView, toggleTheme, setPairOpen, loadMemory } = app;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [
      { id: 'a-home', group: '动作', label: '首页', hint: 'Home', run: () => setView('home') },
      { id: 'a-console', group: '动作', label: '控制中心', run: () => setView('console') },
      { id: 'a-new', group: '动作', label: '新建任务', hint: 'Ctrl+N', run: () => void newSession() },
      { id: 'a-groups', group: '动作', label: '圆桌小组', run: () => setView('groups') },
      { id: 'a-skills', group: '动作', label: '插件技能', run: () => setView('skills') },
      { id: 'a-schedule', group: '动作', label: '定时面板', run: () => setView('schedule') },
      { id: 'a-settings', group: '动作', label: '设置', run: () => setView('settings') },
      { id: 'a-pair', group: '动作', label: '配对设备…', run: () => setPairOpen(true) },
      { id: 'a-theme', group: '动作', label: '切换深浅外观', run: toggleTheme },
    ];
    for (const s of sessions) {
      list.push({
        id: `s-${s.session_id}`,
        group: '会话',
        label: s.title || '未命名会话',
        hint: `${s.message_count} 条`,
        run: () => selectSession(s.session_id),
      });
    }
    if (query.trim()) {
      const q = query.trim();
      list.push({
        id: 'm-search',
        group: '记忆',
        label: `搜索记忆：“${q}”`,
        run: () => {
          setView('memory');
          void loadMemory(undefined, q);
        },
      });
    }
    return list.filter((e) => !query.trim() || e.label.toLowerCase().includes(query.trim().toLowerCase()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sessions]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  const runEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    setPaletteOpen(false);
    entry.run();
  };

  return (
    <div className="modal-overlay palette-overlay" role="dialog" aria-modal="true" onClick={() => setPaletteOpen(false)}>
      <div className="palette glass" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="搜索会话、记忆或动作…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPaletteOpen(false);
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSelected((s) => Math.min(entries.length - 1, s + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSelected((s) => Math.max(0, s - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              runEntry(entries[selected]);
            }
          }}
        />
        <div className="palette-list">
          {entries.length === 0 ? (
            <div className="palette-empty">无匹配项</div>
          ) : (
            entries.map((entry, i) => (
              <button
                key={entry.id}
                className={`palette-item ${i === selected ? 'selected' : ''}`}
                onMouseEnter={() => setSelected(i)}
                onClick={() => runEntry(entry)}
              >
                <span className="palette-group">{entry.group}</span>
                <span className="palette-label">{entry.label}</span>
                {entry.hint ? <span className="palette-hint">{entry.hint}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
