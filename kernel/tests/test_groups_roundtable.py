"""圆桌小组 (roundtable groups) tests: cross-session collaboration.

Hard requirements covered:
  a) groups CRUD + per-field RPC contract verification
  b) 2-member roundtable runs serially — member 2's provider input contains
     member 1's output (real interop evidence)
  c) ordinary session/prompt of a group member injects the shared-context block
  d) boundaries: empty group / single member rejected (>=2), >6 rejected,
     unknown group_id -> -32021 'group not found', unknown session_id -> error
"""

import io
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.groups import (
    GroupValidationError,
    GroupsStore,
    RoundtableRunner,
    format_roundtable_block,
    format_shared_block,
)
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider
from moonstride.rpc import Kernel, RpcError

GROUP_ITEM_KEYS = {"id", "name", "session_ids", "created_at"}


class RecordingProvider(Provider):
    id = "recording"

    def __init__(self, turns):
        self.turns = list(turns)
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="（脚本已耗尽）")
        return self.turns.pop(0)


class GroupsTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "Project Moonstride notes: the launch date is June 1.", encoding="utf-8"
        )
        self.kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(self.kernel.memory.close)
        self.events: list[dict] = []
        self.kernel.send_event = lambda params: self.events.append(dict(params))

    def new_session(self, title: str = "") -> str:
        return self.kernel.handle("session/new", {"title": title})["session_id"]

    def set_provider(self, turns) -> RecordingProvider:
        provider = RecordingProvider(turns)
        self.kernel.loop_provider = provider
        return provider


# ----------------------------------------------------------------------
class TestGroupsCrudContract(GroupsTestBase):
    def test_groups_crud_and_contract_fields(self):
        s1, s2 = self.new_session("甲"), self.new_session("乙")

        created = self.kernel.handle(
            "groups/create", {"name": "圆桌组", "session_ids": [s1, s2]}
        )
        self.assertEqual(set(created.keys()), {"group"})
        group = created["group"]
        self.assertEqual(set(group.keys()), GROUP_ITEM_KEYS)
        self.assertEqual(group["name"], "圆桌组")
        self.assertEqual(group["session_ids"], [s1, s2])  # 顺序即发言顺序
        self.assertTrue(re.match(r"^grp-[0-9a-f]+$", group["id"]))
        self.assertTrue(group["created_at"])

        listing = self.kernel.handle("groups/list", {})
        self.assertEqual(set(listing.keys()), {"groups"})
        self.assertEqual(len(listing["groups"]), 1)
        self.assertEqual(set(listing["groups"][0].keys()), GROUP_ITEM_KEYS)
        self.assertEqual(listing["groups"][0], group)

        updated = self.kernel.handle(
            "groups/update", {"id": group["id"], "name": "圆桌组 v2"}
        )
        self.assertEqual(set(updated.keys()), {"group"})
        self.assertEqual(updated["group"]["name"], "圆桌组 v2")
        self.assertEqual(updated["group"]["session_ids"], [s1, s2])

        s3 = self.new_session("丙")
        reordered = self.kernel.handle(
            "groups/update", {"id": group["id"], "session_ids": [s2, s3]}
        )
        self.assertEqual(reordered["group"]["session_ids"], [s2, s3])

        deleted = self.kernel.handle("groups/delete", {"id": group["id"]})
        self.assertEqual(deleted, {"ok": True})
        self.assertEqual(self.kernel.handle("groups/list", {}), {"groups": []})

    def test_groups_persisted_to_groups_json(self):
        s1, s2 = self.new_session(), self.new_session()
        group = self.kernel.handle(
            "groups/create", {"name": "持久组", "session_ids": [s1, s2]}
        )["group"]
        path = self.config.base_dir / "groups.json"
        self.assertTrue(path.exists())
        # a fresh store over the same file sees the group
        fresh = GroupsStore(path, self.kernel.sessions)
        self.assertEqual(fresh.get(group["id"]), group)


class TestRoundtableInterop(GroupsTestBase):
    def test_two_member_roundtable_shares_discussion_serially(self):
        """Integration (b): member 2's provider input carries member 1 output."""
        s1, s2 = self.new_session("成员一"), self.new_session("成员二")
        group = self.kernel.handle(
            "groups/create", {"name": "两人圆桌", "session_ids": [s1, s2]}
        )["group"]
        provider = self.set_provider(
            [
                AssistantTurn(content="成员一的结论：先做数据清洗，再建特征表。"),
                AssistantTurn(content="成员二的结论：同意，并补上回归测试。"),
            ]
        )
        turn_ids = self.kernel.run_roundtable(group["id"], "讨论：数据管线怎么重构？")

        self.assertEqual(len(turn_ids), 2)
        for tid in turn_ids:
            self.assertTrue(re.match(r"^turn-[0-9a-f]+$", tid), tid)
        self.assertEqual(len(provider.seen), 2)

        first_prompt = "\n".join(m.content for m in provider.seen[0])
        second_prompt = "\n".join(m.content for m in provider.seen[1])
        # member 2 sees member 1's output inside the discussion block
        self.assertIn("【圆桌讨论记录】", second_prompt)
        self.assertIn("成员一的结论：先做数据清洗，再建特征表。", second_prompt)
        # serial: member 1 cannot see member 2 (who speaks later)
        self.assertNotIn("成员二的结论", first_prompt)
        self.assertNotIn("【圆桌讨论记录】", first_prompt)
        # both members also got their own memory recall machinery
        self.assertIn("讨论：数据管线怎么重构？", second_prompt)

    def test_roundtable_events_carry_group_id_on_turn_start_and_end(self):
        s1, s2 = self.new_session(), self.new_session()
        group = self.kernel.handle(
            "groups/create", {"name": "事件组", "session_ids": [s1, s2]}
        )["group"]
        self.set_provider(
            [
                AssistantTurn(content="一"),
                AssistantTurn(content="二"),
            ]
        )
        turn_ids = self.kernel.run_roundtable(group["id"], "讨论：甲乙丙")

        starts = [e for e in self.events if e["kind"] == "turn_start"]
        ends = [e for e in self.events if e["kind"] == "turn_end"]
        self.assertEqual(len(starts), 2)
        self.assertEqual(len(ends), 2)
        for e in starts + ends:
            self.assertEqual(e["group_id"], group["id"])
            self.assertIn("session_id", e)
        self.assertEqual([e["turn_id"] for e in starts], turn_ids)
        # each member's events carry its own session id (UI routing)
        self.assertEqual({e["session_id"] for e in starts}, {s1, s2})
        # other event kinds stay unchanged (additive contract)
        plan = [e for e in self.events if e["kind"] == "plan_update"]
        self.assertTrue(plan)
        self.assertNotIn("group_id", plan[0])

    def test_preannounced_turn_ids_are_used(self):
        s1, s2 = self.new_session(), self.new_session()
        group = self.kernel.handle(
            "groups/create", {"name": "预告组", "session_ids": [s1, s2]}
        )["group"]
        self.set_provider([AssistantTurn(content="一"), AssistantTurn(content="二")])
        expected = ["turn-aaaa00000001", "turn-aaaa00000002"]
        done = self.kernel.run_roundtable(group["id"], "任务", turn_ids=expected)
        self.assertEqual(done, expected)
        starts = [e["turn_id"] for e in self.events if e["kind"] == "turn_start"]
        self.assertEqual(starts, expected)

    def test_discussion_block_sanitizes_secrets(self):
        s1, s2 = self.new_session(), self.new_session()
        group = self.kernel.handle(
            "groups/create", {"name": "安全组", "session_ids": [s1, s2]}
        )["group"]
        secret = "".join(["password", ": ", "hunter2-secret"])
        provider = self.set_provider(
            [
                AssistantTurn(content="结论：\n" + secret + " 已泄露"),
                AssistantTurn(content="收到。"),
            ]
        )
        self.kernel.run_roundtable(group["id"], "讨论：安全审查")
        second_prompt = "\n".join(m.content for m in provider.seen[1])
        self.assertNotIn("hunter2-secret", second_prompt)
        self.assertIn("【圆桌讨论记录】", second_prompt)
        self.assertIn("[已过滤敏感内容]", second_prompt)


class TestSharedContext(GroupsTestBase):
    def test_regular_prompt_injects_group_shared_context(self):
        """Integration (c): ordinary turns of group members see each other."""
        s1, s2 = self.new_session("甲"), self.new_session("乙")
        self.kernel.handle(
            "groups/create", {"name": "常驻组", "session_ids": [s1, s2]}
        )
        provider = self.set_provider(
            [
                AssistantTurn(content="甲的观点：先做数据清洗，再建特征表。"),
                AssistantTurn(content="乙收到。"),
            ]
        )
        self.kernel.handle("session/prompt", {"session_id": s1, "text": "分析一下数据管线"})
        self.kernel.handle("session/prompt", {"session_id": s2, "text": "帮我写周报"})

        system_prompt = provider.seen[1][0].content
        self.assertIn("【圆桌小组·共享上下文】", system_prompt)
        shared_block = system_prompt.split("【圆桌小组·共享上下文】", 1)[1]
        self.assertIn("甲的观点：先做数据清洗，再建特征表。", shared_block)
        # the block never includes the session's own output
        self.assertNotIn("乙收到。", shared_block)

    def test_shared_context_absent_without_group(self):
        s1 = self.new_session("独行")
        provider = self.set_provider([AssistantTurn(content="好。")])
        self.kernel.handle("session/prompt", {"session_id": s1, "text": "你好"})
        self.assertNotIn("【圆桌小组·共享上下文】", provider.seen[0][0].content)

    def test_shared_block_formatters_budget_and_filter(self):
        entries = [
            {"session_id": "s-a", "text": "第一段结论。"},
            {"session_id": "s-b", "text": "第二段结论。"},
            {"session_id": "s-c", "text": "第三段结论。"},
        ]
        block = format_shared_block(entries)
        self.assertIn("s-a", block)
        self.assertIn("s-b", block)
        self.assertNotIn("s-c", block)  # <= 2 条

        secret = "".join(["api_key", "=sk-", "live-abc1234567890"])
        rt_block = format_roundtable_block(
            [{"session_id": "s-x", "text": "ok\n" + secret}]
        )
        self.assertNotIn("live-abc1234567890", rt_block)
        self.assertIn("[已过滤敏感内容]", rt_block)
        self.assertEqual(format_roundtable_block([]), "")


class TestRoundtableBoundaries(GroupsTestBase):
    def _two_sessions(self):
        return self.new_session(), self.new_session()

    def test_empty_group_rejected(self):
        s1, s2 = self._two_sessions()
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("groups/create", {"name": "空组"})
        self.assertEqual(cm.exception.code, -32602)
        with self.assertRaises(RpcError):
            self.kernel.handle(
                "groups/create", {"name": "空组", "session_ids": []}
            )

    def test_single_member_group_rejected(self):
        s1, _ = self._two_sessions()
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "groups/create", {"name": "单人组", "session_ids": [s1]}
            )
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("2", cm.exception.message)

    def test_more_than_six_members_rejected(self):
        sessions = [self.new_session() for _ in range(7)]
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "groups/create", {"name": "超员组", "session_ids": sessions}
            )
        self.assertEqual(cm.exception.code, -32602)

    def test_unknown_session_id_rejected(self):
        s1, _ = self._two_sessions()
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "groups/create",
                {"name": "幽灵组", "session_ids": [s1, "s-doesnotexist"]},
            )
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("unknown session_id", cm.exception.message)

    def test_unknown_group_id_is_32021(self):
        for method, params in (
            ("groups/roundtable", {"group_id": "grp-nope", "task": "x"}),
            ("groups/update", {"id": "grp-nope", "name": "x"}),
            ("groups/delete", {"id": "grp-nope"}),
        ):
            with self.assertRaises(RpcError) as cm:
                self.kernel.handle(method, params)
            self.assertEqual(cm.exception.code, -32021, method)
            self.assertEqual(cm.exception.message, "group not found", method)

    def test_roundtable_rejects_taskless_call(self):
        s1, s2 = self._two_sessions()
        group = self.kernel.handle(
            "groups/create", {"name": "组", "session_ids": [s1, s2]}
        )["group"]
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "groups/roundtable", {"group_id": group["id"], "task": "   "}
            )
        self.assertEqual(cm.exception.code, -32602)

    def test_runner_guards_malformed_groups(self):
        """Roundtable-side guard: 2..6 members even for hand-edited groups.json."""
        s1, s2 = self._two_sessions()
        path = self.config.base_dir / "groups.json"
        import json

        path.write_text(
            json.dumps(
                {
                    "groups": [
                        {"id": "grp-bad1", "name": "单人", "session_ids": [s1],
                         "created_at": "2026-01-01T00:00:00"},
                        {"id": "grp-bad0", "name": "空", "session_ids": [],
                         "created_at": "2026-01-01T00:00:01"},
                    ]
                }
            ),
            encoding="utf-8",
        )
        store = GroupsStore(path, self.kernel.sessions)

        class FakeLoop:
            def run(self, *a, **k):  # pragma: no cover - must never run
                raise AssertionError("turn must not run for malformed groups")

        runner = RoundtableRunner(store, FakeLoop, lambda sid: (lambda k, d=None: None))
        for gid in ("grp-bad1", "grp-bad0"):
            with self.assertRaises(GroupValidationError):
                runner.run(gid, "任务")

    def test_roundtable_needs_existing_group_and_task(self):
        runner = RoundtableRunner(
            self.kernel.groups, self.kernel._make_loop, lambda sid: (lambda k, d=None: None)
        )
        from moonstride.groups import GroupNotFound

        with self.assertRaises(GroupNotFound):
            runner.run("grp-missing", "任务")


class TestRoundtableAsyncRpc(GroupsTestBase):
    def test_groups_roundtable_accepts_and_runs_in_background(self):
        s1, s2 = self.new_session("甲"), self.new_session("乙")
        group = self.kernel.handle(
            "groups/create", {"name": "异步组", "session_ids": [s1, s2]}
        )["group"]
        provider = self.set_provider(
            [
                AssistantTurn(content="甲发言。"),
                AssistantTurn(content="乙发言。"),
            ]
        )
        result = self.kernel.handle(
            "groups/roundtable", {"group_id": group["id"], "task": "讨论：发布节奏"}
        )
        self.assertEqual(set(result.keys()), {"accepted", "turn_ids"})
        self.assertIs(result["accepted"], True)
        self.assertEqual(len(result["turn_ids"]), 2)

        thread = self.kernel._roundtable_threads[-1]
        thread.join(timeout=30)
        self.assertFalse(thread.is_alive(), "roundtable thread did not finish")

        ends = [e for e in self.events if e["kind"] == "turn_end"]
        self.assertEqual(len(ends), 2)
        self.assertEqual({e["turn_id"] for e in ends}, set(result["turn_ids"]))
        for e in ends:
            self.assertEqual(e["group_id"], group["id"])
        # real interop happened inside the async run as well
        second_prompt = "\n".join(m.content for m in provider.seen[1])
        self.assertIn("甲发言。", second_prompt)


if __name__ == "__main__":
    unittest.main()
