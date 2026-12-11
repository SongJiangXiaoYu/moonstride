/**
 * 设置（1:1 复刻 MiniMax Code 内部文案与导航结构 × 黑白雾绿体系）：
 * 顶部「← 返回应用」+「搜索设置…」（过滤到叶子条目）；左分组导航（独立滚动 +
 * 选中态滚入视野 + 选中胶囊）；右侧行式设置项。
 * 全部条目真实生效（config/set 定死 schema + 系统集成）；详见覆盖度报告。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../state/store';
import { GeneralPanel, AppearancePanel, VoicePanel, ShortcutsPanel, PersonalizePanel, BrowserPanel } from './settings/Panels1';
import { PluginsPanel, SkillsPanel, McpPanel, AgentsPanel, HooksPanel } from './settings/Panels2';
import { UsagePanel, StoragePanel, ConnectionPanel, AccountPanel, CodeReviewPanel, WorktreePanel, ArchivePanel } from './settings/Panels3';

type SettingsTab =
  | 'general'
  | 'appearance'
  | 'voice'
  | 'shortcuts'
  | 'personalize'
  | 'browser'
  | 'plugins'
  | 'skills'
  | 'mcp'
  | 'agents'
  | 'hooks'
  | 'usage'
  | 'storage'
  | 'connection'
  | 'account'
  | 'code-review'
  | 'worktree'
  | 'archived';

const NAV_GROUPS: Array<{ group: string; items: Array<{ id: SettingsTab; label: string; keywords: string }> }> = [
  {
    group: '偏好',
    items: [
      { id: 'general', label: '通用', keywords: '模式 编程开发 日常工作 应用 托盘 菜单栏 自启动 唤醒 通知 灰度 PTC 索引 coding daily' },
      { id: 'appearance', label: '外观', keywords: '主题 明暗 强调色 背景 前景 壁纸 对比度 密度 代码字体 聊天列宽 导出 导入' },
      { id: 'voice', label: '语音', keywords: '麦克风 权限 听写 朗读 tts speech 语速 快捷键 push-to-talk' },
      { id: 'shortcuts', label: '快捷键', keywords: '键盘 hotkey ctrl 小窗 发送 跟进 重置' },
      { id: 'personalize', label: '个性化', keywords: '用户称呼 自定义指令 关于你 记忆 抽取模型 user_name' },
      { id: 'browser', label: '浏览器', keywords: 'web_fetch 超时 user_agent 缓存 清除 反馈' },
    ],
  },
  {
    group: '插件',
    items: [
      { id: 'plugins', label: '插件', keywords: '权限 矩阵 工具 市场 安装 剪贴板 bypass' },
      { id: 'skills', label: '技能', keywords: '技能库 skills SKILL.md 新建 编辑 git 上传' },
      { id: 'mcp', label: 'MCP', keywords: '服务器 测试连接 JSON 环境变量 stdio sse' },
      { id: 'agents', label: 'Agents', keywords: '团队 协调 提问策略 shell 圆桌 roundtable' },
      { id: 'hooks', label: '钩子', keywords: 'hooks 生命周期 超时 失败策略 turn_start tool_call' },
    ],
  },
  {
    group: '管理',
    items: [
      { id: 'usage', label: '用量与模型', keywords: '模型 API key BYOK provider xiaomi MiMo 用量 token 成本 预算 审批 failover 顾问 记忆模型 CSV 账单' },
      { id: 'storage', label: '存储空间', keywords: '记忆 会话 技能 缓存 清理 自动清理 备份 截图' },
      { id: 'connection', label: '连接', keywords: '网关 配对 SSH webhook 端口 测试分支' },
      { id: 'account', label: '账户', keywords: '资料 昵称 头像 导出 清除 关于 许可证' },
    ],
  },
  {
    group: '编码',
    items: [
      { id: 'code-review', label: '代码审查', keywords: '审查模式 快速 标准 严格 checklist 间隔' },
      { id: 'worktree', label: '工作树', keywords: 'worktree git 分支 新建 移除 基准目录' },
    ],
  },
  {
    group: '归档',
    items: [{ id: 'archived', label: '已归档任务', keywords: '归档 恢复 删除 批量 项目分组' }],
  },
];

export function SettingsPage() {
  const { setView, settingsJump, setSettingsJump } = useApp();
  const [tab, setTab] = useState<SettingsTab>('general');
  const [query, setQuery] = useState('');
  const [savedFlash, setSavedFlash] = useState('');
  const navRef = useRef<HTMLElement | null>(null);

  const flash = (msg: string) => {
    setSavedFlash(msg);
    setTimeout(() => setSavedFlash(''), 1800);
  };

  // 「配置模型」等跳转直达
  useEffect(() => {
    if (settingsJump) {
      setTab(settingsJump as SettingsTab);
      setSettingsJump(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsJump]);

  // 滚动 bug 修复（0）：导航列独立滚动 + 选中态滚入视野
  useEffect(() => {
    const row = navRef.current?.querySelector<HTMLElement>('.settings-nav-row.active');
    row?.scrollIntoView({ block: 'nearest' });
  }, [tab, query]);

  /* 页头：当前分区标题（与内容列同列同宽） */
  const pageTitle = useMemo(() => NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === tab)?.label ?? '', [tab]);

  /* 搜索：过滤到叶子条目 */
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAV_GROUPS;
    return NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((it) => `${it.label} ${it.keywords}`.toLowerCase().includes(q)),
    })).filter((g) => g.items.length > 0);
  }, [query]);

  const panel = (id: SettingsTab) => {
    switch (id) {
      case 'general':
        return <GeneralPanel flash={flash} />;
      case 'appearance':
        return <AppearancePanel flash={flash} />;
      case 'voice':
        return <VoicePanel flash={flash} />;
      case 'shortcuts':
        return <ShortcutsPanel flash={flash} />;
      case 'personalize':
        return <PersonalizePanel flash={flash} />;
      case 'browser':
        return <BrowserPanel flash={flash} />;
      case 'plugins':
        return <PluginsPanel flash={flash} />;
      case 'skills':
        return <SkillsPanel flash={flash} />;
      case 'mcp':
        return <McpPanel flash={flash} />;
      case 'agents':
        return <AgentsPanel flash={flash} />;
      case 'hooks':
        return <HooksPanel flash={flash} />;
      case 'usage':
        return <UsagePanel flash={flash} />;
      case 'storage':
        return <StoragePanel flash={flash} />;
      case 'connection':
        return <ConnectionPanel flash={flash} />;
      case 'account':
        return <AccountPanel flash={flash} />;
      case 'code-review':
        return <CodeReviewPanel flash={flash} />;
      case 'worktree':
        return <WorktreePanel flash={flash} />;
      case 'archived':
        return <ArchivePanel flash={flash} />;
      default:
        return null;
    }
  };

  return (
    <section className="page settings-page">
      <div className="settings-topbar">
        <button className="btn btn-ghost btn-sm lift" onClick={() => setView('home')}>
          ← 返回应用
        </button>
        <input className="settings-search" placeholder="搜索设置…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="搜索设置" />
        {savedFlash ? <span className="saved-flash">{savedFlash}</span> : null}
      </div>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分区" ref={navRef}>
          {filteredGroups.length === 0 ? (
            <div className="settings-hint">没有匹配「{query}」的设置项。</div>
          ) : (
            filteredGroups.map((g) => (
              <div key={g.group} className="settings-nav-group">
                <div className="settings-nav-group-title">{g.group}</div>
                {g.items.map((t) => (
                  <button key={t.id} className={`settings-nav-row ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            ))
          )}
        </nav>

        <div className="settings-panel">
          <div className="settings-column">
            <h2 className="settings-page-title">{pageTitle}</h2>
            {panel(tab)}
          </div>
        </div>
      </div>
    </section>
  );
}
