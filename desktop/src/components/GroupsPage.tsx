/**
 * 圆桌小组（IA-D）：
 * - 小组列表（名称、成员会话、创建时间）
 * - 创建小组（选 2-6 个会话、命名、成员顺序 = 发言顺序，可拖动 / 上下移）
 * - 小组详情：共享讨论记录时间线（按成员分段展示各自发言，真实会话转录）
 * - 对小组发任务（groups/roundtable，圆桌执行按序跑）
 * RPC 契约签名定死（docs/rpc-protocol.md v0.3）；mock/旧内核返回 -32601 时
 * 优雅降级：空态 + 安静提示，不伪造数据。
 */
import { useEffect, useMemo, useState } from 'react';
import { useApp, type GroupInfo } from '../state/store';
import { fmtTimeOfDay, sessionLabel } from '../lib/cockpit';

function fmtCreated(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${fmtTimeOfDay(t)}`;
}

/* ---------------- 创建小组 ---------------- */

function CreateGroup({ onDone }: { onDone: (g: GroupInfo | null) => void }) {
  const { sessions, createGroup, groupsError } = useApp();
  const [name, setName] = useState('');
  /** 成员顺序 = 发言顺序 */
  const [picked, setPicked] = useState<string[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [notice, setNotice] = useState('');

  const toggle = (sid: string) => {
    setPicked((prev) => {
      if (prev.includes(sid)) return prev.filter((x) => x !== sid);
      if (prev.length >= 6) return prev;
      return [...prev, sid];
    });
  };

  const move = (i: number, dir: -1 | 1) => {
    setPicked((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  const submit = async () => {
    if (!name.trim()) {
      setNotice('给小组起个名字');
      return;
    }
    if (picked.length < 2) {
      setNotice('至少选择 2 个会话作为成员');
      return;
    }
    setNotice('');
    const g = await createGroup(name.trim(), picked);
    if (g) onDone(g);
    else setNotice(groupsError || '内核未启用圆桌小组（groups/* 契约开发中）');
  };

  return (
    <div className="group-create">
      <div className="group-create-head">
        <h2 className="group-create-title">创建小组</h2>
        <button className="btn btn-ghost btn-sm lift" onClick={() => onDone(null)}>
          取消
        </button>
      </div>
      <label className="field">
        <span className="field-label">小组名称</span>
        <input
          className="field-input"
          value={name}
          placeholder="例如：文档攻坚组"
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>

      <div className="field-label group-pick-label">选择成员（2-6 个会话，顺序 = 发言顺序）</div>
      <div className="group-pick">
        {sessions.length === 0 ? (
          <div className="page-empty">还没有会话——先在首页发起任务。</div>
        ) : (
          sessions.map((s) => {
            const idx = picked.indexOf(s.session_id);
            return (
              <button
                key={s.session_id}
                className={`group-pick-row lift ${idx >= 0 ? 'picked' : ''}`}
                onClick={() => toggle(s.session_id)}
              >
                <span className="group-pick-check" aria-hidden="true">
                  {idx >= 0 ? '✓' : ''}
                </span>
                <span className="group-pick-title">{s.title || '未命名会话'}</span>
                <span className="group-pick-id mono">{sessionLabel(s.session_id)}</span>
              </button>
            );
          })
        )}
      </div>

      {picked.length > 0 ? (
        <div className="field-label group-order-label">发言顺序（拖动或 ↑↓ 调整）</div>
      ) : null}
      <ul className="group-order">
        {picked.map((sid, i) => {
          const s = sessions.find((x) => x.session_id === sid);
          return (
            <li
              key={sid}
              className={`group-order-item ${dragIdx === i ? 'dragging' : ''}`}
              draggable
              onDragStart={() => setDragIdx(i)}
              onDragEnd={() => setDragIdx(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null && dragIdx !== i) {
                  setPicked((prev) => {
                    const next = [...prev];
                    const [m] = next.splice(dragIdx, 1);
                    next.splice(i, 0, m);
                    return next;
                  });
                }
                setDragIdx(null);
              }}
            >
              <span className="group-order-num mono num">{i + 1}</span>
              <span className="group-order-title">{s?.title || '未命名会话'}</span>
              <span className="group-order-acts">
                <button className="con-act lift" onClick={() => move(i, -1)} title="上移">
                  ↑
                </button>
                <button className="con-act lift" onClick={() => move(i, 1)} title="下移">
                  ↓
                </button>
              </span>
            </li>
          );
        })}
      </ul>

      {notice ? <div className="group-notice">{notice}</div> : null}
      <div className="modal-actions">
        <button className="btn btn-primary lift" onClick={() => void submit()}>
          创建小组
        </button>
      </div>
    </div>
  );
}

/* ---------------- 小组详情 ---------------- */

function GroupDetail({ group, onBack }: { group: GroupInfo; onBack: () => void }) {
  const { sessions, itemsBySession, loadGroups, roundtable, groupsError, deleteGroup } = useApp();
  const [task, setTask] = useState('');
  const [notice, setNotice] = useState('');

  /** 共享讨论记录：按成员分段展示各自发言（真实会话转录） */
  const segments = useMemo(
    () =>
      group.session_ids.map((sid) => ({
        sid,
        title: sessions.find((s) => s.session_id === sid)?.title || '未命名会话',
        messages: (itemsBySession[sid] ?? []).filter((it) => it.kind === 'user' || it.kind === 'assistant'),
      })),
    [group, sessions, itemsBySession],
  );

  const sendTask = async () => {
    const t = task.trim();
    if (!t) return;
    const turnIds = await roundtable(group.id, t);
    if (turnIds) {
      setNotice(`圆桌执行已提交（${turnIds.length} 个 turn，按发言顺序跑）`);
      setTask('');
      void loadGroups();
    } else {
      setNotice(groupsError || '内核未启用 groups/roundtable（契约开发中）');
    }
  };

  return (
    <div className="group-detail">
      <div className="group-create-head">
        <button className="btn btn-ghost btn-sm lift" onClick={onBack}>
          ← 返回列表
        </button>
        <h2 className="group-create-title">{group.name}</h2>
        <span className="mono group-meta">
          {group.session_ids.length} 成员 <span className="home-status-sep">·</span> 创建于 {fmtCreated(group.created_at)}
        </span>
        <button
          className="con-act con-act-kill lift"
          title="解散小组"
          onClick={() => {
            void deleteGroup(group.id).then((ok) => {
              if (ok) onBack();
              else setNotice(groupsError || '删除失败');
            });
          }}
        >
          解散
        </button>
      </div>

      <div className="group-task-row">
        <span className="ctx-chevron">›</span>
        <input
          className="ctx-input"
          placeholder={`对「${group.name}」发任务，圆桌按序执行…`}
          value={task}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void sendTask();
            }
          }}
        />
        <button className="btn btn-primary btn-sm lift" onClick={() => void sendTask()}>
          圆桌执行
        </button>
      </div>
      {notice ? <div className="group-notice">{notice}</div> : null}

      <div className="group-timeline">
        {segments.map((seg) => (
          <div key={seg.sid} className="group-seg">
            <div className="group-seg-head">
              <span className="group-seg-name">{seg.title}</span>
              <span className="mono group-meta">{sessionLabel(seg.sid)}</span>
            </div>
            {seg.messages.length === 0 ? (
              <div className="group-seg-empty">该成员暂无发言记录。</div>
            ) : (
              seg.messages.slice(-8).map((m) => (
                <div key={m.id} className={`group-msg ${m.kind}`}>
                  <span className="group-msg-role mono">{m.kind === 'user' ? '指令' : '发言'}</span>
                  <span className="group-msg-text">
                    {m.kind === 'user' || m.kind === 'assistant' ? m.text.replace(/\s+/g, ' ').slice(0, 160) : ''}
                  </span>
                </div>
              ))
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 页面 ---------------- */

export function GroupsPage() {
  const { groups, groupsError, loadGroups, sessions } = useApp();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    void loadGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = groups.find((g) => g.id === openId) ?? null;

  return (
    <section className="page groups-page">
      <header className="page-head">
        <h1 className="page-title">圆桌小组</h1>
        <p className="page-sub">把 2-6 个会话组成小组，按发言顺序共享讨论、圆桌执行任务</p>
      </header>

      {open ? (
        <GroupDetail group={open} onBack={() => setOpenId(null)} />
      ) : creating ? (
        <CreateGroup
          onDone={(g) => {
            setCreating(false);
            if (g) setOpenId(g.id);
          }}
        />
      ) : (
        <>
          {groupsError ? <div className="group-notice group-notice-quiet">{groupsError}——圆桌小组空态，内核支持后自动出现。</div> : null}
          {groups.length === 0 ? (
            <div className="page-empty">
              还没有圆桌小组。创建一个：选 2-6 个会话、排好发言顺序，然后对小组发任务。
            </div>
          ) : (
            <div className="group-list">
              {groups.map((g) => (
                <button key={g.id} className="group-card lift" onClick={() => setOpenId(g.id)}>
                  <div className="group-card-name">{g.name}</div>
                  <div className="group-card-meta mono">
                    {g.session_ids.length} 成员
                    <span className="home-status-sep"> · </span>
                    {g.session_ids
                      .map((sid) => sessions.find((s) => s.session_id === sid)?.title || sessionLabel(sid))
                      .join(' / ')}
                  </div>
                  <div className="group-card-time mono num">{fmtCreated(g.created_at)}</div>
                </button>
              ))}
            </div>
          )}
          <div className="modal-actions">
            <button className="btn btn-primary lift" onClick={() => setCreating(true)}>
              创建小组
            </button>
          </div>
        </>
      )}
    </section>
  );
}
