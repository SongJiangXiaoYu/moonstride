/**
 * 记忆管理（四层分类）：working / episodic / semantic / procedural 四个 tab + 全部，
 * 搜索、重要度徽标（confidence）、来源标注、行内编辑纠错、删除、手动添加。
 * 列表用 FLIP 进出过渡；卡片 hover 微抬升由 .lift 提供。
 */
import { useEffect, useMemo, useState } from 'react';
import { StyledSelect } from './settings/shared';
import { MEMORY_TYPES, type MemoryItem, type MemoryType } from '@moonstride/shared';
import { useApp } from '../state/store';
import { FlipGroup } from '../lib/flip';

const TYPE_LABEL: Record<string, string> = {
  working: '工作记忆',
  episodic: '情景记忆',
  semantic: '语义记忆',
  procedural: '程序记忆',
};

const TYPE_HINT: Record<string, string> = {
  working: '当前任务上下文，随回合快速更新',
  episodic: '经历过的事：会话、事件、里程碑',
  semantic: '稳定事实：概念、定义、项目知识',
  procedural: '做事情的方法：流程、规则、偏好',
};

interface Editing {
  id: number;
  content: string;
  summary: string;
  source: string;
  confidence: string;
}

function memoryToEditing(m: MemoryItem): Editing {
  return {
    id: m.id,
    content: m.content,
    summary: m.summary ?? '',
    source: m.source ?? '',
    confidence: m.confidence !== undefined ? String(m.confidence) : '',
  };
}

/** 重要度徽标：confidence → 高 / 中 / 低 三档。 */
function ImportanceBadge({ confidence }: { confidence?: number }) {
  if (confidence === undefined) return null;
  const pct = Math.round(confidence * 100);
  const level = pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low';
  const label = level === 'high' ? '高' : level === 'mid' ? '中' : '低';
  return (
    <span className={`importance importance-${level}`} title={`置信度 ${pct}%`}>
      重要度 {label} · {pct}%
    </span>
  );
}

export function MemoryPage() {
  const { memory, memoryTotal, loadMemory, addMemory, updateMemory, deleteMemory } = useApp();
  const [typeFilter, setTypeFilter] = useState<MemoryType | 'all'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [draftType, setDraftType] = useState<MemoryType>('semantic');
  const [draftContent, setDraftContent] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftSource, setDraftSource] = useState('');
  const [draftConfidence, setDraftConfidence] = useState('');
  const [sortMode, setSortMode] = useState<'time' | 'importance'>('time');

  useEffect(() => {
    void loadMemory(typeFilter === 'all' ? undefined : typeFilter, query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter]);

  const runSearch = () => {
    void loadMemory(typeFilter === 'all' ? undefined : typeFilter, query);
  };

  const sorted = useMemo(() => {
    const list = [...memory];
    if (sortMode === 'importance') {
      list.sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1));
    }
    return list;
  }, [memory, sortMode]);

  return (
    <section className="page memory-page">
      <div className="page-head">
        <h2>记忆管理</h2>
        <div className="page-head-actions">
          <input
            className="field-input search-input"
            placeholder="搜索记忆（内容/摘要）"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runSearch();
            }}
          />
          <button className="btn btn-ghost" onClick={runSearch}>
            搜索
          </button>
          <StyledSelect ariaLabel="排序" width={160} value={sortMode} onChange={(v) => setSortMode(v as 'time' | 'importance')} options={[{"value":"time","label":"按时间"},{"value":"importance","label":"按重要度"}]} />
          <button className="btn btn-primary" onClick={() => setShowAdd((v) => !v)}>
            ＋ 手动添加
          </button>
        </div>
      </div>

      {/* 四层记忆分类 tab */}
      <div className="mem-tabs" role="tablist" aria-label="记忆分类">
        <button
          role="tab"
          aria-selected={typeFilter === 'all'}
          className={`mem-tab ${typeFilter === 'all' ? 'active' : ''}`}
          onClick={() => setTypeFilter('all')}
        >
          <span className="mem-tab-name">全部</span>
          <span className="mem-tab-count mono">{typeFilter === 'all' ? memoryTotal : ''}</span>
        </button>
        {MEMORY_TYPES.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={typeFilter === t}
            className={`mem-tab mem-tab-${t} ${typeFilter === t ? 'active' : ''}`}
            title={TYPE_HINT[t]}
            onClick={() => setTypeFilter(t)}
          >
            <span className="mem-tab-name">{TYPE_LABEL[t] ?? t}</span>
            {typeFilter === t ? <span className="mem-tab-count mono">{memoryTotal} 条</span> : null}
          </button>
        ))}
      </div>

      {showAdd ? (
        <div className="card add-card">
          <div className="add-grid">
            <label className="field">
              <span className="field-label">类型</span>
              <select className="field-input" value={draftType} onChange={(e) => setDraftType(e.target.value as MemoryType)}>
                {MEMORY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">来源（source）</span>
              <input className="field-input" value={draftSource} onChange={(e) => setDraftSource(e.target.value)} placeholder="手动录入" />
            </label>
            <label className="field">
              <span className="field-label">置信度（0–1）</span>
              <input
                className="field-input"
                value={draftConfidence}
                onChange={(e) => setDraftConfidence(e.target.value)}
                placeholder="0.9"
                inputMode="decimal"
              />
            </label>
            <label className="field">
              <span className="field-label">摘要</span>
              <input className="field-input" value={draftSummary} onChange={(e) => setDraftSummary(e.target.value)} />
            </label>
            <label className="field field-wide">
              <span className="field-label">内容</span>
              <textarea className="field-input" rows={3} value={draftContent} onChange={(e) => setDraftContent(e.target.value)} />
            </label>
          </div>
          <div className="modal-actions">
            <button className="btn btn-ghost" onClick={() => setShowAdd(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={!draftContent.trim()}
              onClick={() => {
                const conf = parseFloat(draftConfidence);
                void addMemory({
                  type: draftType,
                  content: draftContent.trim(),
                  summary: draftSummary.trim() || undefined,
                  source: draftSource.trim() || undefined,
                  confidence: Number.isFinite(conf) ? conf : undefined,
                });
                setDraftContent('');
                setDraftSummary('');
                setDraftSource('');
                setDraftConfidence('');
                setShowAdd(false);
              }}
            >
              保存记忆
            </button>
          </div>
        </div>
      ) : null}

      <FlipGroup className="memory-list">
        {sorted.length === 0 ? (
          <div className="page-empty">没有匹配的记忆</div>
        ) : (
          sorted.map((m) =>
            editing && editing.id === m.id ? (
              <div className="card memory-card editing" key={m.id} data-flip-id={`mem-${m.id}`}>
                <div className="edit-grid">
                  <label className="field field-wide">
                    <span className="field-label">内容（content）</span>
                    <textarea
                      className="field-input"
                      rows={3}
                      value={editing.content}
                      onChange={(e) => setEditing({ ...editing, content: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">摘要</span>
                    <input
                      className="field-input"
                      value={editing.summary}
                      onChange={(e) => setEditing({ ...editing, summary: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">来源（source）</span>
                    <input
                      className="field-input"
                      value={editing.source}
                      onChange={(e) => setEditing({ ...editing, source: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">置信度（confidence）</span>
                    <input
                      className="field-input"
                      value={editing.confidence}
                      onChange={(e) => setEditing({ ...editing, confidence: e.target.value })}
                      inputMode="decimal"
                    />
                  </label>
                </div>
                <div className="modal-actions">
                  <button className="btn btn-ghost" onClick={() => setEditing(null)}>
                    取消
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      const conf = parseFloat(editing.confidence);
                      void updateMemory(editing.id, {
                        content: editing.content,
                        summary: editing.summary || undefined,
                        source: editing.source || undefined,
                        confidence: Number.isFinite(conf) ? conf : undefined,
                      });
                      setEditing(null);
                    }}
                  >
                    保存纠错
                  </button>
                </div>
              </div>
            ) : (
              <div className="card memory-card lift" key={m.id} data-flip-id={`mem-${m.id}`}>
                <div className="memory-card-head">
                  <span className={`chip chip-type type-${m.type}`}>{TYPE_LABEL[m.type] ?? m.type}</span>
                  <span className="memory-id mono">#{m.id}</span>
                  <ImportanceBadge confidence={m.confidence} />
                  {m.source ? <span className="mem-source mono">来源 {m.source}</span> : null}
                  <span className="page-head-spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => setEditing(memoryToEditing(m))}>
                    编辑纠错
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      if (confirm(`删除记忆 #${m.id}？`)) void deleteMemory(m.id);
                    }}
                  >
                    删除
                  </button>
                </div>
                <div className="memory-content">{m.content}</div>
                <div className="memory-foot">
                  {m.summary ? <span>摘要：{m.summary}</span> : null}
                  <span className="mono">{m.created_at.slice(0, 19).replace('T', ' ')}</span>
                </div>
              </div>
            ),
          )
        )}
      </FlipGroup>
    </section>
  );
}
