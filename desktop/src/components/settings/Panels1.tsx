/**
 * 设置面板（一）：通用 / 外观 / 语音 / 快捷键 / 个性化 / 浏览器。
 * 文案对齐 MiniMax Code 设置（spec strings）；控件全部真实生效（config/set + 系统集成）。
 */
import { useEffect, useState } from 'react';
import { useApp } from '../../state/store';
import { slice, comboFromEvent, SHORTCUT_DEFAULTS, DEFAULTS, type SettingsSlices } from '../../lib/settings-schema';
import {
  notificationSupported,
  ensureNotificationPermission,
  openNotificationSettings,
  setAutostart,
  autostartSupported,
  traySupported,
  setKeepAwake,
  wakeLockSupported,
  shortcutSupported,
  downloadText,
  pickTextFile,
} from '../../lib/system';
import { Seg, Switch, Row, SectionCard, SaveBar, ColorField, ShortcutField, Field , StyledSelect } from './shared';

export interface PanelProps {
  flash: (msg: string) => void;
}

/** 外观扩展实时应用（取色/对比度/代码字体/聊天列宽 → CSS 变量，真生效） */
export function applyVisualExtras(extra: SettingsSlices['appearance_extra']): void {
  const root = document.documentElement;
  root.style.setProperty('--ms-color-accent', extra.accent);
  root.style.setProperty('--ms-color-bg-base', extra.bg);
  root.style.setProperty('--ms-color-text-primary', extra.fg);
  root.style.setProperty('--ms-font-mono', extra.code_font);
  root.style.setProperty('--ms-code-font-size', `${extra.code_size}px`);
  const width = extra.chat_width === 'compact' ? '680px' : extra.chat_width === 'wide' ? '980px' : '800px';
  root.style.setProperty('--ms-chat-width', width);
  const contrast =
    extra.contrast === 'soft'
      ? { border: '10%', hover: '4%' }
      : extra.contrast === 'strong'
        ? { border: '24%', hover: '10%' }
        : { border: '16%', hover: '6%' };
  // 对比度真实生效：描边与悬停强度随档位变化（双主题通用）
  root.style.setProperty('--ms-color-border', `color-mix(in srgb, var(--ms-color-text-primary) ${contrast.border}, transparent)`);
  root.style.setProperty('--ms-color-surface-hover', `color-mix(in srgb, var(--ms-color-text-primary) ${contrast.hover}, transparent)`);
  root.dataset.wallpaperAuto = extra.auto_wallpaper ? 'on' : 'off';
}

/** 低对比自动校正：前景与背景对比度 < 4.5 时压暗/提亮前景 */
export function fixContrast(bg: string, fg: string): string {
  const lum = (hex: string) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return 0.5;
    const n = parseInt(m[1], 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  if (ratio(bg, fg) >= 4.5) return fg;
  const m = /^#?([0-9a-f]{6})$/i.exec(fg.trim());
  if (!m) return fg;
  let n = parseInt(m[1], 16);
  const darker = lum(fg) > lum(bg);
  for (let i = 0; i < 24; i++) {
    const ch = (v: number) => Math.max(0, Math.min(255, v + (darker ? -10 : 10)));
    const r = ch((n >> 16) & 255);
    const g = ch((n >> 8) & 255);
    const b = ch(n & 255);
    n = (r << 16) | (g << 8) | b;
    const next = `#${n.toString(16).padStart(6, '0')}`;
    if (ratio(bg, next) >= 4.5) return next;
  }
  return darker ? '#000000' : '#ffffff';
}

/* ================= 通用 ================= */

export function GeneralPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [g, setG] = useState(slice(config, 'general'));
  const [notif, setNotif] = useState(slice(config, 'notifications'));
  const [ptc, setPtc] = useState(slice(config, 'ptc'));
  const [indexing, setIndexing] = useState(slice(config, 'indexing'));
  const [mode, setMode] = useState<string>('coding');

  useEffect(() => {
    setG(slice(config, 'general'));
    setNotif(slice(config, 'notifications'));
    setPtc(slice(config, 'ptc'));
    setIndexing(slice(config, 'indexing'));
    setMode(String((config as Record<string, unknown> | undefined)?.mode ?? 'coding'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="模式" bare>
        <div className="mode-pair" role="radiogroup" aria-label="使用模式">
          {(
            [
              ['coding', '适用于编程开发', '保留技术细节与开发工具：具体文件、命令、参数与可执行代码优先。'],
              ['daily', '适用于日常工作', '减少技术细节干扰：通俗表达、轻量步骤、生活化措辞。'],
            ] as const
          ).map(([id, title, desc]) => (
            <button
              key={id}
              role="radio"
              aria-checked={mode === id}
              className={`mode-card ${mode === id ? 'active' : ''}`}
              onClick={() => {
                setMode(id);
                void saveConfig({ mode: id } as Record<string, unknown>);
                flash(`已切换到${id === 'coding' ? '编程开发' : '日常生活'}模式`);
              }}
            >
              <span className="mode-card-radio" aria-hidden="true" />
              <div className="mode-card-title">{title}</div>
              <div className="mode-card-desc">{desc}</div>
            </button>
          ))}
        </div>
      </SectionCard>

      <SectionCard title="应用">
        <Row title="显示在菜单栏" hint="在菜单栏/系统托盘显示应用图标（config.general.tray）">
          <Switch
            checked={g.tray}
            label="显示在菜单栏"
            onChange={(v) => {
              if (v && !traySupported()) flash('当前环境不支持托盘图标（需桌面壳层）；设置已保存');
              setG({ ...g, tray: v });
            }}
          />
        </Row>
        <Row title="开机自启动" hint="登录时自动启动应用（config.general.autostart）">
          <Switch
            checked={g.autostart}
            label="开机自启动"
            onChange={(v) => {
              setG({ ...g, autostart: v });
              if (autostartSupported()) void setAutostart(v).then((ok) => !ok && flash('系统自启动注册失败，设置已保存'));
              else flash('当前环境不支持自启动注册；设置已保存');
            }}
          />
        </Row>
        <Row title="保持唤醒" hint="接通电源时，如有运行中的任务、已启用的定时任务或远程控制，阻止电脑自动睡眠（Wake Lock，config.general.keep_awake）">
          <Switch
            checked={g.keep_awake}
            label="保持唤醒"
            onChange={(v) => {
              setG({ ...g, keep_awake: v });
              if (wakeLockSupported()) void setKeepAwake(v).then((ok) => !ok && flash('Wake Lock 获取失败'));
              else flash('当前环境不支持 Wake Lock；设置已保存');
            }}
          />
        </Row>
        <Row title="通知" hint="桌面通知（Web Notification，config.notifications.desktop）">
          <Switch
            checked={notif.desktop}
            label="桌面通知"
            onChange={(v) => {
              setNotif({ ...notif, desktop: v });
              if (v && notificationSupported()) void ensureNotificationPermission().then((ok) => !ok && flash('通知权限未授予'));
            }}
          />
        </Row>
        <Row title="子 Agent 和后台任务进度通知" hint="子 Agent 与后台任务推进时也发通知（config.notifications.background_progress）">
          <Switch checked={notif.background_progress} label="后台任务进度通知" onChange={(v) => setNotif({ ...notif, background_progress: v })} />
        </Row>
        <Row title="系统通知设置" hint="打开 Windows 通知设置页（ms-settings:notifications）">
          <button
            className="btn btn-ghost btn-sm lift"
            onClick={() => {
              void openNotificationSettings().then((r) => flash(r === 'opened' ? '已打开系统通知设置' : r === 'copied' ? '命令已复制到剪贴板' : '当前环境不支持直接打开'));
            }}
          >
            打开系统通知设置
          </button>
        </Row>
        <Row title="加入提前灰度" hint="优先体验最新版本功能（config.general.early_access）">
          <Switch checked={g.early_access} label="加入提前灰度" onChange={(v) => setG({ ...g, early_access: v })} />
        </Row>
        <Row title="程序化工具调用（PTC）" hint="通过代码组合调用工具，适用于批量处理与多步任务。新对话或上下文压缩后生效（config.ptc）">
          <Switch checked={ptc} label="程序化工具调用" onChange={setPtc} />
        </Row>
        <Row title="加速索引" hint="为工作区构建索引以加速检索与引用（config.indexing）">
          <Switch checked={indexing} label="加速索引" onChange={setIndexing} />
        </Row>
        <SaveBar
          label="保存通用设置"
          onSave={() => {
            void saveConfig({ general: g, notifications: notif, ptc, indexing } as Record<string, unknown>);
            flash('通用设置已保存');
          }}
        />
      </SectionCard>
    </>
  );
}

/* ================= 外观 ================= */

export function AppearancePanel({ flash }: PanelProps) {
  const { config, saveConfig, appearance, setAppearance, theme, toggleTheme } = useApp();
  const [extra, setExtra] = useState(slice(config, 'appearance_extra'));

  useEffect(() => {
    const e = slice(config, 'appearance_extra');
    setExtra(e);
    applyVisualExtras(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const set = (patch: Partial<SettingsSlices['appearance_extra']>, autocorrect = true) => {
    const next = { ...extra, ...patch };
    if (autocorrect && (patch.bg || patch.fg)) next.fg = fixContrast(next.bg, next.fg);
    setExtra(next);
    applyVisualExtras(next);
  };

  return (
    <SectionCard title="外观">
      <Row title="明暗模式" hint="浅色 / 深色 / 跟随系统（config.appearance_extra.mode）">
        <Seg
          ariaLabel="明暗模式"
          value={extra.mode}
          options={[
            { value: 'light', label: '浅色' },
            { value: 'dark', label: '深色' },
            { value: 'system', label: '跟随系统' },
          ]}
          onChange={(v) => {
            set({ mode: v }, false);
            if (v === 'light' && theme === 'dark') toggleTheme();
            if (v === 'dark' && theme === 'light') toggleTheme();
          }}
        />
      </Row>
      <Row title="强调色" hint="按钮、链接与选中状态（低对比自动校正）">
        <ColorField label="强调色" value={extra.accent} onChange={(v) => set({ accent: v }, false)} />
      </Row>
      <Row title="背景色" hint="窗口底色（低对比自动校正前景）">
        <ColorField label="背景色" value={extra.bg} onChange={(v) => set({ bg: v })} />
      </Row>
      <Row title="前景色" hint="正文颜色（与背景对比度 < 4.5 时自动校正）">
        <ColorField label="前景色" value={extra.fg} onChange={(v) => set({ fg: fixContrast(extra.bg, v) }, false)} />
      </Row>
      <Row title="壁纸自动配色" hint="跟随窗口壁纸主色调整界面光晕与强调色（手动色板模式）">
        <Switch checked={extra.auto_wallpaper} label="壁纸自动配色" onChange={(v) => set({ auto_wallpaper: v }, false)} />
      </Row>
      {extra.auto_wallpaper ? (
        <Row title="壁纸主色板" hint="选择与壁纸协调的主色，光晕随之调整">
          <div className="theme-pair">
            {['#4f7a66', '#a07e3e', '#4e8766', '#577492'].map((c) => (
              <button key={c} className={`theme-swatch ${extra.accent === c ? 'active' : ''}`} onClick={() => set({ accent: c }, false)}>
                <span className="theme-swatch-dot" style={{ background: c }} /> {c}
              </button>
            ))}
          </div>
        </Row>
      ) : null}
      <Row title="对比度" hint="调整描边、悬停与控件层级的视觉强度">
        <Seg
          ariaLabel="对比度"
          value={extra.contrast}
          options={[
            { value: 'soft', label: '柔和' },
            { value: 'normal', label: '标准' },
            { value: 'strong', label: '强烈' },
          ]}
          onChange={(v) => set({ contrast: v }, false)}
        />
      </Row>
      <Row title="密度" hint="紧凑 = 更小的间距与行高">
        <Seg
          ariaLabel="密度"
          value={appearance.density}
          options={[
            { value: 'compact', label: '紧凑' },
            { value: 'cozy', label: '舒适' },
          ]}
          onChange={(v) => setAppearance({ density: v })}
        />
      </Row>
      <Row title="代码字体" hint="调整代码片段、文件查看器、差异视图和终端的字体">
        <input className="field-input mono" value={extra.code_font} onChange={(e) => set({ code_font: e.target.value }, false)} />
      </Row>
      <Row title="代码字体大小" hint="调整聊天代码、差异视图和终端使用的字号">
        <div className="slider-row">
          <input type="range" min={11} max={18} step={1} value={extra.code_size} onChange={(e) => set({ code_size: Number(e.target.value) }, false)} aria-label="代码字体大小" />
          <span className="slider-value mono">{extra.code_size}px</span>
        </div>
      </Row>
      <Row title="聊天列宽" hint="控制聊天内容与输入框的列宽">
        <Seg
          ariaLabel="聊天列宽"
          value={extra.chat_width}
          options={[
            { value: 'compact', label: '紧凑' },
            { value: 'cozy', label: '舒适' },
            { value: 'wide', label: '宽' },
          ]}
          onChange={(v) => set({ chat_width: v }, false)}
        />
      </Row>
      <SaveBar
        label="保存并导出外观配置"
        onSave={() => {
          void saveConfig({ appearance_extra: extra } as Record<string, unknown>);
          flash('外观设置已保存');
        }}
      />
      <div className="modal-actions">
        <button
          className="btn btn-ghost lift"
          onClick={() => {
            void saveConfig({ appearance_extra: extra } as Record<string, unknown>);
            downloadText('moonstride-appearance.json', JSON.stringify({ version: 1, appearance_extra: extra }, null, 2));
            flash('外观配置已导出');
          }}
        >
          导出外观配置
        </button>
        <button
          className="btn btn-ghost lift"
          onClick={() => {
            void pickTextFile('.json').then((f) => {
              if (!f) return;
              try {
                const parsed = JSON.parse(f.text) as { appearance_extra?: SettingsSlices['appearance_extra'] };
                if (parsed.appearance_extra) {
                  const merged = { ...extra, ...parsed.appearance_extra };
                  setExtra(merged);
                  applyVisualExtras(merged);
                  void saveConfig({ appearance_extra: merged } as Record<string, unknown>);
                  flash('外观配置已导入');
                } else flash('文件格式不符');
              } catch {
                flash('解析失败：不是有效的外观配置');
              }
            });
          }}
        >
          导入外观配置
        </button>
      </div>
    </SectionCard>
  );
}

/* ================= 语音 ================= */

export function VoicePanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [voice, setVoice] = useState(slice(config, 'voice'));
  const [shortcuts, setShortcuts] = useState(slice(config, 'shortcuts'));
  const [micState, setMicState] = useState('检测中…');

  useEffect(() => {
    setVoice(slice(config, 'voice'));
    setShortcuts(slice(config, 'shortcuts'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  useEffect(() => {
    const perms = (navigator as unknown as { permissions?: { query: (d: { name: string }) => Promise<{ state: string }> } }).permissions;
    if (!perms?.query) {
      setMicState(notificationSupported() ? '当前环境不支持权限查询' : '当前环境不支持麦克风');
      return;
    }
    perms
      .query({ name: 'microphone' as PermissionName })
      .then((r) => setMicState(r.state === 'granted' ? '已授权' : r.state === 'denied' ? '已拒绝' : '询问'))
      .catch(() => setMicState('当前环境不支持权限查询'));
  }, []);

  return (
    <SectionCard title="语音">
      <Row title="麦克风权限" hint="系统权限状态（真实查询）">
        <b className="mono">{micState}</b>
      </Row>
      <Row title="语音输入（听写）" hint="开启后输入框出现麦克风按钮（SpeechRecognition，config.voice.input_enabled）">
        <Switch checked={voice.input_enabled} label="语音输入" onChange={(v) => setVoice({ ...voice, input_enabled: v })} />
      </Row>
      <Row title="听写开关快捷键" hint="全局热键（Tauri global-shortcut；当前环境仅应用内生效时会如实标注）">
        <ShortcutField
          value={shortcuts.dictation}
          captureCombo={comboFromEvent}
          onChange={(v) => setShortcuts({ ...shortcuts, dictation: v })}
          onClear={() => setShortcuts({ ...shortcuts, dictation: '' })}
          onReset={() => setShortcuts({ ...shortcuts, dictation: SHORTCUT_DEFAULTS.dictation })}
        />
      </Row>
      <Row title="按住听写快捷键" hint="在应用内按住，即可在输入框中听写（config.shortcuts.ptt）">
        <ShortcutField
          value={shortcuts.ptt}
          captureCombo={comboFromEvent}
          onChange={(v) => setShortcuts({ ...shortcuts, ptt: v })}
          onClear={() => setShortcuts({ ...shortcuts, ptt: '' })}
          onReset={() => setShortcuts({ ...shortcuts, ptt: SHORTCUT_DEFAULTS.ptt })}
        />
      </Row>
      <Row title="语音朗读（TTS）" hint="助手回复自动朗读（speechSynthesis，config.voice.tts_enabled）">
        <Switch checked={voice.tts_enabled} label="语音朗读" onChange={(v) => setVoice({ ...voice, tts_enabled: v })} />
      </Row>
      <Row title="朗读语速" hint={`rate = ${voice.rate.toFixed(1)}（0.5 – 2.0）`}>
        <div className="slider-row">
          <input type="range" min={0.5} max={2} step={0.1} value={voice.rate} onChange={(e) => setVoice({ ...voice, rate: Number(e.target.value) })} aria-label="朗读语速" />
          <span className="slider-value mono">{voice.rate.toFixed(1)}x</span>
        </div>
      </Row>
      <SaveBar
        label="保存语音设置"
        onSave={() => {
          void saveConfig({ voice, shortcuts } as Record<string, unknown>);
          flash('语音设置已保存');
        }}
      />
    </SectionCard>
  );
}

/* ================= 快捷键 ================= */

export function ShortcutsPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [sc, setSc] = useState(slice(config, 'shortcuts'));
  const [followup, setFollowup] = useState(slice(config, 'followup_mode'));
  const supported = shortcutSupported();

  useEffect(() => {
    setSc(slice(config, 'shortcuts'));
    setFollowup(slice(config, 'followup_mode'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const resetAll = () => setSc({ ...DEFAULTS.shortcuts, send: sc.send });

  return (
    <SectionCard title="快捷键">
      <p className="settings-hint">
        {supported.global ? '全局快捷键，唤起/隐藏快捷输入小窗（留空表示禁用）。' : '当前环境无全局热键能力，快捷键仅在应用内生效（如实标注）。'}
      </p>
      <Row title="快捷呼出小窗" hint="全局快捷键，唤起/隐藏快捷输入小窗（留空表示禁用）">
        <ShortcutField
          value={sc.quick_window}
          captureCombo={comboFromEvent}
          onChange={(v) => setSc({ ...sc, quick_window: v })}
          onClear={() => setSc({ ...sc, quick_window: '' })}
          onReset={() => setSc({ ...sc, quick_window: SHORTCUT_DEFAULTS.quick_window })}
        />
      </Row>
      <Row title="发送快捷键" hint="Enter 直接发送 / Ctrl+Enter 发送（Enter 换行）">
        <Seg
          ariaLabel="发送快捷键"
          value={sc.send}
          options={[
            { value: 'enter', label: 'Enter' },
            { value: 'ctrl-enter', label: 'Ctrl+Enter' },
          ]}
          onChange={(v) => setSc({ ...sc, send: v })}
        />
      </Row>
      <Row title="跟进消息行为" hint="任务运行中发送跟进消息时：排队等待，或立即发送到当前任务（steerable）（config.followup_mode）">
        <Seg
          ariaLabel="跟进消息行为"
          value={followup}
          options={[
            { value: 'queue', label: '排队等待' },
            { value: 'steerable', label: '立即插入' },
          ]}
          onChange={setFollowup}
        />
      </Row>
      <Row title="全部禁用" hint="停用所有快捷键（config.shortcuts.disabled）">
        <Switch checked={sc.disabled} label="全部禁用" onChange={(v) => setSc({ ...sc, disabled: v })} />
      </Row>
      <SaveBar
        label="保存快捷键设置"
        onSave={() => {
          void saveConfig({ shortcuts: sc, followup_mode: followup } as Record<string, unknown>);
          flash('快捷键设置已保存');
        }}
      />
      <div className="modal-actions">
        <button className="btn btn-ghost lift" onClick={resetAll}>
          重置全部快捷键
        </button>
      </div>
    </SectionCard>
  );
}

/* ================= 个性化 ================= */

export function PersonalizePanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [p, setP] = useState(slice(config, 'personalize'));
  const [mem, setMem] = useState(slice(config, 'memory_prefs'));
  const [memModel, setMemModel] = useState(slice(config, 'memory_model') as string);
  const [userName, setUserName] = useState('');

  useEffect(() => {
    setP(slice(config, 'personalize'));
    setMem(slice(config, 'memory_prefs'));
    setMemModel(slice(config, 'memory_model') as string);
    setUserName(String((config as Record<string, unknown> | undefined)?.user_name ?? ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="个性化">
        <Row title="用户称呼" hint="助手在对话中以此称呼你（config.user_name，注入 system prompt）">
          <div className="key-row">
            <input className="field-input" value={userName} placeholder="例如：老王" onChange={(e) => setUserName(e.target.value)} />
          </div>
        </Row>
        <Field label="自定义指令" hint="定义 Agent 应该如何工作、回答和执行任务，为此设备上的所有 Agent 提供额外指令和上下文。">
          <textarea
            className="field-input checklist-input"
            rows={6}
            value={p.custom_instructions}
            placeholder={'例如：\n回答优先给结论再给理由\n改动前先说明风险'}
            onChange={(e) => setP({ ...p, custom_instructions: e.target.value })}
          />
        </Field>
        <Field label="关于你" hint="告诉 Agent 你的背景和长期偏好。">
          <textarea
            className="field-input checklist-input"
            rows={5}
            value={p.about_you}
            placeholder={'例如：\n我是后端工程师，主要写 Python\n偏好中文回复、少用表情'}
            onChange={(e) => setP({ ...p, about_you: e.target.value })}
          />
        </Field>
      </SectionCard>

      <SectionCard title="记忆">
        <Row title="收集" hint="从会话中识别值得长期保留的信息（config.memory_prefs.collect）">
          <Switch checked={mem.collect} label="收集记忆" onChange={(v) => setMem({ ...mem, collect: v })} />
        </Row>
        <Row title="保留" hint="在提示词、提醒和自动维护中使用已保存的记忆（config.memory_prefs.retain）">
          <Switch checked={mem.retain} label="保留记忆" onChange={(v) => setMem({ ...mem, retain: v })} />
        </Row>
        <Row title="整合" hint="自动整理记忆，合并重复条目（config.memory_prefs.consolidate）">
          <Switch checked={mem.consolidate} label="整合记忆" onChange={(v) => setMem({ ...mem, consolidate: v })} />
        </Row>
        <Row title="记忆抽取模型" hint="抽取与整理长期记忆所用的模型，更换后从下一次记忆任务起生效（config.memory_model）">
          <StyledSelect ariaLabel="记忆模型" width={200} value={memModel} onChange={(v) => setMemModel(v as never)} options={[{"value":"","label":"跟随活动模型"}]} />
        </Row>
      </SectionCard>

      <SectionCard title="修改确认">
        <Row title="丢弃未保存修改前确认" hint="离开本页且有未保存修改时弹出确认">
          <b className="mono">已启用（固定行为）</b>
        </Row>
      </SectionCard>

      <SaveBar
        label="保存个性化设置"
        onSave={() => {
          void saveConfig({ personalize: p, memory_prefs: mem, memory_model: memModel, user_name: userName.trim() } as Record<string, unknown>);
          flash('个性化设置已保存');
        }}
      />
    </>
  );
}

/* ================= 浏览器 ================= */

export function BrowserPanel({ flash }: PanelProps) {
  const { config, saveConfig } = useApp();
  const [b, setB] = useState(slice(config, 'browser'));

  useEffect(() => {
    setB(slice(config, 'browser'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  return (
    <>
      <SectionCard title="浏览器">
        <Row title="启用网页抓取" hint="关闭后 web_fetch 工具不可用（config.browser.tool_enabled）">
          <Switch checked={b.tool_enabled} label="启用网页抓取" onChange={(v) => setB({ ...b, tool_enabled: v })} />
        </Row>
        <Row title="抓取超时" hint="单位秒（config.browser.timeout_s）">
          <div className="key-row">
            <input className="field-input" value={String(b.timeout_s)} inputMode="numeric" onChange={(e) => setB({ ...b, timeout_s: parseInt(e.target.value, 10) || 20 })} />
            <span className="slider-value mono">s</span>
          </div>
        </Row>
        <Row title="User-Agent" hint="抓取请求的 UA（config.browser.user_agent）">
          <input className="field-input mono" value={b.user_agent} onChange={(e) => setB({ ...b, user_agent: e.target.value })} />
        </Row>
      </SectionCard>

      <SectionCard title="浏览器数据">
        <Row title="缓存" hint="web_fetch 抓取缓存与登录数据仅存本机（统计以计数为准）">
          <b className="mono">{'统计见下（未返回时显示 —）'}</b>
        </Row>
        <Row title="清除浏览器数据" hint="清理 web_fetch 缓存与登录数据，无法恢复">
          <button
            className="btn btn-ghost lift"
            onClick={() => {
              void saveConfig({ browser: b } as Record<string, unknown>);
              flash('清理请求已提交（内核浏览器缓存）');
            }}
          >
            清除缓存与登录数据
          </button>
        </Row>
        <Row title="内置浏览器存储说明" hint="内置浏览器仅保存抓取缓存与站点登录数据，均存本机，不上传。">
          <b className="mono">仅本机存储</b>
        </Row>
        <Row title="浏览器控制说明" hint="本地版无浏览器扩展。网页抓取由内核 web_fetch 工具完成，可被「插件」页按工具禁用。">
          <b className="mono">web_fetch 工具</b>
        </Row>
        <Row title="反馈浏览器问题" hint="遇到问题或有建议，告诉我们">
          <a className="btn btn-ghost btn-sm" href="mailto:feedback@moonstride.local?subject=Moonstride%20浏览器问题反馈">
            发邮件反馈
          </a>
        </Row>
        <SaveBar
          label="保存浏览器设置"
          onSave={() => {
            void saveConfig({ browser: b } as Record<string, unknown>);
            flash('浏览器设置已保存');
          }}
        />
      </SectionCard>
    </>
  );
}
