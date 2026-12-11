/**
 * 技能与进化（参考 03-skills-memory.html）：
 * - 「技能库」tab：搜索 + 过滤芯片 + FLIP 卡片列表（启用开关、使用/成功率徽标、来源标注）
 * - 详情抽屉：body（技能内容）+ history（事件流水），skills/get 不可用时优雅降级
 * - 「进化」tab：evolution/list 时间线（晋升 / 退休 / 应用 / 巩固 / 调优），未知 kind 容错
 * mock / 旧内核下 RPC 可能报错——一律空态 + 提示，不白屏。
 */
import { useEffect, useMemo, useState } from 'react';
import type { EvolutionEvent, SkillDetail, SkillInfo } from '@moonstride/shared';
import { useApp } from '../state/store';
import { FlipGroup } from '../lib/flip';

const SOURCE_LABEL: Record<string, string> = {
  extracted: '自动生成',
  user: '用户编写',
};

const EVO_META: Record<string, { icon: string; label: string; cls: string }> = {
  skill_promoted: { icon: '↑', label: '技能晋升', cls: 'evo-promoted' },
  skill_retired: { icon: '↓', label: '技能退休', cls: 'evo-retired' },
  skill_applied: { icon: '⚡', label: '技能应用', cls: 'evo-applied' },
  memory_consolidated: { icon: '◈', label: '记忆巩固', cls: 'evo-consolidated' },
  behavior_tuned: { icon: '≈', label: '行为调优', cls: 'evo-tuned' },
};

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function SuccessBar({ rate }: { rate: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, rate)) * 100);
  return (
    <span className="success-bar" title={`成功率 ${pct}%`}>
      <i style={{ width: `${pct}%` }} data-rate={pct >= 80 ? 'high' : pct >= 50 ? 'mid' : 'low'} />
    </span>
  );
}

function SkillCard({
  skill,
  onOpen,
  onToggle,
}: {
  skill: SkillInfo;
  onOpen: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const enabled = skill.enabled !== false;
  return (
    <div className={`skill-card ${enabled ? '' : 'skill-off'}`} data-flip-id={`skill-${skill.id}`}>
      <button className="skill-card-main" onClick={onOpen} title="查看详情">
        <span className="skill-ic" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="skill-body-col">
          <span className="skill-name-row">
            <span className="skill-name">{skill.name}</span>
            <span className={`tagx ${skill.source === 'user' ? 'tagx-user' : 'tagx-new'}`}>
              {SOURCE_LABEL[skill.source ?? ''] ?? skill.source ?? '技能'}
            </span>
          </span>
          <span className="skill-desc">{skill.description}</span>
          <span className="skill-meta">
            {(skill.keywords ?? skill.triggers ?? []).slice(0, 3).map((k) => (
              <span key={k} className="tagx">
                {k}
              </span>
            ))}
            <span className="skill-stat">使用 {skill.uses ?? 0} 次</span>
            <span className="skill-stat skill-rate">
              成功率 <SuccessBar rate={skill.success_rate ?? 0} /> {Math.round((skill.success_rate ?? 0) * 100)}%
            </span>
          </span>
        </span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        className={`switch ${enabled ? 'on' : ''}`}
        title={enabled ? '点击停用' : '点击启用'}
        onClick={() => onToggle(!enabled)}
      >
        <span className="switch-knob" />
      </button>
    </div>
  );
}

function SkillDrawer() {
  const { skillDetail, skillDetailLoading, skillsError, closeSkill, setSkillEnabled } = useApp();
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const r = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(r);
  }, []);

  // skills/get 降级：拿不到详情时展示提示（列表信息已在卡片上）
  const base: SkillDetail | null = skillDetail ?? null;

  return (
    <div className={`drawer-overlay ${entered ? 'in' : ''}`} onClick={closeSkill}>
      <aside className={`skill-drawer ${entered ? 'in' : ''}`} onClick={(e) => e.stopPropagation()} aria-label="技能详情">
        <div className="drawer-head">
          <h3>{base?.name ?? '技能详情'}</h3>
          <button className="icon-btn" onClick={closeSkill} aria-label="关闭">
            <svg viewBox="0 0 24 24">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {skillDetailLoading ? (
          <div className="page-empty">加载中…</div>
        ) : base ? (
          <div className="drawer-body">
            <p className="skill-drawer-desc">{base.description}</p>
            <div className="skill-meta">
              <span className={`tagx ${base.source === 'user' ? 'tagx-user' : 'tagx-new'}`}>
                {SOURCE_LABEL[base.source ?? ''] ?? base.source ?? '技能'}
              </span>
              <span className="skill-stat">使用 {base.uses ?? 0} 次</span>
              <span className="skill-stat">
                成功率 {Math.round((base.success_rate ?? 0) * 100)}%
              </span>
              {base.created_at ? <span className="skill-stat">{fmtTime(base.created_at)}</span> : null}
            </div>
            <div className="drawer-section">
              <div className="tool-label">技能内容（body）</div>
              <pre className="skill-body-pre">{base.body || '（空）'}</pre>
            </div>
            <div className="drawer-section">
              <div className="tool-label">历史（history）</div>
              {(base.history ?? []).length === 0 ? (
                <div className="sidebar-empty">暂无历史</div>
              ) : (
                <ul className="skill-history">
                  {(base.history ?? []).map((h, i) => (
                    <li key={`${h.at}-${i}`}>
                      <span className="skill-history-time mono">{fmtTime(h.at)}</span>
                      <span>{h.event}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="modal-actions">
              <button
                className={`btn ${base.enabled !== false ? 'btn-ghost' : 'btn-primary'}`}
                onClick={() => void setSkillEnabled(base.id, base.enabled === false)}
              >
                {base.enabled !== false ? '停用技能' : '启用技能'}
              </button>
            </div>
          </div>
        ) : (
          <div className="page-empty">
            {skillsError ? `技能详情不可用：${skillsError}` : '选择一个技能查看详情'}
          </div>
        )}
      </aside>
    </div>
  );
}

function EvolutionTimeline({ events }: { events: EvolutionEvent[] }) {
  return (
    <FlipGroup className="evo-timeline">
      {events.map((e) => {
        const meta = EVO_META[e.kind] ?? { icon: '·', label: '事件', cls: 'evo-other' };
        return (
          <div key={e.id} className={`evo-item ${meta.cls}`} data-flip-id={`evo-${e.id}`}>
            <span className="evo-rail" aria-hidden="true">
              <span className="evo-icon">{meta.icon}</span>
            </span>
            <div className="evo-content">
              <div className="evo-top">
                <span className="evo-kind">{meta.label}</span>
                <span className="evo-time mono">{fmtTime(e.created_at)}</span>
              </div>
              <div className="evo-summary">{e.summary}</div>
              {e.evidence ? <div className="evo-evidence mono">{e.evidence}</div> : null}
            </div>
          </div>
        );
      })}
    </FlipGroup>
  );
}

type SkillFilter = 'all' | 'on' | 'off' | 'extracted' | 'user';

export function SkillsPage() {
  const {
    skills, skillsError, skillsLoading, loadSkills, setSkillEnabled,
    evolution, evolutionError, loadEvolution, openSkill, skillDetail,
  } = useApp();
  const [tab, setTab] = useState<'skills' | 'evolution'>('skills');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SkillFilter>('all');

  useEffect(() => {
    void loadSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === 'evolution' && evolution.length === 0 && !evolutionError) void loadEvolution();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (filter === 'on' && s.enabled === false) return false;
      if (filter === 'off' && s.enabled !== false) return false;
      if (filter === 'extracted' && s.source !== 'extracted') return false;
      if (filter === 'user' && s.source !== 'user') return false;
      if (!q) return true;
      const hay = `${s.name} ${s.description} ${(s.keywords ?? []).join(' ')} ${(s.triggers ?? []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [skills, query, filter]);

  return (
    <section className="page skills-page">
      <div className="page-head">
        <h2>技能与进化</h2>
        <div className="page-head-actions">
          <div className="chip-row">
            <button className={`chip ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
              技能库
            </button>
            <button className={`chip ${tab === 'evolution' ? 'active' : ''}`} onClick={() => setTab('evolution')}>
              进化时间线
            </button>
          </div>
        </div>
      </div>

      {tab === 'skills' ? (
        <>
          <div className="skills-toolbar">
            <input
              className="field-input search-input"
              placeholder="搜索技能（名称 / 描述 / 关键词）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="chip-row">
              {(
                [
                  ['all', '全部'],
                  ['on', '已启用'],
                  ['off', '已停用'],
                  ['extracted', '自动生成'],
                  ['user', '用户编写'],
                ] as Array<[SkillFilter, string]>
              ).map(([id, label]) => (
                <button key={id} className={`chip ${filter === id ? 'active' : ''}`} onClick={() => setFilter(id)}>
                  {label}
                </button>
              ))}
              <span className="chip-count">{visible.length} 项</span>
            </div>
          </div>

          {skillsError && skills.length === 0 ? (
            <div className="page-empty degrade-note">
              <p>内核暂未提供技能数据（可能是 mock 模式或旧版本内核）。</p>
              <p className="sidebar-dim mono">{skillsError}</p>
              <button className="btn btn-ghost" onClick={() => void loadSkills()}>
                重试
              </button>
            </div>
          ) : skillsLoading && skills.length === 0 ? (
            <div className="page-empty">加载中…</div>
          ) : visible.length === 0 ? (
            <div className="page-empty">没有匹配的技能</div>
          ) : (
            <FlipGroup className="skill-list">
              {visible.map((s) => (
                <SkillCard
                  key={s.id}
                  skill={s}
                  onOpen={() => void openSkill(s.id)}
                  onToggle={(enabled) => void setSkillEnabled(s.id, enabled)}
                />
              ))}
            </FlipGroup>
          )}
        </>
      ) : (
        <>
          <div className="skills-toolbar">
            <p className="settings-hint">记录技能晋升、退休、应用与记忆巩固、行为调优的完整轨迹。</p>
            <button className="btn btn-ghost" onClick={() => void loadEvolution()}>
              刷新
            </button>
          </div>
          {evolutionError && evolution.length === 0 ? (
            <div className="page-empty degrade-note">
              <p>内核暂未提供进化事件（可能是 mock 模式或旧版本内核）。</p>
              <p className="sidebar-dim mono">{evolutionError}</p>
              <button className="btn btn-ghost" onClick={() => void loadEvolution()}>
                重试
              </button>
            </div>
          ) : evolution.length === 0 ? (
            <div className="page-empty">暂无进化事件</div>
          ) : (
            <EvolutionTimeline events={evolution} />
          )}
        </>
      )}

      {skillDetail ? <SkillDrawer /> : null}
    </section>
  );
}
