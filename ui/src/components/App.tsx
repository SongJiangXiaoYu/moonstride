/**
 * App.tsx — 布局：头部（ASCII logo 'MOONSTRIDE' + 版本 + 当前模型）、
 * 可滚动 Transcript、StatusBar、输入行。
 *
 * 斜杠命令：/help /memory /skills /clear /model /exit
 * Esc = 中断（session/interrupt）；Tab = 展开/折叠最近工具卡。
 */
import {useCallback, useEffect, useRef, useState} from 'react';
import type {FC} from 'react';
import {Box, Text, useApp, useInput} from 'ink';
import type {RpcClient, RpcEvent} from '../rpc.js';
import {logoArt, PROTOCOL_VERSION, tone, VERSION} from '../theme.js';
import {Transcript, type Item, type ItemDraft} from './Transcript.js';
import {toggleCard} from './ToolCallCard.js';
import {StatusBar} from './StatusBar.js';
import {MemoryBadge, type BadgeData} from './MemoryBadge.js';
import {ApprovalPrompt, type ApprovalData} from './ApprovalPrompt.js';
import {InputLine} from './Input.js';

let itemSeq = 0;
function mkItem<T extends ItemDraft>(base: T): Item {
  return {...base, id: ++itemSeq, born: Date.now()} as Item;
}

export interface AppProps {
  rpc: RpcClient;
  /** --demo-once：自动发一条演示 prompt，turn_end 后自动退出 */
  demoOnce?: boolean;
  /** 退出时的清理（杀内核子进程等） */
  onExit: () => void;
}

export const App: FC<AppProps> = ({rpc, demoOnce = false, onExit}) => {
  const {exit} = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [statusText, setStatusText] = useState('');
  const [header, setHeader] = useState({version: VERSION, provider: '…', model: '…'});
  const [stats, setStats] = useState({inputTokens: 0, outputTokens: 0, costUsd: 0, memoryCount: 0});
  const [approval, setApproval] = useState<ApprovalData | null>(null);
  const [badge, setBadge] = useState<BadgeData | null>(null);
  const sessionIdRef = useRef('');
  const approvalRef = useRef<ApprovalData | null>(null);
  const demoOnceRef = useRef(demoOnce);
  const sentRef = useRef(false);

  useEffect(() => {
    approvalRef.current = approval;
  }, [approval]);

  const pushItem = useCallback((item: ItemDraft) => {
    setItems((prev) => [...prev, mkItem(item)]);
  }, []);

  const pushSystem = useCallback(
    (text: string, kind: 'info' | 'error' | 'success' = 'info') => {
      pushItem({kind: 'system', text, tone: kind});
    },
    [pushItem],
  );

  const clearBadge = useCallback(() => setBadge(null), []);

  // ---------- 事件流 ----------
  useEffect(() => {
    const handler = (ev: RpcEvent): void => {
      switch (ev.kind) {
        case 'status':
          setStatusText(String(ev.text ?? ''));
          break;
        case 'turn_start':
          pushItem({kind: 'turn', text: `turn ${String(ev.turn_id ?? '')}`});
          break;
        case 'assistant_delta': {
          const text = String(ev.text ?? '');
          setItems((prev) => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last && last.kind === 'assistant' && last.streaming) {
              next[next.length - 1] = {...last, text: last.text + text};
            } else {
              next.push(mkItem({kind: 'assistant', text, streaming: true}));
            }
            return next;
          });
          break;
        }
        case 'assistant_message': {
          const finalText = String(ev.text ?? '');
          setItems((prev) => {
            const next = [...prev];
            for (let i = next.length - 1; i >= 0; i--) {
              const it = next[i];
              if (it.kind === 'assistant' && it.streaming) {
                next[i] = {...it, text: finalText, streaming: false};
                break;
              }
              if (it.kind === 'assistant') break;
            }
            return next;
          });
          break;
        }
        case 'tool_call_start':
          pushItem({
            kind: 'tool',
            data: {
              callId: String(ev.call_id ?? ''),
              tool: String(ev.tool ?? 'tool'),
              argsPreview: String(ev.args_preview ?? ''),
              open: false,
            },
          });
          break;
        case 'tool_call_end': {
          const callId = String(ev.call_id ?? '');
          setItems((prev) =>
            prev.map((it) =>
              it.kind === 'tool' && it.data.callId === callId
                ? {
                    ...it,
                    data: {
                      ...it.data,
                      ok: Boolean(ev.ok),
                      resultPreview: String(ev.result_preview ?? ''),
                      durationMs: Number(ev.duration_ms ?? 0),
                    },
                  }
                : it,
            ),
          );
          break;
        }
        case 'approval_request':
          setApproval({
            callId: String(ev.call_id ?? ''),
            tool: String(ev.tool ?? ''),
            argsPreview: String(ev.args_preview ?? ''),
            reason: String(ev.reason ?? ''),
          });
          break;
        case 'memory_written':
          setBadge({
            id: Number(ev.id ?? 0),
            type: String(ev.type ?? ''),
            summary: String(ev.summary ?? ''),
          });
          setStats((s) => ({...s, memoryCount: s.memoryCount + 1}));
          break;
        case 'turn_end': {
          const usage = (ev.usage ?? {}) as {input_tokens?: number; output_tokens?: number};
          setStats((s) => ({
            ...s,
            inputTokens: s.inputTokens + Number(usage.input_tokens ?? 0),
            outputTokens: s.outputTokens + Number(usage.output_tokens ?? 0),
            costUsd: s.costUsd + Number(ev.cost_usd ?? 0),
          }));
          setStatusText('');
          if (demoOnceRef.current && !sentRef.current) {
            sentRef.current = true;
            setTimeout(() => {
              onExit();
              exit();
            }, 800);
          }
          break;
        }
        case 'error':
          pushSystem(`error: ${String(ev.message ?? '')}`, 'error');
          setStatusText('');
          break;
        default:
          // 未知 kind 与未知字段：忽略（协议前向兼容要求）
          break;
      }
    };
    rpc.onEvent(handler);
  }, [rpc, pushItem, pushSystem, onExit, exit]);

  // ---------- 启动初始化 ----------
  useEffect(() => {
    rpc
      .request('app/health')
      .then((res) => {
        const r = res as {
          kernel_version?: string;
          memory?: {count?: number};
          models?: Array<{provider?: string; id?: string}>;
        };
        setHeader((h) => ({
          version: String(r?.kernel_version ?? h.version),
          provider: String(r?.models?.[0]?.provider ?? h.provider),
          model: String(r?.models?.[0]?.id ?? h.model),
        }));
        if (typeof r?.memory?.count === 'number') {
          setStats((s) => ({...s, memoryCount: r.memory?.count ?? s.memoryCount}));
        }
      })
      .catch(() => undefined);
    rpc
      .request('config/get')
      .then((res) => {
        const r = res as {config?: {model?: {provider?: string; id?: string}}};
        const m = r?.config?.model;
        if (m?.id) {
          setHeader((h) => ({
            ...h,
            provider: String(m.provider ?? h.provider),
            model: String(m.id ?? h.model),
          }));
        }
      })
      .catch(() => undefined);
  }, [rpc]);

  // ---------- 发送 ----------
  const send = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      pushItem({kind: 'user', text: t});
      if (t.startsWith('/')) {
        void handleCommand(t);
        return;
      }
      const sid = sessionIdRef.current;
      if (!sid) {
        pushSystem('会话尚未就绪，请稍候', 'error');
        return;
      }
      setStatusText('思考中…');
      rpc
        .request('session/prompt', {session_id: sid, text: t})
        .then((res) => {
          const r = res as {status?: string};
          if (r?.status === 'interrupted') pushSystem('本轮已中断');
          if (r?.status === 'error') pushSystem('本轮执行出错', 'error');
        })
        .catch((err: unknown) => {
          pushSystem(`请求失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
        })
        .finally(() => setStatusText(''));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rpc, pushItem, pushSystem],
  );

  const handleCommand = useCallback(
    async (raw: string) => {
      const parts = raw.split(/\s+/);
      const cmd = parts[0];
      const arg = parts.slice(1).join(' ');
      switch (cmd) {
        case '/help':
          pushSystem(
            [
              '可用命令：',
              '  /help            显示本帮助',
              '  /memory          查看记忆库概览',
              '  /skills          列出技能',
              '  /clear           清空转录',
              '  /model [p/id]    查看/切换模型',
              '  /exit            退出',
              '快捷键：Enter 发送 · Tab 展开工具卡 · Esc 中断 · PageUp/PageDown 滚动 · ↑/↓ 历史输入',
            ].join('\n'),
          );
          break;
        case '/memory':
          try {
            const res = (await rpc.request('memory/list', {limit: 5})) as {
              items?: Array<{id?: number; type?: string; summary?: string; content?: string}>;
              total?: number;
            };
            const list = res?.items ?? [];
            const lines = list
              .slice(0, 3)
              .map((it) => `  #${String(it.id)} [${String(it.type)}] ${String(it.summary ?? it.content ?? '').slice(0, 60)}`);
            pushSystem(`记忆共 ${String(res?.total ?? list.length)} 条：\n${lines.join('\n')}`);
          } catch (err) {
            pushSystem(`memory/list 失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
          }
          break;
        case '/skills':
          try {
            const res = (await rpc.request('skills/list')) as {
              skills?: Array<{name?: string; description?: string; version?: string}>;
            };
            const list = res?.skills ?? [];
            pushSystem(
              `技能 ${list.length} 个：\n` +
                list.map((s) => `  ${String(s.name)} v${String(s.version)} — ${String(s.description)}`).join('\n'),
            );
          } catch (err) {
            pushSystem(`skills/list 失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
          }
          break;
        case '/clear':
          setItems([]);
          break;
        case '/model': {
          if (arg) {
            const [provider, id] = arg.split('/');
            if (!id) {
              pushSystem('用法：/model provider/id', 'error');
              break;
            }
            try {
              await rpc.request('config/set', {patch: {model: {provider, id}}});
              setHeader((h) => ({...h, provider, model: id}));
              pushSystem(`模型已切换为 ${provider}/${id}`, 'success');
            } catch (err) {
              pushSystem(`切换失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
            }
          } else {
            setHeader((h) => {
              pushSystem(`当前模型：${h.provider}/${h.model}（切换：/model provider/id）`);
              return h;
            });
          }
          break;
        }
        case '/exit':
          onExit();
          exit();
          break;
        default:
          pushSystem(`未知命令 ${String(cmd)}，输入 /help 查看可用命令`, 'error');
      }
    },
    [rpc, pushSystem, onExit, exit],
  );

  // ---------- 会话初始化 + demo 自动 prompt ----------
  useEffect(() => {
    rpc
      .request('session/new', {title: 'moonstride'})
      .then((res) => {
        const r = res as {session_id?: string};
        sessionIdRef.current = String(r?.session_id ?? '');
        if (demoOnceRef.current) {
          send('演示：介绍 Moonstride 的流式渲染与工具卡片');
        }
      })
      .catch((err: unknown) => {
        pushSystem(`session/new 失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- 全局按键：Tab 展开工具卡 / Esc 中断 / Ctrl+C 退出 ----------
  useInput((input, key) => {
    if (input === 'c' && key.ctrl) {
      onExit();
      exit();
      return;
    }
    if (approvalRef.current) return; // 审批弹窗接管按键
    if (key.tab) {
      setItems((prev) => {
        const next = [...prev];
        for (let i = next.length - 1; i >= 0; i--) {
          const it = next[i];
          if (it.kind === 'tool') {
            next[i] = {...it, data: toggleCard(it.data)};
            break;
          }
        }
        return next;
      });
      return;
    }
    if (key.escape) {
      const sid = sessionIdRef.current;
      if (sid) {
        rpc
          .request('session/interrupt', {session_id: sid})
          .then(() => pushSystem('已请求中断'))
          .catch(() => undefined);
      }
    }
  });

  const respondApproval = useCallback(
    (approved: boolean, note?: string) => {
      const req = approvalRef.current;
      if (!req) return;
      setApproval(null);
      pushSystem(
        `审批${approved ? '已批准' : '已拒绝'}：${req.tool}${note ? ` · 备注：${note}` : ''}`,
        approved ? 'success' : 'error',
      );
      rpc
        .request('approval/respond', {call_id: req.callId, approved, ...(note ? {note} : {})})
        .catch(() => undefined);
    },
    [rpc, pushSystem],
  );

  const toggleToolById = useCallback((id: number) => {
    setItems((prev) =>
      prev.map((it) => (it.kind === 'tool' && it.id === id ? {...it, data: toggleCard(it.data)} : it)),
    );
  }, []);

  // ---------- 布局 ----------
  const width = process.stdout.columns || 80;
  const termHeight = process.stdout.rows || 24;
  const headerRows = logoArt.length + 2;
  const chromeRows = headerRows + 1 + 1 + (approval ? 8 : 2);
  const transcriptHeight = Math.max(4, termHeight - chromeRows);

  return (
    <Box flexDirection="column" paddingX={1}>
      {/* 头部：ASCII logo + 版本 + 当前模型 */}
      <Box flexDirection="column">
        {logoArt.map((line, i) => (
          <Text key={i} color={tone.primary} bold>
            {line}
          </Text>
        ))}
        <Text>
          <Text color={tone.accent} bold>
            MOONSTRIDE
          </Text>
          <Text dimColor>
            {'  '}v{header.version} · {header.provider}/{header.model} · {PROTOCOL_VERSION} · moonstride-ui
          </Text>
        </Text>
      </Box>

      {/* 可滚动转录 */}
      <Transcript items={items} height={transcriptHeight} width={width} onToggleTool={toggleToolById} />

      {/* 记忆徽标弹出动画 */}
      {badge ? <MemoryBadge key={badge.id} badge={badge} width={width} onDone={clearBadge} /> : <Box />}

      {/* 状态栏 */}
      <StatusBar
        provider={header.provider}
        model={header.model}
        inputTokens={stats.inputTokens}
        outputTokens={stats.outputTokens}
        costUsd={stats.costUsd}
        memoryCount={stats.memoryCount}
        statusText={statusText}
        width={width}
      />

      {/* 审批弹窗 或 输入行 */}
      {approval ? (
        <ApprovalPrompt approval={approval} width={width} onRespond={respondApproval} />
      ) : (
        <>
          <InputLine onSubmit={send} width={width} />
          <Text dimColor>
            Enter 发送 · Tab 展开工具卡 · Esc 中断 · PageUp/PageDown 滚动 · /help 命令
          </Text>
        </>
      )}
    </Box>
  );
};
