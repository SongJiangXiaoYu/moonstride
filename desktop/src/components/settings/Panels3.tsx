/**
 * 设置面板（三）：用量与模型 / 存储空间 / 连接 / 账户 / 代码审查 / 工作树 / 归档。
 * BYOK id 与内核 llm/registry 对齐；导出/清理/工作树管理经 rpcCall 真实执行（未实现时如实降级）。
 */
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../state/store';
import { approvalPatch, getApprovalMode } from '../../lib/kernel-config';
import { fmtCost, fmtTokens, modelLabelOf, DEMO_MODEL, mergeModelOptions } from '../../lib/cockpit';
import { slice } from '../../lib/settings-schema';
import { downloadText, pickDirectory } from '../../lib/system';
import { Seg, Switch, Row, SectionCard, SaveBar, Field, StyledSelect } from './shared';
import type { PanelProps } from './Panels1';

interface ProviderDraft {
  base_url: string;
  model: string;
  api_key: string;
}

const PROVIDERS: Array<{ id: string; label: string; defaultBaseUrl: string; defaultModel: string }> = [
  { id: 'xiaomi', label: '小米 MiMo', defaultBaseUrl: 'https://token-plan-cn.xiaomimimo.com/v1', defaultModel: 'mimo-v2.6-pro' },
  { id: 'openai', label: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o' },
  { id: 'deepseek', label: 'DeepSeek', defaultBaseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { id: 'qwen-dashscope', label: '通义千问', defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-max' },
  { id: 'zhipu', label: '智谱 GLM', defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus' },
  { id: 'moonshot-kimi', label: 'Kimi / Moonshot', defaultBaseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k' },
  { id: 'minimax', label: 'MiniMax', defaultBaseUrl: 'https://api.minimax.chat/v1', defaultModel: 'MiniMax-Text-01' },
  { id: 'siliconflow', label: 'SiliconFlow', defaultBaseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3' },
  { id: 'custom', label: '自定义（OpenAI 兼容）', defaultBaseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'custom-model' },
];

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '•'.repeat(key.length);
  return '•'.repeat(Math.min(20, key.length - 4)) + key.slice(-4);
}

/* ================= 用量与模型 ================= */

export function UsagePanel({ flash }: PanelProps) {
  const { config, saveConfig, health, sessionMeta, tracesBySession, loadTraces, sessions } = useApp();
  const cfg = (config ?? {}) as Record<string, unknown>;
  const [drafts, setDrafts] = useState<Record<string, ProviderDraft>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [maxTurns, setMaxTurns] = useState('');
  const [maxCost, setMaxCost] = useState('');
  const [failover, setFailover] = useState(slice(config, 'failover'));
  const [advisor, setAdvisor] = useState(slice(config, 'advisor'));
  const [memModel, setMemModel] = useState(slice(config, 'memory_model') as string);

  useEffect(() => {
    const providers = (cfg.providers ?? {}) as Record<string, Partial<ProviderDraft> | undefined>;
    const next: Record<string, ProviderDraft> = {};
    for (const p of PROVIDERS) {
      const saved = providers[p.id] ?? {};
      next[p.id] = { base_url: saved.base_url ?? p.defaultBaseUrl, model: saved.model ?? p.defaultModel, api_key: saved.api_key ?? '' };
    }
    setDrafts(next);
    setMaxTurns(String((cfg.budget as Record<string, unknown> | undefined)?.max_turns ?? 25));
    setMaxCost(String((cfg.budget as Record<string, unknown> | undefined)?.max_cost_usd ?? 1.0));
    setFailover(slice(config, 'failover'));
    setAdvisor(slice(config, 'advisor'));
    setMemModel(slice(config, 'memory_model') as string);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  useEffect(() => {
    for (const s of sessions) void loadTraces(s.session_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.length]);

  const models = (health?.models ?? []) as Array<{ provider: string; id: string; label: string }>;
  const current = config?.model;

  const usageStats = useMemo(() => {
    let metaTurns = 0;
    let cost = 0;
    let inTok = 0;
    let outTok = 0;
    for (const m of Object.values(sessionMeta)) {
      metaTurns += m.turns;
      cost += m.costUsd;
      inTok += m.tokens.input_tokens;
      outTok += m.tokens.output_tokens;
    }
    let traceTurns = 0;
    let toolsAll = 0;
    let toolsOk = 0;
    for (const evs of Object.values(tracesBySession)) {
      for (const ev of evs) {
        if (ev.kind === 'turn_end') traceTurns += 1;
        if (ev.kind === 'tool_call_end') {
          toolsAll += 1;
          if ((ev.data as Record<string, unknown> | undefined)?.ok) toolsOk += 1;
        }
      }
    }
    return { turns: traceTurns || metaTurns, cost, inTok, outTok, successRate: toolsAll > 0 ? Math.round((toolsOk / toolsAll) * 100) : null };
  }, [sessionMeta, tracesBySession]);

  return (
    <>
      <SectionCard title="活动模型">
        <Row title="当前模型" hint="config/set 更新 model 字段，立即生效；演示模型带「演示模式」标注">
          <StyledSelect
            ariaLabel="当前模型"
            width={240}
            value={current ? `${current.provider}:${current.id}` : ''}
            onChange={(v) => {
              const [provider, id] = v.split(':');
              if (provider && id) {
                void saveConfig({ model: { provider, id } });
                flash('模型已切换');
              }
            }}
            options={mergeModelOptions(models, DEMO_MODEL).map((o) => ({
              value: o.value,
              label: modelLabelOf(o.label, o.value),
            }))}
          />
        </Row>
        <Row title="API Key" hint={`写入 providers.<id>.api_key，保存后立即可用于调用（当前 ${current?.provider ?? '—'}）`}>
          <div className="key-row" style={{ minWidth: 260 }}>
            <input
              className="field-input mono"
              type="password"
              placeholder="sk-…"
              value={drafts[current?.provider ?? '']?.api_key ?? ''}
              onChange={(e) => {
                const pid = current?.provider ?? 'custom';
                const d = drafts[pid] ?? { base_url: '', model: '', api_key: '' };
                setDrafts({ ...drafts, [pid]: { ...d, api_key: e.target.value } });
              }}
            />
            <button
              className="btn btn-primary btn-sm"
              type="button"
              onClick={() => {
                const pid = current?.provider;
                if (!pid) return;
                const d = drafts[pid];
                if (!d) return;
                void saveConfig({
                  providers: {
                    [pid]: { base_url: d.base_url, model: d.model, api_key: d.api_key },
                  },
                });
                flash('API Key 已保存');
              }}
            >
              保存
            </button>
          </div>
        </Row>
      </SectionCard>

      <SectionCard title="用量">
        <div className="about-grid">
          <div className="about-row"><span>回合数（turn_end 轨迹）</span><b className="mono num">{usageStats.turns}</b></div>
          <div className="about-row"><span>工具成功率（tool_call_end）</span><b className="mono num">{usageStats.successRate !== null ? `${usageStats.successRate}%` : '—'}</b></div>
          <div className="about-row"><span>Token 用量</span><b className="mono num">{fmtTokens(usageStats.inTok)} in / {fmtTokens(usageStats.outTok)} out</b></div>
          <div className="about-row"><span>累计成本</span><b className="mono num">{fmtCost(usageStats.cost)}</b></div>
        </div>
        <div className="modal-actions">
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              const rows = ['回合数,工具成功率,token_in,token_out,累计成本'];
              rows.push(`${usageStats.turns},${usageStats.successRate ?? ''},${usageStats.inTok},${usageStats.outTok},${usageStats.cost.toFixed(4)}`);
              downloadText('moonstride-usage.csv', rows.join('\n'), 'text/csv');
              flash('用量已导出 CSV');
            }}
          >
            导出用量 CSV
          </button>
        </div>
      </SectionCard>

      <SectionCard title="备用账号容错">
        <Row title="开启备用账号容错" hint="主账号失败时自动切换备选 provider/model（config.failover.enabled）">
          <Switch checked={failover.enabled} label="备用账号容错" onChange={(v) => setFailover({ ...failover, enabled: v })} />
        </Row>
        <Row title="备选 Provider" hint="config.failover.provider">
          <StyledSelect ariaLabel="故障转移模型" width={220} value={failover.provider} onChange={(v) => setFailover({ ...failover, provider: v })} options={[{value:"",label:"未设置"}]} />
        </Row>
        <Row title="备选模型" hint="config.failover.model">
          <input className="field-input mono" value={failover.model} placeholder="例如 deepseek-chat" onChange={(e) => setFailover({ ...failover, model: e.target.value })} />
        </Row>
      </SectionCard>

      <SectionCard title="记忆模型">
        <Row title="记忆抽取模型" hint="抽取与整理长期记忆所用的模型，更换后从下一次记忆任务起生效（config.memory_model）">
          <StyledSelect ariaLabel="记忆模型" width={220} value={memModel} onChange={(v) => setMemModel(v)} options={[{value:"",label:"跟随活动模型"}]} />
        </Row>
      </SectionCard>

      <SectionCard title="顾问">
        <Row title="顾问模式" hint="让另一个模型担任顾问，审阅主模型的工作并给出建议（config.advisor.enabled）">
          <Switch checked={advisor.enabled} label="顾问模式" onChange={(v) => setAdvisor({ ...advisor, enabled: v })} />
        </Row>
        <Row title="顾问模型" hint="建议选比主模型更强的模型（config.advisor.model）">
          <select className="select" value={advisor.model} onChange={(e) => setAdvisor({ ...advisor, model: e.target.value })}>
            <option value="">未设置</option>
            {models.map((m) => (
              <option key={`${m.provider}:${m.id}`} value={`${m.provider}:${m.id}`}>
                {m.label}
              </option>
            ))}
          </select>
        </Row>
        <Row title="审阅间隔" hint="主模型每走这么多步，顾问审阅一次。数字越小检查越勤，但更慢、更费用量（config.advisor.interval）">
          <div className="slider-row">
            <input type="range" min={1} max={20} step={1} value={advisor.interval} onChange={(e) => setAdvisor({ ...advisor, interval: Number(e.target.value) })} aria-label="审阅间隔" />
            <span className="slider-value mono">每 {advisor.interval} 步</span>
          </div>
        </Row>
      </SectionCard>

      <SectionCard title="Provider 配置（BYOK）">
        <p className="settings-hint">
          API Key 经 <code>config/set</code> 写入 <code>providers.&lt;id&gt;.api_key</code>（内核 llm/registry 同路径读取），保存后 <code>app/health</code> 的{' '}
          <code>configured</code> 即为 true。
        </p>
        <div className="provider-grid">
          {PROVIDERS.map((p) => {
            const d = drafts[p.id] ?? { base_url: p.defaultBaseUrl, model: p.defaultModel, api_key: '' };
            return (
              <div className="provider-card" key={p.id}>
                <div className="provider-head">
                  <span className="provider-name">{p.label}</span>
                  <span className="provider-id mono">
                    {p.id} {d.api_key ? '· 已配置' : ''}
                  </span>
                </div>
                <Field label="base_url">
                  <input className="field-input mono" value={d.base_url} onChange={(e) => setDrafts({ ...drafts, [p.id]: { ...d, base_url: e.target.value } })} />
                </Field>
                <Field label="model">
                  <input className="field-input mono" value={d.model} onChange={(e) => setDrafts({ ...drafts, [p.id]: { ...d, model: e.target.value } })} />
                </Field>
                <Field label={`api_key（${d.api_key ? maskKey(d.api_key) : '未设置'}）`}>
                  <div className="key-row">
                    <input
                      className="field-input mono"
                      type={revealed[p.id] ? 'text' : 'password'}
                      value={d.api_key}
                      placeholder="sk-…"
                      onChange={(e) => setDrafts({ ...drafts, [p.id]: { ...d, api_key: e.target.value } })}
                    />
                    <button className="icon-btn" title="显示/隐藏" onClick={() => setRevealed({ ...revealed, [p.id]: !revealed[p.id] })}>
                      {revealed[p.id] ? '◉' : '○'}
                    </button>
                  </div>
                </Field>
                <button
                  className="btn btn-primary btn-sm lift"
                  onClick={() => {
                    void saveConfig({ providers: { ...drafts, [p.id]: d }, model: { provider: p.id, id: d.model } } as Record<string, unknown>);
                    flash(`${p.label} 已保存并设为活动模型`);
                  }}
                >
                  保存并设为活动模型
                </button>
              </div>
            );
          })}
        </div>
        <div className="modal-actions">
          <button
            className="btn btn-primary lift"
            onClick={() => {
              void saveConfig({ providers: drafts } as Record<string, unknown>);
              flash('Provider 配置已保存');
            }}
          >
            保存全部 Provider
          </button>
        </div>
      </SectionCard>

      <SectionCard title="授权与预算">
        <Row title="审批模式" hint="工具调用授权（config/set 更新 permissions.approval_mode）">
          <Seg
            ariaLabel="审批模式"
            value={getApprovalMode(config)}
            options={[
              { value: 'confirm', label: '权限确认', hint: '危险工具调用需人工确认（默认）' },
              { value: 'auto', label: '始终授权', hint: '工具调用自动通过' },
              { value: 'deny', label: '拒绝工具', hint: '仅纯对话' },
            ]}
            onChange={(v: string) => {
              void saveConfig(approvalPatch(config, v as 'auto' | 'confirm' | 'deny'));
              flash('审批模式已更新');
            }}
          />
        </Row>
        <div className="budget-row">
          <Field label="最大轮次（max_turns）">
            <input className="field-input" value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="最大成本（max_cost_usd）">
            <input className="field-input" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} inputMode="decimal" />
          </Field>
          <button
            className="btn btn-primary budget-save lift"
            onClick={() => {
              const turns = parseInt(maxTurns, 10);
              const cost = parseFloat(maxCost);
              void saveConfig({ budget: { max_turns: Number.isFinite(turns) ? turns : 25, max_cost_usd: Number.isFinite(cost) ? cost : 1.0 } });
              flash('预算已保存');
            }}
          >
            保存预算
          </button>
        </div>
      </SectionCard>

      <SectionCard title="账单">
        <p className="settings-hint">本地版无订阅、无会员、无发票。上方「用量」明细即账单：按 token 与工具调用统计的真实消耗。</p>
      </SectionCard>

      <SaveBar
        label="保存模型与容错设置"
        onSave={() => {
          void saveConfig({ failover, advisor, memory_model: memModel } as Record<string, unknown>);
          flash('模型与容错设置已保存');
        }}
      />
    </>
  );
}

/* ================= 存储空间 ================= */

export function StoragePanel({ flash }: PanelProps) {
  const { config, saveConfig, health, memory, sessions, skills, archivedIds, deleteSession, loadMemory, rpcCall } = useApp();
  const [rules, setRules] = useState(slice(config, 'auto_cleanup'));
  const [extra, setExtra] = useState<{ cacheBytes: number }>({ cacheBytes: -1 });

  useEffect(() => {
    setRules(slice(config, 'auto_cleanup'));
    void loadMemory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const memoryBytes = (memory ?? []).reduce((n, m) => n + ((m.content as string) ?? '').length, 0);
  const sessionMessages = sessions.reduce((n, s) => n + (s.message_count ?? 0), 0);
  const stats = [
    { label: '记忆', bytes: memoryBytes, color: 'var(--ms-color-accent)' },
    { label: '会话', bytes: sessionMessages * 480, color: 'var(--ms-color-info)' },
    { label: '技能', bytes: (skills ?? []).length * 2048, color: 'var(--ms-color-success)' },
    { label: '缓存', bytes: extra.cacheBytes >= 0 ? extra.cacheBytes : 0, color: 'var(--ms-color-warning)' },
  ];
  const total = Math.max(1, stats.reduce((n, s) => n + s.bytes, 0));

  return (
    <>
      <SectionCard title="存储空间">
        <div className="storage-bars">
          {stats.map((s) => (
            <div key={s.label} className="storage-bar-row">
              <span className="storage-bar-label">{s.label}</span>
              <span className="storage-bar-track">
                <i style={{ width: `${Math.round((s.bytes / total) * 100)}%`, background: s.color }} />
              </span>
              <span className="storage-bar-value mono num">{Math.max(1, Math.round(s.bytes / 1024))} KB</span>
            </div>
          ))}
        </div>
        <div className="about-grid">
          <div className="about-row"><span>记忆</span><b className="mono num">{health?.memory.count ?? memory.length} 条</b></div>
          <div className="about-row"><span>会话</span><b className="mono num">{sessions.length} 个 · {sessionMessages} 条消息</b></div>
          <div className="about-row"><span>技能</span><b className="mono num">{(skills ?? []).length} 个</b></div>
          <div className="about-row"><span>归档</span><b className="mono num">{archivedIds.length} 个</b></div>
          <div className="about-row"><span>本地数据目录</span><b className="mono">~/.moonstride/</b></div>
        </div>
      </SectionCard>

      <SectionCard title="自动清理规则">
        <Row title="备份保留天数" hint="超过天数的备份自动清理（config.auto_cleanup.backup_days）">
          <input className="field-input" value={String(rules.backup_days)} inputMode="numeric" onChange={(e) => setRules({ ...rules, backup_days: parseInt(e.target.value, 10) || 30 })} />
        </Row>
        <Row title="缓存保留天数" hint="web_fetch 等缓存超过天数自动清理（config.auto_cleanup.cache_days）">
          <input className="field-input" value={String(rules.cache_days)} inputMode="numeric" onChange={(e) => setRules({ ...rules, cache_days: parseInt(e.target.value, 10) || 7 })} />
        </Row>
        <Row title="截图缓存上限" hint="单位 MB，超限自动清理（config.auto_cleanup.screenshot_cache_mb）">
          <input className="field-input" value={String(rules.screenshot_cache_mb)} inputMode="numeric" onChange={(e) => setRules({ ...rules, screenshot_cache_mb: parseInt(e.target.value, 10) || 200 })} />
        </Row>
      </SectionCard>

      <SectionCard title="立即清理">
        <div className="modal-actions">
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              void rpcCall('browser/clear_cache', {}).then((r) => {
                setExtra({ cacheBytes: 0 });
                flash(r.ok ? '缓存已清理' : `清理失败：${r.error ?? '内核未提供 browser/clear_cache'}`);
              });
            }}
          >
            清理缓存
          </button>
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              for (const id of archivedIds) deleteSession(id);
              flash('已清空归档会话');
            }}
          >
            清理归档会话（{archivedIds.length} 个）
          </button>
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              const eps = (memory ?? []).filter((m) => m.type === 'episodic');
              for (const m of eps) void rpcCall('memory/forget', { id: m.id });
              flash(`已清理 ${eps.length} 条 episodic 记忆`);
            }}
          >
            清理 episodic 记忆
          </button>
        </div>

        <SaveBar
          label="保存自动清理规则"
          onSave={() => {
            void saveConfig({ auto_cleanup: rules } as Record<string, unknown>);
            flash('自动清理规则已保存');
          }}
        />
      </SectionCard>
    </>
  );
}

/* ================= 连接 ================= */

export function ConnectionPanel({ flash }: PanelProps) {
  const { config, saveConfig, connection, isMock, setPairOpen } = useApp();
  const [hosts, setHosts] = useState(slice(config, 'ssh_hosts'));
  const [webhook, setWebhook] = useState(slice(config, 'webhook_url') as string);
  const BASE = (window as unknown as { __MOONSTRIDE_BASE__?: string }).__MOONSTRIDE_BASE__ ?? '';

  useEffect(() => {
    setHosts(slice(config, 'ssh_hosts'));
    setWebhook(slice(config, 'webhook_url') as string);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="连接">
        <div className="about-grid">
          <div className="about-row"><span>网关地址</span><b className="mono">{BASE || 'http://127.0.0.1:47820'}</b></div>
          <div className="about-row">
            <span>连接状态</span>
            <b className="mono">
              {connection === 'open' ? '已连接' : connection === 'reconnecting' ? '重连中' : connection === 'connecting' ? '连接中' : '未连接'}
              {isMock ? '（MOCK 离线预览）' : ''}
            </b>
          </div>
        </div>
        <Row title="手机连接" hint="配对码 / 二维码接入手机端（真实配对）">
          <button className="btn btn-primary btn-sm lift" onClick={() => setPairOpen(true)}>
            打开配对 / 二维码
          </button>
        </Row>
      </SectionCard>

      <SectionCard title="SSH 连接管理">
        <p className="settings-hint">为远程工作树准备的 SSH 主机（config.ssh_hosts）。</p>
        {hosts.map((h, i) => (
          <div className="hook-row" key={h.id}>
            <input className="field-input" placeholder="名称" aria-label="SSH 名称" value={h.name} onChange={(e) => setHosts(hosts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input className="field-input mono" placeholder="host" aria-label="SSH 主机" value={h.host} onChange={(e) => setHosts(hosts.map((x, j) => (j === i ? { ...x, host: e.target.value } : x)))} />
            <input className="field-input mono" placeholder="user" aria-label="SSH 用户" value={h.user} onChange={(e) => setHosts(hosts.map((x, j) => (j === i ? { ...x, user: e.target.value } : x)))} />
            <input className="field-input mono" placeholder="port" aria-label="SSH 端口" value={String(h.port)} onChange={(e) => setHosts(hosts.map((x, j) => (j === i ? { ...x, port: parseInt(e.target.value, 10) || 22 } : x)))} />
            <input className="field-input mono" placeholder="密钥路径" aria-label="SSH 密钥路径" value={h.key_path} onChange={(e) => setHosts(hosts.map((x, j) => (j === i ? { ...x, key_path: e.target.value } : x)))} />
            <button className="btn btn-ghost btn-sm" onClick={() => setHosts(hosts.filter((_, j) => j !== i))}>
              删除
            </button>
          </div>
        ))}
        <div className="modal-actions">
          <button
            className="btn btn-ghost lift"
            onClick={() => setHosts([...hosts, { id: `ssh-${Date.now().toString(36)}`, name: '新主机', host: '', user: '', port: 22, key_path: '~/.ssh/id_ed25519' }])}
          >
            添加 SSH 连接
          </button>
          <SaveBar
            label="保存 SSH 连接"
            onSave={() => {
              void saveConfig({ ssh_hosts: hosts } as Record<string, unknown>);
              flash('SSH 连接已保存');
            }}
          />
        </div>
      </SectionCard>

      <SectionCard title="通知 Webhook">
        <Row title="Webhook URL" hint="任务完成 / 出错时向该 URL 发送 POST（config.webhook_url，内核落地事件触发）">
          <input className="field-input mono" value={webhook} placeholder="https://example.com/hooks/moonstride" onChange={(e) => setWebhook(e.target.value)} />
        </Row>
        <Row title="测试" hint="向 URL 发送一条测试事件">
          <button
            className="btn btn-ghost btn-sm lift"
            onClick={() => {
              if (!/^https?:\/\//.test(webhook)) return flash('请先填写 http(s) URL');
              void fetch(webhook, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source: 'moonstride', event: 'test', ts: new Date().toISOString() }),
              })
                .then((r) => flash(r.ok ? '测试事件已发送' : `发送失败：HTTP ${r.status}`))
                .catch((e) => flash(`发送失败：${String(e).slice(0, 60)}`));
            }}
          >
            发送测试事件
          </button>
        </Row>
        <SaveBar
          label="保存 Webhook"
          onSave={() => {
            void saveConfig({ webhook_url: webhook.trim() } as Record<string, unknown>);
            flash('Webhook 已保存');
          }}
        />
      </SectionCard>

      <SectionCard title="测试分支更新">
        <p className="settings-hint">提前灰度通道的更新先在测试分支验证后发布；开启「加入提前灰度」后自动跟踪（见 通用）。</p>
      </SectionCard>
    </>
  );
}

/* ================= 账户 ================= */

export function AccountPanel({ flash }: PanelProps) {
  const [avatar, setAvatar] = useState<string | null>(() => {
    try {
      return localStorage.getItem('moonstride.avatar');
    } catch {
      return null;
    }
  });
  const { config, saveConfig, health, isMock, memory, loadMemory, rpcCall, setPairOpen } = useApp();
  const [nickname, setNickname] = useState('');
  const cfg = (config ?? {}) as Record<string, unknown>;

  useEffect(() => {
    setNickname(String((cfg.profile as Record<string, unknown> | undefined)?.nickname ?? cfg.user_name ?? ''));
    void loadMemory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="个人资料">
        <div className="account-id">
          <button
            type="button"
            className="account-avatar-wrap"
            title="修改头像"
            onClick={() => {
              const input = document.createElement('input');
              input.type = 'file';
              input.accept = 'image/*';
              input.onchange = () => {
                const f = input.files?.[0];
                if (!f) return;
                const url = URL.createObjectURL(f);
                try {
                  localStorage.setItem('moonstride.avatar', url);
                } catch {
                  /* ignore */
                }
                setAvatar(url);
                flash('头像已更新');
              };
              input.click();
            }}
          >
            {avatar ? (
              <img className="account-avatar-img" src={avatar} alt="" />
            ) : (
              <span className="account-avatar mono" aria-hidden="true">
                {(nickname.trim()[0] ?? 'W').toUpperCase()}
              </span>
            )}
            <span className="account-avatar-edit">修改头像</span>
          </button>
          <div className="key-row">
            <input className="field-input" value={nickname} placeholder="昵称" onChange={(e) => setNickname(e.target.value)} />
            <button
              className="btn btn-primary btn-sm lift"
              onClick={() => {
                void saveConfig({ profile: { nickname: nickname.trim() }, user_name: nickname.trim() } as Record<string, unknown>);
                flash('资料已保存');
              }}
            >
              保存
            </button>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="数据">
        <Row title="数据导出" hint="导出全部配置与记忆为 JSON（真实下载）">
          <button
            className="btn btn-ghost btn-sm lift"
            onClick={() => {
              const payload = { version: 1, exported_at: new Date().toISOString(), config: cfg, memory: memory ?? [] };
              downloadText('moonstride-data-export.json', JSON.stringify(payload, null, 2));
              flash('数据已导出');
            }}
          >
            导出全部数据
          </button>
        </Row>
        <Row title="清除所有数据" hint="删除全部记忆与本地配置，无法恢复">
          <button
            className="btn btn-ghost btn-sm lift"
            onClick={() => {
              if (!window.confirm('清除所有数据？记忆与本地配置将被删除，无法恢复。')) return;
              for (const m of memory ?? []) void rpcCall('memory/forget', { id: m.id });
              void rpcCall('data/clear', {}).then(() => undefined);
              try {
                localStorage.clear();
              } catch {
                /* ignore */
              }
              flash('清除请求已执行（记忆删除为异步）');
            }}
          >
            清除所有数据
          </button>
        </Row>
      </SectionCard>

      <SectionCard title="关于">
        <div className="about-grid">
          <div className="about-row"><span>应用版本</span><b className="mono">0.1.0</b></div>
          <div className="about-row"><span>内核版本</span><b className="mono">{health?.kernel_version ?? '未连接'}</b></div>
          <div className="about-row"><span>运行模式</span><b className="mono">{isMock ? 'MOCK（离线预览）' : '本地内核'}</b></div>
          <div className="about-row"><span>许可证</span><b className="mono">内部预览（未发布开源许可）</b></div>
        </div>
        <div className="modal-actions">
          <button className="btn btn-ghost lift" onClick={() => setPairOpen(true)}>
            配对 / 二维码
          </button>
        </div>
      </SectionCard>
    </>
  );
}

/* ================= 代码审查 ================= */

const REVIEW_TEMPLATES: Record<string, string> = {
  fast: '检查明显错误与空值处理',
  standard: '检查明显错误与空值处理\n检查错误是否被吞掉\n检查测试覆盖新增逻辑',
  strict: '检查明显错误与空值处理\n检查错误是否被吞掉\n检查测试覆盖新增逻辑\n检查并发与资源释放\n检查安全风险（注入/越权/泄密）\n检查性能热点与复杂度',
};

export function CodeReviewPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [cr, setCr] = useState(slice(config, 'code_review'));

  useEffect(() => {
    setCr(slice(config, 'code_review'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <SectionCard title="代码审查">
      <Row title="审查模式" hint="快速=只查明显错误；标准=常规清单；严格=全量清单（config.code_review.mode）">
        <Seg
          ariaLabel="审查模式"
          value={cr.mode}
          options={[
            { value: 'fast', label: '快速' },
            { value: 'standard', label: '标准' },
            { value: 'strict', label: '严格' },
          ]}
          onChange={(v) => setCr({ ...cr, mode: v, checklist: REVIEW_TEMPLATES[v] })}
        />
      </Row>
      <Row title="审阅间隔" hint={`每 ${cr.interval} 步审查一次（config.code_review.interval）`}>
        <div className="slider-row">
          <input type="range" min={1} max={20} step={1} value={cr.interval} onChange={(e) => setCr({ ...cr, interval: Number(e.target.value) })} aria-label="审阅间隔" />
          <span className="slider-value mono">每 {cr.interval} 步</span>
        </div>
      </Row>
      <Field label="自定义审查规则（每行一条，config.code_review.checklist）">
        <textarea
          className="field-input checklist-input"
          rows={7}
          value={cr.checklist}
          placeholder="检查边界条件与空值处理"
          onChange={(e) => setCr({ ...cr, checklist: e.target.value })}
        />
      </Field>
      <SaveBar
        label="保存代码审查设置"
        onSave={() => {
          void saveConfig({ code_review: cr } as Record<string, unknown>);
          flash('代码审查设置已保存');
        }}
      />
    </SectionCard>
  );
}

/* ================= 工作树 ================= */

export function WorktreePanel({ flash }: PanelProps) {
  const { config, saveConfig, rpcCall } = useApp();
  const [wt, setWt] = useState(slice(config, 'worktree'));
  const [list, setList] = useState<Array<{ path: string; branch: string; created_at?: string }>>([]);
  const [filter, setFilter] = useState<'all' | 'recent' | 'older'>('all');
  const [search, setSearch] = useState('');
  const [newBranch, setNewBranch] = useState('');

  const refresh = () => {
    void rpcCall('worktree/list', {}).then((r) => {
      if (r.ok) setList(((r.result as { worktrees?: typeof list })?.worktrees ?? []) as typeof list);
      else setList([]);
    });
  };
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = list.filter((w) => {
    if (search && !`${w.branch} ${w.path}`.toLowerCase().includes(search.toLowerCase())) return false;
    const age = w.created_at ? Date.now() - Date.parse(w.created_at) : 0;
    if (filter === 'recent') return !w.created_at || age < 7 * 864e5;
    if (filter === 'older') return Boolean(w.created_at) && age >= 7 * 864e5;
    return true;
  });

  return (
    <>
      <SectionCard title="工作树">
        <Row title="基准目录" hint="git worktree 基准目录（config.worktree.base_dir），留空使用内核默认工作区">
          <div className="key-row">
            <input className="field-input mono" value={wt.base_dir} placeholder="例如 D:/work/monorepo" onChange={(e) => setWt({ ...wt, base_dir: e.target.value })} />
            <button
              className="btn btn-ghost btn-sm lift"
              onClick={() => {
                void pickDirectory().then((d) => d && setWt({ ...wt, base_dir: d }));
              }}
            >
              选择文件夹
            </button>
          </div>
        </Row>
      </SectionCard>

      <SectionCard title="管理工作树">
        <div className="hook-row">
          <Seg
            ariaLabel="时间筛选"
            value={filter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'recent', label: '近 7 天' },
              { value: 'older', label: '更早' },
            ]}
            onChange={setFilter}
          />
          <input className="field-input" placeholder="搜索分支" aria-label="搜索分支" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {shown.length === 0 ? (
          <p className="settings-hint">暂无工作树（内核未返回列表时为空；worktree/list 契约并行开发中）。</p>
        ) : (
          <div className="about-grid">
            {shown.map((w) => (
              <div key={w.path} className="about-row">
                <span>{w.branch} <span className="field-dim mono">{w.path}</span></span>
                <span>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      if (window.confirm(`移除工作树并删除本地分支「${w.branch}」？`)) {
                        void rpcCall('worktree/remove', { path: w.path, delete_branch: true }).then((r) => {
                          flash(r.ok ? '工作树已移除' : `移除失败：${r.error ?? '内核未提供 worktree/remove'}`);
                          refresh();
                        });
                      }
                    }}
                  >
                    移除
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="hook-row">
          <input className="field-input mono" placeholder="新工作树分支名" aria-label="新工作树分支名" value={newBranch} onChange={(e) => setNewBranch(e.target.value)} />
          <button
            className="btn btn-primary btn-sm lift"
            onClick={() => {
              if (!newBranch.trim()) return flash('请输入分支名');
              void rpcCall('worktree/create', { branch: newBranch.trim(), base_dir: wt.base_dir || undefined }).then((r) => {
                flash(r.ok ? '工作树已创建' : `创建失败：${r.error ?? '内核未提供 worktree/create'}`);
                if (r.ok) {
                  setNewBranch('');
                  refresh();
                }
              });
            }}
          >
            新建工作树
          </button>
        </div>
        <SaveBar
          label="保存工作树设置"
          onSave={() => {
            void saveConfig({ worktree: { base_dir: wt.base_dir.trim() } } as Record<string, unknown>);
            flash('工作树设置已保存');
          }}
        />
      </SectionCard>
    </>
  );
}

/* ================= 归档 ================= */

export function ArchivePanel({ flash }: PanelProps) {
  const { sessions, archivedIds, selectSession, deleteSession, unarchiveSession, archiveSession, health } = useApp();
  const [search, setSearch] = useState('');
  const workspace = (() => {
    const raw = (health as { workspace?: string; workspace_dir?: string; cwd?: string } | null)?.workspace ?? '';
    return raw || '工作区';
  })();

  const archived = sessions.filter((s) => archivedIds.includes(s.session_id));
  const active = sessions.filter((s) => !archivedIds.includes(s.session_id));
  const shown = archived.filter((s) => (s.title || '未命名会话').toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <SectionCard title="已归档任务">
      <div className="hook-row">
        <input className="field-input" placeholder="搜索已归档任务" aria-label="搜索已归档任务" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button
          className="btn btn-ghost btn-sm lift"
          onClick={() => {
            if (archived.length && window.confirm(`删除全部 ${archived.length} 个已归档任务？`)) {
              for (const s of archived) deleteSession(s.session_id);
              flash('已删除全部归档任务');
            }
          }}
        >
          删除全部
        </button>
        <button
          className="btn btn-ghost btn-sm lift"
          onClick={() => {
            if (active.length && window.confirm(`批量归档 ${active.length} 个任务？`)) {
              for (const s of active) archiveSession(s.session_id);
              flash('已批量归档');
            }
          }}
        >
          批量归档全部任务
        </button>
      </div>

      {shown.length === 0 ? (
        <p className="settings-hint">暂无已归档任务。会话右键「归档对话」会出现在这里。</p>
      ) : (
        <>
          <div className="field-label">{workspace}（项目分组）</div>
          <div className="about-grid">
            {shown.map((s) => (
              <div key={s.session_id} className="about-row">
                <span>{s.title || '未命名会话'}</span>
                <span>
                  <button className="btn btn-ghost btn-sm" onClick={() => selectSession(s.session_id)}>
                    打开
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => unarchiveSession(s.session_id)}>
                    恢复
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => deleteSession(s.session_id)}>
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </SectionCard>
  );
}
