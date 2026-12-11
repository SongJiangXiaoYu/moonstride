/**
 * 设置面板（二）：插件 / 技能 / MCP / Agents / 钩子。
 * 技能 CRUD、MCP 测试连接等经 rpcCall 透传并行契约（未实现时优雅降级 + 如实提示）。
 */
import { useEffect, useState } from 'react';
import { useApp } from '../../state/store';
import { slice, TOOL_IDS, TOOL_LABELS, PERM_LEVELS, type PermLevel, type SettingsSlices } from '../../lib/settings-schema';
import { pickTextFile } from '../../lib/system';
import { Seg, Switch, Row, SectionCard, SaveBar, Field , StyledSelect } from './shared';
import type { PanelProps } from './Panels1';

/* ================= 插件 ================= */

export function PluginsPanel({ flash }: PanelProps) {
  const { config, saveConfig, setSettingsJump, setView } = useApp();
  const [perm, setPerm] = useState<string>(getPermMode(config));
  const [matrix, setMatrix] = useState<Record<string, PermLevel>>(slice(config, 'tools_permissions'));

  useEffect(() => {
    setPerm(getPermMode(config));
    setMatrix(slice(config, 'tools_permissions'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="Agent 控制权限">
        <p className="settings-hint">决定 Agent 使用工具前的授权管线（config.permissions.approval_mode）。</p>
        <Seg
          ariaLabel="Agent 控制权限"
          value={perm}
          options={[
            { value: 'bypass', label: '始终授权', hint: '跳过所有权限检查，不再弹出授权确认' },
            { value: 'default', label: '需确认', hint: '危险操作需人工确认（默认）' },
            { value: 'off', label: '关闭权限管线', hint: '直接拒绝工具调用，仅保留纯对话' },
          ]}
          onChange={(v) => {
            setPerm(v);
            const mode = v === 'bypass' ? 'auto' : v === 'off' ? 'deny' : 'confirm';
            void saveConfig({ permissions: { ...(config?.permissions ?? {}), approval_mode: mode } });
            flash('权限管线已更新');
          }}
        />
      </SectionCard>

      <SectionCard title="按工具的权限">
        <p className="settings-hint">工具 × 允许档位矩阵（config.tools_permissions），逐项覆盖默认授权。</p>
        {TOOL_IDS.map((t) => (
          <Row key={t} title={t} hint={TOOL_LABELS[t]}>
            <Seg
              ariaLabel={`${t} 权限`}
              value={matrix[t] ?? 'ask'}
              options={PERM_LEVELS.map((l) => ({ value: l.value as PermLevel, label: l.label }))}
              onChange={(v) => setMatrix({ ...matrix, [t]: v })}
            />
          </Row>
        ))}
        <SaveBar
          label="保存工具权限"
          onSave={() => {
            void saveConfig({ tools_permissions: matrix } as Record<string, unknown>);
            flash('工具权限已保存');
          }}
        />
      </SectionCard>

      <SectionCard title="插件市场 / 安装">
        <p className="settings-hint">本地版的插件即「技能」与「MCP 服务器」。到对应页面安装与管理。</p>
        <div className="modal-actions">
          <button className="btn btn-primary lift" onClick={() => setView('skills')}>
            前往技能库
          </button>
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              setSettingsJump('mcp');
              flash('已跳转到 MCP 设置');
            }}
          >
            管理 MCP 服务器
          </button>
        </div>
      </SectionCard>

      <SectionCard title="剪贴板访问">
        <Row title="识别剪贴板中的分享链接" hint="切换回本应用时，识别复制的插件或技能分享链接。其他剪贴板内容不会离开本机。">
          <b className="mono">仅本机识别</b>
        </Row>
      </SectionCard>
    </>
  );
}

function getPermMode(config: unknown): string {
  const perms = ((config as Record<string, unknown> | undefined)?.permissions ?? {}) as Record<string, unknown>;
  return perms.approval_mode === 'auto' ? 'bypass' : perms.approval_mode === 'deny' ? 'off' : 'default';
}

/* ================= 技能 ================= */

interface SkillDraft {
  id: string;
  name: string;
  body: string;
  isNew: boolean;
}

export function SkillsPanel({ flash }: PanelProps) {
  const { skills, loadSkills, rpcCall, setView } = useApp();
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [gitUrl, setGitUrl] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    void loadSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editSkill = async (id: string, isNew = false) => {
    const res = await rpcCall('skills/get', { id });
    const detail = res.result as { body?: string; name?: string } | undefined;
    setDraft({ id, name: detail?.name ?? id, body: detail?.body ?? '', isNew });
  };

  return (
    <>
      <SectionCard title="我的技能">
        <p className="settings-hint">技能库（SKILL.md = YAML frontmatter + 正文）。写入经 skills/save 契约，内核未就绪时如实提示。</p>
        {(skills ?? []).length === 0 ? (
          <p className="settings-hint">暂无技能。新建或从 Git 安装一个。</p>
        ) : (
          <div className="about-grid">
            {(skills ?? []).map((s) => (
              <div key={s.id} className="about-row">
                <span>{s.name} <span className="field-dim mono">{s.id}</span></span>
                <span>
                  <button className="btn btn-ghost btn-sm" onClick={() => void editSkill(s.id)}>
                    编辑
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (window.confirm(`删除技能「${s.name}」？此操作无法恢复。`)) {
                        void rpcCall('skills/delete', { id: s.id }).then((r) => {
                          flash(r.ok ? '技能已删除' : `删除失败：${r.error ?? '内核未提供 skills/delete'}`);
                          void loadSkills();
                        });
                      }
                    }}
                  >
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        {draft ? (
          <div className="hook-group">
            <div className="field-label">{draft.isNew ? '新建技能' : `编辑技能：${draft.id}`}</div>
            <Field label="技能名称">
              <input className="field-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="SKILL.md（YAML frontmatter + 正文）">
              <textarea
                className="field-input checklist-input"
                rows={12}
                value={draft.body}
                placeholder={'---\nname: 我的技能\ndescription: 做什么\n---\n\n步骤：\n1. …'}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
            </Field>
            <div className="modal-actions">
              <button className="btn btn-ghost btn-sm" onClick={() => setDraft(null)}>
                取消
              </button>
              <button
                className="btn btn-primary btn-sm lift"
                onClick={() => {
                  setBusy('保存中…');
                  void rpcCall('skills/save', { id: draft.id, name: draft.name, body: draft.body }).then((r) => {
                    setBusy('');
                    flash(r.ok ? '技能已保存' : `保存失败：${r.error ?? '内核未提供 skills/save（契约并行开发中）'}`);
                    if (r.ok) {
                      setDraft(null);
                      void loadSkills();
                    }
                  });
                }}
              >
                保存技能
              </button>
              {busy ? <span className="field-dim">{busy}</span> : null}
            </div>
          </div>
        ) : null}

        <div className="modal-actions">
          <button className="btn btn-primary lift" onClick={() => setDraft({ id: `skill-${Date.now().toString(36)}`, name: '新技能', body: '', isNew: true })}>
            新建技能
          </button>
          <button className="btn btn-ghost lift" onClick={() => setView('skills')}>
            打开技能库
          </button>
        </div>
      </SectionCard>

      <SectionCard title="从 Git 安装技能">
        <div className="key-row">
          <input className="field-input mono" value={gitUrl} placeholder="https://github.com/you/skills.git" onChange={(e) => setGitUrl(e.target.value)} />
          <button
            className="btn btn-primary btn-sm lift"
            onClick={() => {
              if (!gitUrl.trim()) return flash('请输入 Git 仓库地址');
              setBusy('安装中…');
              void rpcCall('skills/install', { url: gitUrl.trim() }).then((r) => {
                setBusy('');
                flash(r.ok ? '技能已从 Git 安装' : `安装失败：${r.error ?? '内核未提供 skills/install（契约并行开发中）'}`);
                if (r.ok) {
                  setGitUrl('');
                  void loadSkills();
                }
              });
            }}
          >
            安装
          </button>
          {busy ? <span className="field-dim">{busy}</span> : null}
        </div>
      </SectionCard>

      <SectionCard title="上传技能">
        <div className="modal-actions">
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              void pickTextFile('.md').then((f) => {
                if (!f) return;
                setDraft({ id: `skill-${Date.now().toString(36)}`, name: f.name.replace(/\.md$/i, ''), body: f.text, isNew: true });
                flash('已读入技能文件，确认后保存');
              });
            }}
          >
            选择 .md 文件导入
          </button>
        </div>
      </SectionCard>
    </>
  );
}

/* ================= MCP ================= */

type McpServer = SettingsSlices['mcp']['servers'][number];

export function McpPanel({ flash }: PanelProps) {
  const { config, saveConfig, rpcCall } = useApp();
  const [servers, setServers] = useState<McpServer[]>(slice(config, 'mcp').servers);
  const [jsonEdit, setJsonEdit] = useState<number | null>(null);

  useEffect(() => {
    setServers(slice(config, 'mcp').servers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const setAt = (i: number, patch: Partial<McpServer>) => setServers(servers.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <SectionCard title="MCP">
      <p className="settings-hint">
        Model Context Protocol 服务器（config.mcp.servers）。内核桥接为 <code>mcp__&lt;id&gt;__&lt;tool&gt;</code> 工具。
      </p>
      <div className="mcp-table">
        {servers.map((s, i) => (
          <div className="mcp-row mcp-row-full" key={i}>
            <input className="field-input mono" placeholder="id" aria-label="服务器 id" value={s.id} onChange={(e) => setAt(i, { id: e.target.value })} />
            <input className="field-input" placeholder="名称" aria-label="服务器名称" value={s.name} onChange={(e) => setAt(i, { name: e.target.value })} />
            <input className="field-input mono" placeholder="command（如 npx）" aria-label="命令" value={s.command} onChange={(e) => setAt(i, { command: e.target.value })} />
            <input
              className="field-input mono"
              placeholder="args（空格分隔）"
              aria-label="参数"
              value={s.args.join(' ')}
              onChange={(e) => setAt(i, { args: e.target.value.split(/\s+/).filter(Boolean) })}
            />
            <span className="mcp-env">
              {(s.env ?? []).map((kv, k) => (
                <span className="hook-row" key={k}>
                  <input
                    className="field-input mono"
                    placeholder="KEY"
                    aria-label="环境变量名"
                    value={kv.key}
                    onChange={(e) => setAt(i, { env: s.env.map((x, j) => (j === k ? { ...x, key: e.target.value } : x)) })}
                  />
                  <input
                    className="field-input mono"
                    placeholder="value"
                    aria-label="环境变量值"
                    value={kv.value}
                    onChange={(e) => setAt(i, { env: s.env.map((x, j) => (j === k ? { ...x, value: e.target.value } : x)) })}
                  />
                  <button className="btn btn-ghost btn-sm" onClick={() => setAt(i, { env: s.env.filter((_, j) => j !== k) })}>
                    移除
                  </button>
                </span>
              ))}
              <button className="btn btn-ghost btn-sm" onClick={() => setAt(i, { env: [...(s.env ?? []), { key: '', value: '' }] })}>
                + 环境变量
              </button>
            </span>
            <span className="mcp-actions">
              <Switch checked={s.enabled} label={`${s.name || s.id} 启用`} onChange={(v) => setAt(i, { enabled: v })} />
              <button
                className="btn btn-ghost btn-sm lift"
                onClick={() => {
                  void rpcCall('mcp/test', { id: s.id }).then((r) => flash(r.ok ? `「${s.name || s.id}」连接正常` : `测试失败：${r.error ?? '内核未提供 mcp/test'}`));
                }}
              >
                测试连接
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setJsonEdit(jsonEdit === i ? null : i)}>
                JSON
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setServers(servers.filter((_, j) => j !== i))}>
                删除
              </button>
            </span>
            {jsonEdit === i ? (
              <textarea
                className="field-input checklist-input"
                rows={6}
                aria-label="服务器配置 JSON"
                value={JSON.stringify(s, null, 2)}
                onChange={(e) => {
                  try {
                    const parsed = JSON.parse(e.target.value) as McpServer;
                    setAt(i, parsed);
                  } catch {
                    /* 编辑中：保持上次有效值 */
                  }
                }}
              />
            ) : null}
          </div>
        ))}
      </div>
      <div className="modal-actions">
        <button
          className="btn btn-ghost lift"
          onClick={() => setServers([...servers, { id: `server-${servers.length + 1}`, name: '新服务器', command: 'npx', args: [], env: [], enabled: true }])}
        >
          添加服务器
        </button>
        <SaveBar
          label="保存 MCP 配置"
          onSave={() => {
            void saveConfig({ mcp: { servers } } as Record<string, unknown>);
            flash('MCP 配置已保存');
          }}
        />
      </div>
    </SectionCard>
  );
}

/* ================= Agents ================= */

export function AgentsPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [agents, setAgents] = useState(slice(config, 'agents'));
  const [ask, setAsk] = useState(slice(config, 'ask_user_policy') as string);
  const [shell, setShell] = useState(slice(config, 'shell') as string);

  useEffect(() => {
    setAgents(slice(config, 'agents'));
    setAsk(slice(config, 'ask_user_policy') as string);
    setShell(slice(config, 'shell') as string);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="Agent 团队">
        <Row title="协调模式" hint="开启后圆桌由协调者规划分工：先拆解任务再按成员特长分派（config.agents.coordinator）">
          <Switch checked={agents.coordinator} label="协调模式" onChange={(v) => setAgents({ ...agents, coordinator: v })} />
        </Row>
        <Row title="圆桌上限" hint={`一个小组最多 ${agents.roundtable_max} 个成员会话（2 – 6，config.agents.roundtable_max）`}>
          <div className="slider-row">
            <input type="range" min={2} max={6} step={1} value={agents.roundtable_max} onChange={(e) => setAgents({ ...agents, roundtable_max: Number(e.target.value) })} aria-label="圆桌上限" />
            <span className="slider-value mono">{agents.roundtable_max}</span>
          </div>
        </Row>
        <Row title="共享记忆" hint="组内成员共享讨论上下文（config.agents.share_memory）">
          <Switch checked={agents.share_memory} label="共享记忆" onChange={(v) => setAgents({ ...agents, share_memory: v })} />
        </Row>
      </SectionCard>

      <SectionCard title="提问设置">
        <Row title="提问策略" hint="阻塞=暂停任务等待回答；跳过=不暂停，问题留在对话中；自动=由 Agent 决定是否等待（config.ask_user_policy）">
          <Seg
            ariaLabel="提问策略"
            value={ask}
            options={[
              { value: 'block', label: '阻塞', hint: '暂停任务，等待回答后继续执行' },
              { value: 'skip', label: '跳过', hint: '不暂停任务，问题留在对话中' },
              { value: 'auto', label: '自动', hint: '由 Agent 根据问题判断是否等待回答' },
            ]}
            onChange={setAsk}
          />
        </Row>
      </SectionCard>

      <SectionCard title="Agent 命令 Shell">
        <Row title="Shell" hint="run_command 工具默认使用的命令解释器（config.shell）">
          <Seg
            ariaLabel="Shell"
            value={shell}
            options={[
              { value: 'cmd', label: 'cmd' },
              { value: 'powershell', label: 'PowerShell' },
              { value: 'git-bash', label: 'Git Bash' },
            ]}
            onChange={setShell}
          />
        </Row>

        <SaveBar
          label="保存 Agents 设置"
          onSave={() => {
            void saveConfig({ agents, ask_user_policy: ask, shell } as Record<string, unknown>);
            flash('Agents 设置已保存');
          }}
        />
      </SectionCard>
    </>
  );
}

/* ================= 钩子 ================= */

type Hook = SettingsSlices['hooks'][number];

const HOOK_EVENTS = [
  { id: 'turn_start', label: '回合开始' },
  { id: 'turn_end', label: '回合结束' },
  { id: 'tool_call', label: '工具调用后' },
  { id: 'pre_tool_call', label: '工具调用前' },
];

export function HooksPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [hooks, setHooks] = useState<Hook[]>(slice(config, 'hooks'));

  useEffect(() => {
    setHooks(slice(config, 'hooks'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const setAt = (i: number, patch: Partial<Hook>) => setHooks(hooks.map((h, j) => (j === i ? { ...h, ...patch } : h)));

  return (
    <SectionCard title="钩子">
      <p className="settings-hint">生命周期钩子：内核在对应事件执行命令行，可配置超时与失败策略（config.hooks）。</p>
      {hooks.map((h, i) => (
        <div className="hook-group" key={h.id}>
          <div className="hook-row">
            <input className="field-input" placeholder="钩子名称" aria-label="钩子名称" value={h.name} onChange={(e) => setAt(i, { name: e.target.value })} />
            <Switch checked={h.enabled} label={`${h.name || h.id} 启用`} onChange={(v) => setAt(i, { enabled: v })} />
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (window.confirm(`删除钩子「${h.name || h.id}」？`)) setHooks(hooks.filter((_, j) => j !== i));
              }}
            >
              删除
            </button>
          </div>
          <div className="hook-row">
            <input className="field-input mono" placeholder="命令行，如 python scripts/hook.py" aria-label="命令行" value={h.command} onChange={(e) => setAt(i, { command: e.target.value })} />
          </div>
          <div className="field-label">触发事件</div>
          <div className="hook-events">
            {HOOK_EVENTS.map((ev) => (
              <label key={ev.id} className="hook-event">
                <input
                  type="checkbox"
                  checked={h.events.includes(ev.id)}
                  onChange={(e) =>
                    setAt(i, { events: e.target.checked ? [...h.events, ev.id] : h.events.filter((x) => x !== ev.id) })
                  }
                />
                {ev.label} <span className="field-dim mono">{ev.id}</span>
              </label>
            ))}
          </div>
          <div className="hook-row">
            <label className="field">
              <span className="field-label">超时（秒）</span>
              <input className="field-input" value={String(h.timeout_s)} inputMode="numeric" onChange={(e) => setAt(i, { timeout_s: parseInt(e.target.value, 10) || 30 })} />
            </label>
            <label className="field">
              <span className="field-label">失败策略</span>
              <StyledSelect ariaLabel="失败策略" width={180} value={h.failure} onChange={(v) => setAt(i, { failure: v as Hook['failure'] })} options={[{"value":"ignore","label":"忽略"},{"value":"notify","label":"通知"},{"value":"abort","label":"中止"}]} />
            </label>
          </div>
        </div>
      ))}
      <div className="modal-actions">
        <button
          className="btn btn-ghost lift"
          onClick={() =>
            setHooks([...hooks, { id: `hook-${Date.now().toString(36)}`, name: '新钩子', events: ['turn_end'], command: '', timeout_s: 30, failure: 'ignore', enabled: true }])
          }
        >
          新建钩子
        </button>
        <SaveBar
          label="保存钩子设置"
          onSave={() => {
            void saveConfig({ hooks } as Record<string, unknown>);
            flash('钩子设置已保存');
          }}
        />
      </div>
    </SectionCard>
  );
}
