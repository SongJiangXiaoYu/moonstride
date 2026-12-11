"""顾问模型、备用账号容错、memory_model、followup steer、圆桌协调者。"""

import io
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.rpc import Kernel
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.registry import ToolsRegistry


class ScriptedProvider(Provider):
    id = "scripted"

    def __init__(self, turns, name="scripted"):
        self.turns = list(turns)
        self.id = name
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="完毕。")
        return self.turns.pop(0)


class RaisingProvider(Provider):
    id = "raising"

    def __init__(self):
        self.calls = 0

    def chat(self, messages, tools=None, on_delta=None):
        self.calls += 1
        raise RuntimeError("provider down")


class AdvisorFailoverBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "notes: the launch date is June 1.", encoding="utf-8"
        )
        self.memory = MemoryStore(self.config.memory_db_path)
        self.addCleanup(self.memory.close)
        self.registry = ToolsRegistry(self.config, self.memory)
        self.events: list[dict] = []

    def emit(self, kind, data=None):
        self.events.append((kind, dict(data or {})))

    def make_loop(self, provider, **kwargs) -> AgentLoop:
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=SessionStore(self.config.sessions_dir),
            tools=self.registry,
            policy=Policy(self.config),
            audit=AuditLog(self.config.audit_dir),
            provider=provider,
            **kwargs,
        )

    def statuses(self):
        return [d["text"] for k, d in self.events if k == "status"]


# ----------------------------------------------------------------------
class TestAdvisor(AdvisorFailoverBase):
    def test_advisor_reviews_every_interval_and_advice_is_injected(self):
        self.config.set_patch(
            {"advisor": {"enabled": True, "model": "mock-1", "interval_steps": 2}}
        )
        advisor = ScriptedProvider(
            [AssistantTurn(content="建议：补充边界测试。")], name="advisor"
        )
        main = ScriptedProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[
                        ToolCall("c1", "read_file", {"path": "notes.md"}),
                        ToolCall("c2", "list_dir", {"path": "."}),
                    ],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self.make_loop(main, advisor_provider=advisor)
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "整理 notes.md", self.emit)
        self.assertEqual(result.status, "done")

        self.assertEqual(len(advisor.seen), 1)  # 2 个工具步骤 -> 审阅一次
        review_prompt = "\n".join(m.content for m in advisor.seen[0])
        self.assertIn("read_file", review_prompt)  # 最近产出进了审阅 prompt
        # 建议注入主模型上下文（下一次 chat 可见）
        final_messages = "\n".join(m.content for m in main.seen[-1])
        self.assertIn("顾问建议：建议：补充边界测试。", final_messages)
        self.assertIn("顾问建议已注入", self.statuses())

    def test_advisor_without_model_skips_with_status(self):
        self.config.set_patch(
            {"advisor": {"enabled": True, "model": "no-such-model", "interval_steps": 1}}
        )
        main = ScriptedProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "list_dir", {"path": "."})],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self.make_loop(main)  # no advisor_provider -> resolution fails
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "看看目录", self.emit)
        self.assertEqual(result.status, "done")
        self.assertIn("顾问模型未配置，跳过顾问审阅", self.statuses())
        self.assertNotIn("顾问建议", "\n".join(m.content for m in main.seen[-1]))


class TestFailover(AdvisorFailoverBase):
    def test_backup_provider_continues_after_two_failures(self):
        self.config.set_patch(
            {
                "failover": {
                    "enabled": True,
                    "backup_provider": "mock",
                    "backup_model": "mock-1",
                }
            }
        )
        primary = RaisingProvider()
        backup = ScriptedProvider([AssistantTurn(content="备用模型的回答。")], name="backup")
        loop = self.make_loop(primary, backup_provider=backup)
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "需要回答", self.emit)
        self.assertEqual(result.status, "done")
        self.assertEqual(primary.calls, 2)  # 连续失败 2 次才切换
        self.assertTrue(backup.seen, "备用模型未被使用")
        finals = [d for k, d in self.events if k == "assistant_message"]
        self.assertEqual(finals[-1]["text"], "备用模型的回答。")
        self.assertTrue(
            any("备用模型" in s for s in self.statuses()), self.statuses()
        )

    def test_all_providers_failing_reports_error(self):
        self.config.set_patch(
            {
                "failover": {
                    "enabled": True,
                    "backup_provider": "mock",
                    "backup_model": "mock-1",
                }
            }
        )
        primary = RaisingProvider()
        backup = RaisingProvider()
        loop = self.make_loop(primary, backup_provider=backup)
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "需要回答", self.emit)
        self.assertEqual(result.status, "error")  # 全部失败才报错
        self.assertGreaterEqual(backup.calls, 1)


class TestMemoryModel(AdvisorFailoverBase):
    def test_memory_model_provider_does_the_extraction(self):
        self.config.set_patch({"memory_model": "mock-1"})
        memory_provider = ScriptedProvider(
            [AssistantTurn(content="用户的代号是北斗七星")], name="memory-model"
        )
        main = ScriptedProvider([AssistantTurn(content="好的。")])
        loop = self.make_loop(main, memory_provider=memory_provider)
        session = loop.sessions.create()["session_id"]
        loop.run(session, "请记住：我的代号是北斗七星。", self.emit)

        self.assertEqual(len(memory_provider.seen), 1)
        prompt = "\n".join(m.content for m in memory_provider.seen[0])
        self.assertIn("我的代号是北斗七星", prompt)  # 对话进了抽取 prompt
        semantic = [
            r for r in self.memory.all_rows()
            if r["type"] == "semantic" and "北斗七星" in r["content"]
        ]
        self.assertTrue(semantic, "memory_model 抽取结果未入库")
        self.assertEqual(semantic[0]["content"], "用户的代号是北斗七星")

    def test_default_mock_config_skips_llm_extraction(self):
        main = ScriptedProvider([AssistantTurn(content="好的。")])
        memory_provider = ScriptedProvider([AssistantTurn(content="x")], name="memory-model")
        loop = self.make_loop(main, memory_provider=memory_provider)
        session = loop.sessions.create()["session_id"]
        loop.run(session, "你好", self.emit)
        self.assertEqual(memory_provider.seen, [])  # mock 主模型 -> 纯启发式


class TestFollowupModes(AdvisorFailoverBase):
    def _slow_provider(self, started: threading.Event, release: threading.Event):
        turns = [
            AssistantTurn(
                content="",
                tool_calls=[ToolCall("c1", "list_dir", {"path": "."})],
            ),
            AssistantTurn(content="完成了。"),
        ]
        provider = ScriptedProvider(turns)
        original_chat = provider.chat

        def chat(messages, tools=None, on_delta=None):
            if not provider.seen:
                started.set()
                release.wait(10)
            return original_chat(messages, tools, on_delta)

        provider.chat = chat
        return provider

    def test_steer_injects_midturn_followup(self):
        self.config.set_patch({"followup_mode": "steer"})
        kernel = Kernel(self.config, stdout=__import__("io").StringIO())
        self.addCleanup(kernel.memory.close)
        started, release = threading.Event(), threading.Event()
        provider = self._slow_provider(started, release)
        kernel.loop_provider = provider
        session = kernel.handle("session/new", {"title": "s"})["session_id"]

        results = {}

        def run_main():
            results["main"] = kernel.handle(
                "session/prompt", {"session_id": session, "text": "主任务：整理笔记"}
            )

        t = threading.Thread(target=run_main)
        t.start()
        self.assertTrue(started.wait(10))

        def run_follow():
            results["follow"] = kernel.handle(
                "session/prompt", {"session_id": session, "text": "预算减半"}
            )

        t2 = threading.Thread(target=run_follow)
        t2.start()
        # 等待 follow-up 进入运行中 turn 的收件箱，再放行主 turn
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            active = kernel._active_turns.get(session)
            if active and active["inbox"]:
                break
            time.sleep(0.02)
        release.set()
        t.join(10)
        t2.join(10)

        final_messages = "\n".join(m.content for m in provider.seen[-1])
        self.assertIn("用户中途补充：预算减半", final_messages)
        self.assertEqual(results["main"]["status"], "done")

    def test_queue_mode_keeps_followup_separate(self):
        self.config.set_patch({"followup_mode": "queue"})
        provider = ScriptedProvider(
            [AssistantTurn(content="一。"), AssistantTurn(content="二。")]
        )
        loop = self.make_loop(provider)
        session = loop.sessions.create()["session_id"]
        first = loop.run(session, "任务一", self.emit)
        second = loop.run(session, "任务二", self.emit)
        self.assertNotEqual(first.turn_id, second.turn_id)
        for seen in provider.seen:
            self.assertFalse(
                any("用户中途补充" in m.content for m in seen),
                "queue 模式不应注入中途补充",
            )


class TestCoordinator(AdvisorFailoverBase):
    def test_coordinator_plan_is_injected_as_assignments(self):
        kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(kernel.memory.close)
        kernel.handle("config/set", {"patch": {"agents": {"coordinator": True}}})
        s1 = kernel.handle("session/new", {"title": "甲"})["session_id"]
        s2 = kernel.handle("session/new", {"title": "乙"})["session_id"]
        group = kernel.handle(
            "groups/create", {"name": "组", "session_ids": [s1, s2]}
        )["group"]

        provider = ScriptedProvider(
            [
                AssistantTurn(content=f"{s1}：负责数据清洗\n{s2}：负责建模评估"),
                AssistantTurn(content="甲的产出。"),
                AssistantTurn(content="乙的产出。"),
            ]
        )
        kernel.loop_provider = provider
        kernel.run_roundtable(group["id"], "任务：数据管线重构")

        self.assertEqual(len(provider.seen), 3)  # 协调 turn + 2 名成员
        first_member = "\n".join(m.content for m in provider.seen[1])
        second_member = "\n".join(m.content for m in provider.seen[2])
        self.assertIn("你的分工：负责数据清洗", first_member)
        self.assertIn("你的分工：负责建模评估", second_member)
        self.assertNotIn("你的分工：负责建模评估", first_member)


if __name__ == "__main__":
    unittest.main()
