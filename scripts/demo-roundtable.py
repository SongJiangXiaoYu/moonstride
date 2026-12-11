#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Moonstride 圆桌小组机制验证脚本（可独立运行）。

    python scripts/demo-roundtable.py

不联网、纯 stdlib，用临时配置目录与确定性脚本 Provider 验证「圆桌小组」
的真实互通机制，输出人类可读报告；全部通过退出码 0，否则 1。

验证项（对应 docs/self-evolution.md「圆桌互通」）：
  1  groups CRUD + RPC 契约字段 + groups.json 持久化
  2  圆桌 2 成员串行互通（后发言者 prompt 含前发言者输出）
  3  turn_start/turn_end 带 group_id、预公告 turn_ids 生效
  4  常规会话注入【圆桌小组·共享上下文】
  5  讨论记录敏感信息过滤
  6  边界：空组/单人组/超 6 人/未知 group_id(-32021)/未知 session_id
  7  groups/roundtable 异步 accepted + 后台串行完成
"""

from __future__ import annotations

import io
import re
import sys
import tempfile
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "kernel"))

from moonstride.config import Config  # noqa: E402
from moonstride.groups import GroupsStore  # noqa: E402
from moonstride.llm.base import AssistantTurn, Provider  # noqa: E402
from moonstride.rpc import Kernel, RpcError  # noqa: E402

GROUP_ITEM_KEYS = {"id", "name", "session_ids", "created_at"}

RESULTS = []


def check(name: str, fn) -> None:
    try:
        evidence = fn()
        RESULTS.append((name, True, evidence or ""))
    except AssertionError as exc:
        RESULTS.append((name, False, f"断言失败: {exc}"))
    except Exception:  # noqa: BLE001
        RESULTS.append((name, False, traceback.format_exc(limit=2).strip()))


class ScriptedProvider(Provider):
    id = "demo-scripted"

    def __init__(self, turns):
        self.turns = list(turns)
        self.seen = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="完毕。")
        return self.turns.pop(0)


class Demo:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="moonstride-roundtable-")
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "Project Moonstride notes: the launch date is June 1.", encoding="utf-8"
        )
        self.kernel = Kernel(self.config, stdout=io.StringIO())
        self.events = []
        self.kernel.send_event = lambda params: self.events.append(dict(params))

    def session(self, title="") -> str:
        return self.kernel.handle("session/new", {"title": title})["session_id"]

    def provider(self, turns) -> ScriptedProvider:
        p = ScriptedProvider(turns)
        self.kernel.loop_provider = p
        return p

    def close(self):
        self.kernel.memory.close()
        self.tmp.cleanup()


def main() -> int:
    demo = Demo()
    s1 = demo.session("成员一")
    s2 = demo.session("成员二")
    group = {"id": ""}

    # ---- 1. CRUD + 契约 + 持久化 --------------------------------------
    def check_crud():
        created = demo.kernel.handle(
            "groups/create", {"name": "圆桌组", "session_ids": [s1, s2]}
        )
        assert set(created.keys()) == {"group"}, "groups/create 返回字段不符"
        item = created["group"]
        assert set(item.keys()) == GROUP_ITEM_KEYS, f"group 字段不符: {item.keys()}"
        assert item["session_ids"] == [s1, s2], "成员顺序未保持"
        assert re.match(r"^grp-[0-9a-f]+$", item["id"]), item["id"]
        group["id"] = item["id"]
        listing = demo.kernel.handle("groups/list", {})
        assert set(listing.keys()) == {"groups"}
        assert set(listing["groups"][0].keys()) == GROUP_ITEM_KEYS
        updated = demo.kernel.handle(
            "groups/update", {"id": item["id"], "name": "圆桌组 v2"}
        )
        assert updated["group"]["name"] == "圆桌组 v2" and set(updated) == {"group"}
        path = demo.config.base_dir / "groups.json"
        assert path.exists(), "groups.json 未落盘"
        fresh = GroupsStore(path, demo.kernel.sessions)
        assert fresh.get(item["id"])["name"] == "圆桌组 v2"
        return f"group={item['id']} 成员顺序 {item['session_ids']}，groups.json 已持久化"

    # ---- 2. 圆桌串行互通 -----------------------------------------------
    def check_roundtable():
        p = demo.provider(
            [
                AssistantTurn(content="成员一的结论：先做数据清洗，再建特征表。"),
                AssistantTurn(content="成员二的结论：同意，并补回归测试。"),
            ]
        )
        turn_ids = demo.kernel.run_roundtable(group["id"], "讨论：数据管线怎么重构？")
        assert len(turn_ids) == 2 and re.match(r"^turn-[0-9a-f]+$", turn_ids[0])
        first = "\n".join(m.content for m in p.seen[0])
        second = "\n".join(m.content for m in p.seen[1])
        assert "【圆桌讨论记录】" in second, "成员二没有讨论记录块"
        assert "成员一的结论：先做数据清洗，再建特征表。" in second, "成员二未看到成员一发言"
        assert "成员二的结论" not in first, "发言顺序被打破（发言前泄露后续发言）"
        idx = second.index("【圆桌讨论记录】")
        return (
            f"成员二 prompt 片段: …{second[idx:idx + 70].replace(chr(10), ' ')}…；"
            f"发言顺序保持（成员一先、成员二后）"
        )

    # ---- 3. 事件带 group_id + 预公告 turn_ids --------------------------
    def check_events():
        p = demo.provider(
            [AssistantTurn(content="甲补充。"), AssistantTurn(content="乙补充。")]
        )
        expected = ["turn-bbbb00000001", "turn-bbbb00000002"]
        before = len(demo.events)
        done = demo.kernel.run_roundtable(
            group["id"], "讨论：再对齐一次", turn_ids=expected
        )
        turn_events = demo.events[before:]
        assert done == expected, f"预公告 turn_ids 未生效: {done}"
        starts = [e for e in turn_events if e["kind"] == "turn_start"]
        ends = [e for e in turn_events if e["kind"] == "turn_end"]
        assert len(starts) == 2 and len(ends) == 2, f"事件数不对: {len(starts)}/{len(ends)}"
        for e in starts + ends:
            assert e["group_id"] == group["id"], "turn_start/turn_end 缺少 group_id"
        assert [e["turn_id"] for e in starts] == expected
        plan = [e for e in turn_events if e["kind"] == "plan_update"]
        assert plan and "group_id" not in plan[0], "非 turn 事件不应被改动"
        return f"turn_start/turn_end 均带 group_id={group['id']}，预公告 turn_ids={expected}"

    # ---- 4. 常规会话共享上下文 ----------------------------------------
    def check_shared_context():
        s3 = demo.session("成员三")
        demo.kernel.handle(
            "groups/update", {"id": group["id"], "session_ids": [s1, s3]}
        )
        p = demo.provider(
            [
                AssistantTurn(content="成员一的补充：发布窗口定在周四。"),
                AssistantTurn(content="成员三收到。"),
            ]
        )
        demo.kernel.handle("session/prompt", {"session_id": s1, "text": "补充发布安排"})
        demo.kernel.handle("session/prompt", {"session_id": s3, "text": "帮我写周报"})
        system_prompt = p.seen[1][0].content
        assert "【圆桌小组·共享上下文】" in system_prompt, "普通 prompt 缺少共享上下文块"
        block = system_prompt.split("【圆桌小组·共享上下文】", 1)[1]
        assert "成员一的补充：发布窗口定在周四。" in block, "组员输出未互通"
        assert "成员三收到。" not in block, "共享块不应包含自己的输出"
        return "成员三的普通 prompt 含【圆桌小组·共享上下文】: 成员一的补充：发布窗口定在周四。"

    # ---- 5. 敏感信息过滤 ----------------------------------------------
    def check_secret_filter():
        demo.kernel.handle(
            "groups/update", {"id": group["id"], "session_ids": [s1, s2]}
        )
        secret = "".join(["password", ": ", "hunter2-secret"])
        p = demo.provider(
            [
                AssistantTurn(content="结论：\n" + secret + " 已泄露"),
                AssistantTurn(content="收到。"),
            ]
        )
        demo.kernel.run_roundtable(group["id"], "讨论：安全审查")
        second = "\n".join(m.content for m in p.seen[1])
        assert "hunter2-secret" not in second, "敏感信息进入了讨论记录注入"
        assert "[已过滤敏感内容]" in second
        return "讨论记录注入前逐行过滤，敏感行替换为 [已过滤敏感内容]"

    # ---- 6. 边界 -------------------------------------------------------
    def check_boundaries():
        def expect(code, fn, label):
            try:
                fn()
            except RpcError as exc:
                assert exc.code == code, f"{label}: 错误码 {exc.code} != {code}"
                return exc.message
            raise AssertionError(f"{label}: 未拒绝")

        m1 = expect(-32602, lambda: demo.kernel.handle("groups/create", {"name": "空组"}), "空组")
        expect(
            -32602,
            lambda: demo.kernel.handle("groups/create", {"name": "单人", "session_ids": [s1]}),
            "单人组",
        )
        many = [demo.session() for _ in range(7)]
        expect(
            -32602,
            lambda: demo.kernel.handle("groups/create", {"name": "超员", "session_ids": many}),
            "超 6 人",
        )
        expect(
            -32602,
            lambda: demo.kernel.handle(
                "groups/create", {"name": "幽灵", "session_ids": [s1, "s-ghost"]}
            ),
            "未知 session_id",
        )
        msg = expect(
            -32021,
            lambda: demo.kernel.handle(
                "groups/roundtable", {"group_id": "grp-nope", "task": "x"}
            ),
            "未知 group_id",
        )
        assert msg == "group not found", f"错误消息不符: {msg}"
        return f"空组/单人/超 6 人/未知 session 均 -32602；未知 group_id -32021 'group not found'（{m1}）"

    # ---- 7. 异步执行 ---------------------------------------------------
    def check_async():
        p = demo.provider(
            [AssistantTurn(content="甲发言。"), AssistantTurn(content="乙发言。")]
        )
        result = demo.kernel.handle(
            "groups/roundtable", {"group_id": group["id"], "task": "讨论：发布节奏"}
        )
        assert set(result.keys()) == {"accepted", "turn_ids"}, "groups/roundtable 返回字段不符"
        assert result["accepted"] is True and len(result["turn_ids"]) == 2
        thread = demo.kernel._roundtable_threads[-1]
        thread.join(timeout=30)
        assert not thread.is_alive(), "后台圆桌线程未完成"
        ends = [e for e in demo.events if e["kind"] == "turn_end"]
        got = {e["turn_id"] for e in ends if e.get("group_id") == group["id"]}
        assert got >= set(result["turn_ids"]), f"事件缺失: {got}"
        second = "\n".join(m.content for m in p.seen[1])
        assert "甲发言。" in second, "异步执行同样需要真实互通"
        return f"accepted=true, turn_ids={result['turn_ids']}；后台线程串行完成，事件齐全"

    check("1 圆桌小组：CRUD + 契约字段 + groups.json 持久化", check_crud)
    check("2 圆桌互通：成员串行发言，后发言者看到前发言者输出", check_roundtable)
    check("3 圆桌事件：turn_start/turn_end 带 group_id", check_events)
    check("4 常规互通：普通 prompt 注入【圆桌小组·共享上下文】", check_shared_context)
    check("5 安全：讨论记录注入前敏感信息过滤", check_secret_filter)
    check("6 边界：空组/单人/超 6/未知 group(-32021)/未知 session", check_boundaries)
    check("7 异步：groups/roundtable accepted + 后台串行完成", check_async)

    demo.close()

    width = 72
    print("=" * width)
    print(" Moonstride 圆桌小组机制验证报告")
    print("=" * width)
    passed = 0
    for i, (name, ok, evidence) in enumerate(RESULTS, 1):
        status = "PASS" if ok else "FAIL"
        passed += 1 if ok else 0
        dots = "." * max(2, width - len(name) - len(status) - 4)
        print(f"[{i:2d}] {name} {dots} {status}")
        if evidence:
            print(f"      证据: {evidence}")
    print("-" * width)
    print(f" 共 {len(RESULTS)} 项，通过 {passed} 项，失败 {len(RESULTS) - passed} 项。")
    print(" 机制说明见 docs/self-evolution.md「圆桌互通」；契约见 docs/rpc-protocol.md。")
    print("=" * width)
    return 0 if passed == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(main())
