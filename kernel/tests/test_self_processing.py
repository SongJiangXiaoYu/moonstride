"""Self-processing tests: the plan -> execute -> reflect cycle.

Covers subtask splitting + plan_update events, per-subtask execution
("全部勾销才 turn_end"), retryable tool errors (one retry), the forced
"换方法" hint after two consecutive failures of the same tool, behaviour
tuning after two turns failing on the same tool error, and the turn stats.
"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.evolution.log import EvolutionLog
from moonstride.evolution.stats import StatsTracker
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.skills.store import SkillsStore
from moonstride.tools.base import Tool, ToolError
from moonstride.tools.registry import ToolsRegistry
from moonstride.trace import Trace

TASK = "读取 notes.md 并总结要点、把总结要点写入 summary.md"


class RecordingProvider(Provider):
    id = "recording"

    def __init__(self, turns, default=None):
        self.turns = list(turns)
        self.default = default if default is not None else AssistantTurn(content="（脚本已耗尽）")
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return self.default
        return self.turns.pop(0)


def multi_step_turns(target: str) -> list[AssistantTurn]:
    return [
        AssistantTurn(
            content="",
            tool_calls=[
                ToolCall("c1", "read_file", {"path": "notes.md"}),
                ToolCall("c2", "list_dir", {"path": "."}),
            ],
        ),
        AssistantTurn(content="要点：发布日期为 6 月 1 日。"),
        AssistantTurn(
            content="",
            tool_calls=[
                ToolCall("c3", "write_file", {"path": target, "content": "要点已写入"}),
                ToolCall("c4", "read_file", {"path": target}),
            ],
        ),
        AssistantTurn(content=f"已写入 {target}。"),
    ]


class FailingProvider(Provider):
    """Always calls read_file on a missing path (needs_alternative)."""

    id = "failing"

    def __init__(self):
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        return AssistantTurn(
            content="",
            tool_calls=[
                ToolCall("f1", "read_file", {"path": "missing-file.txt"}),
            ],
        )


class ProcessingTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "Project Moonstride notes: the launch date is June 1.", encoding="utf-8"
        )
        self.memory = MemoryStore(self.config.memory_db_path)
        self.addCleanup(self.memory.close)
        self.sessions = SessionStore(self.config.sessions_dir)
        self.tools = ToolsRegistry(self.config, self.memory)
        self.policy = Policy(self.config)
        self.audit = AuditLog(self.config.audit_dir)
        self.skills = SkillsStore(self.config.skills_dir)
        self.evolution = EvolutionLog(self.config.base_dir / "evolution.jsonl")
        self.stats = StatsTracker(self.config.base_dir / "stats.json")
        self.events = []

    def emit(self, kind, data=None):
        self.events.append((kind, dict(data or {})))

    def make_loop(self, provider, wait_approval=None):
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
            wait_approval=wait_approval,
            provider=provider,
            skills=self.skills,
            evolution=self.evolution,
            stats=self.stats,
        )

    def run_turn(self, loop, text):
        session = self.sessions.create()
        return loop.run(session["session_id"], text, self.emit)


class TestPlanExecuteReflect(ProcessingTestBase):
    def test_multi_part_input_splits_into_subtasks_and_completes_all(self):
        provider = RecordingProvider(multi_step_turns("summary.md"))
        loop = self.make_loop(provider)
        result = self.run_turn(loop, TASK)
        self.assertEqual(result.status, "done")

        kinds = [k for k, _ in self.events]
        plans = [d for k, d in self.events if k == "plan_update"]
        self.assertGreaterEqual(len(plans), 2)

        # plan phase: right after turn_start, before any tool work
        self.assertEqual(kinds[0], "turn_start")
        self.assertEqual(kinds[1], "plan_update")
        self.assertEqual(plans[0]["turn_id"], result.turn_id)
        self.assertEqual(
            plans[0]["steps"],
            ["1. 读取 notes.md 并总结要点", "2. 把总结要点写入 summary.md"],
        )

        # every subtask really ran (2 subtasks x 2 tool calls) before turn_end
        tool_starts = [d for k, d in self.events if k == "tool_call_start"]
        self.assertEqual(len(tool_starts), 4)
        self.assertEqual(kinds[-1], "turn_end")

        # final plan_update marks every step done and lands before turn_end
        final_plan = plans[-1]
        self.assertEqual(
            final_plan["steps"],
            ["✓ 读取 notes.md 并总结要点", "✓ 把总结要点写入 summary.md"],
        )
        self.assertLess(kinds.index("plan_update"), kinds.index("turn_end"))
        final_index = max(i for i, k in enumerate(kinds) if k == "plan_update")
        self.assertLess(final_index, len(kinds) - 1)
        self.assertEqual(kinds[final_index + 1], "turn_end")

    def test_single_task_gets_three_step_plan(self):
        provider = RecordingProvider(
            [AssistantTurn(content="已完成。")]
        )
        loop = self.make_loop(provider)
        result = self.run_turn(loop, "帮我确认 notes.md 的内容")
        plans = [d for k, d in self.events if k == "plan_update"]
        self.assertEqual(len(plans[0]["steps"]), 3)
        self.assertIn("理解目标", plans[0]["steps"][0])
        self.assertTrue(all(s.startswith("✓ ") for s in plans[-1]["steps"]))
        self.assertEqual(result.status, "done")

    def test_failed_steps_marked_not_done(self):
        provider = RecordingProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "read_file", {"path": "notes.md"})],
                ),
                AssistantTurn(content="第一步完成。"),
                # second subtask starts working but never produces an answer
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c2", "read_file", {"path": "notes.md"})],
                ),
            ],
            default=AssistantTurn(content=""),
        )
        loop = self.make_loop(provider)
        self.run_turn(loop, "读取 notes.md 并总结要点、核对不存在的文件")
        plans = [d for k, d in self.events if k == "plan_update"]
        final = plans[-1]["steps"]
        self.assertEqual(len(final), 2)
        self.assertTrue(final[0].startswith("✓ "))
        self.assertTrue(final[1].startswith("✗ "))


class TestToolFailureHandling(ProcessingTestBase):
    def test_retryable_error_is_retried_once(self):
        attempts = {"n": 0}

        def flaky(ctx, args):
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise ToolError("transient lock", kind="retryable")
            return "ok after retry"

        self.tools._tools["flaky_tool"] = Tool(
            name="flaky_tool",
            description="flaky test tool",
            parameters={"type": "object", "properties": {}},
            run=flaky,
        )
        loop = self.make_loop(
            RecordingProvider([AssistantTurn(content="done")]),
            wait_approval=lambda call_id: True,  # unknown tools need approval
        )
        counters = {"retries": 0, "errors": []}
        result, ok = loop._execute_tool(
            type("C", (), {"id": "x", "name": "flaky_tool", "arguments": {}})(),
            self.sessions.create()["session_id"],
            self.emit,
            Trace(self.config.traces_dir, "s-flaky0000001"),
            counters,
        )
        self.assertTrue(ok)
        self.assertEqual(result, "ok after retry")
        self.assertEqual(attempts["n"], 2)  # one retry
        self.assertEqual(counters["retries"], 1)

    def test_two_consecutive_failures_force_method_switch(self):
        provider = FailingProvider()
        loop = self.make_loop(provider)
        self.config.set_patch({"budget": {"max_turns": 3, "max_cost_usd": 1.0}})
        self.run_turn(loop, "读取 missing-file.txt 的内容")

        self.assertEqual(len(provider.seen), 3)
        third_call_texts = [m.content for m in provider.seen[2]]
        self.assertTrue(
            any("【内核提示】" in t and "换一种方法" in t for t in third_call_texts),
            f"switch-method hint missing from prompt: {third_call_texts}",
        )
        # the first two calls must NOT carry the hint yet
        early = [m.content for m in provider.seen[1]]
        self.assertFalse(any("【内核提示】" in t for t in early))

    def test_behavior_tuning_writes_pitfall_memory(self):
        self.config.set_patch({"budget": {"max_turns": 2, "max_cost_usd": 1.0}})
        for _ in range(3):
            loop = self.make_loop(FailingProvider())
            result = self.run_turn(loop, "读取 missing-file.txt 的内容")
            self.assertEqual(result.status, "done")

        pitfalls = [
            r
            for r in self.memory.all_rows()
            if r["type"] == "semantic" and "避坑提示" in r["content"]
        ]
        self.assertTrue(pitfalls, "no pitfall memory was written")
        self.assertIn("read_file", pitfalls[0]["content"])
        self.assertGreaterEqual(float(pitfalls[0]["importance"]), 0.9)
        # dedupe: three failing turns must not spam duplicate pitfall notes
        self.assertEqual(len(pitfalls), 1)

        kinds = [e["kind"] for e in self.evolution.list()]
        self.assertIn("behavior_tuned", kinds)


class TestTurnStats(ProcessingTestBase):
    def test_stats_recorded_per_turn(self):
        provider = RecordingProvider(multi_step_turns("summary.md"))
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK)
        aggregate = self.stats.aggregate()
        self.assertEqual(aggregate["turns"], 1)
        self.assertEqual(aggregate["success_rate"], 1.0)
        self.assertEqual(aggregate["avg_tool_retries"], 0.0)
        self.assertGreaterEqual(aggregate["total_input_tokens"], 0)
        self.assertIn("total_cost_usd", aggregate)

        recent = self.stats.recent(1)
        self.assertEqual(recent[0]["status"], "done")
        self.assertTrue(recent[0]["achieved"])


if __name__ == "__main__":
    unittest.main()
