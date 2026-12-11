"""Self-evolution tests: skill extraction / merge / promotion / retirement,
auto-selection into prompts, evolution event log and the RPC contract
(skills/list, skills/get, skills/set_enabled, evolution/list).

Integration (b): two similar multi-step turns produce a skill file, and the
third turn's provider prompt contains the injected skill.
Integration (c): evolution/list carries real events.
"""

import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.evolution.log import KINDS, EvolutionLog
from moonstride.evolution.stats import StatsTracker
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.rpc import Kernel, RpcError
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.skills.store import SkillsStore
from moonstride.tools.registry import ToolsRegistry

TASK_A = "读取 notes.md 并总结要点、把总结要点写入 summary.md"
TASK_B = "读取 notes.md 并总结要点、把总结要点写入 report.md"
TASK_C = "读取 notes.md 并总结要点"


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


def multi_step_turns(target: str) -> list[AssistantTurn]:
    """One scripted turn: 2 subtasks x (2 tool calls + final answer)."""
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


class SkillLoopBase(unittest.TestCase):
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

    def make_loop(self, provider):
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
            provider=provider,
            skills=self.skills,
            evolution=self.evolution,
            stats=self.stats,
        )

    def run_turn(self, loop, text):
        session = self.sessions.create()
        return loop.run(session["session_id"], text, self.emit)


# ----------------------------------------------------------------------
class TestSkillEngine(SkillLoopBase):
    def test_extraction_creates_proposal_in_observation_area(self):
        provider = RecordingProvider(multi_step_turns("summary.md"))
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK_A)
        items = self.skills.list()
        self.assertTrue(items, "no skill was extracted")
        skill = self.skills.load(items[0]["id"])
        self.assertEqual(skill["source"], "extracted")
        self.assertFalse(skill["enabled"], "proposals must start disabled")
        self.assertTrue(skill["keywords"])
        self.assertIn("步骤", skill["body"])

    def test_similar_task_merges_and_promotes(self):
        provider = RecordingProvider(
            multi_step_turns("summary.md") + multi_step_turns("report.md")
        )
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK_A)
        self.run_turn(loop, TASK_B)
        items = self.skills.list()
        self.assertEqual(len(items), 1, f"merge failed, got {items}")
        skill = self.skills.load(items[0]["id"])
        self.assertGreaterEqual(skill["uses"], 3)
        self.assertTrue(skill["enabled"], "gate did not promote the skill")
        kinds = [e["kind"] for e in self.evolution.list()]
        self.assertIn("skill_promoted", kinds)

    def test_promotion_gate_requires_uses_and_rate(self):
        skill = self.skills.create(
            name="样例",
            description="d",
            keywords=["样例", "关键词"],
            body="# body",
            uses=2,
            success_count=2,
        )
        self.assertFalse(self.skills.check_promotion(skill["id"]))  # uses < 3
        self.skills.reinforce(skill["id"], "merged once more")
        self.assertTrue(self.skills.check_promotion(skill["id"]))

        poor = self.skills.create(
            name="低成功率",
            description="d",
            keywords=["低成功率"],
            body="# body",
            uses=3,
            success_count=1,
        )
        self.assertFalse(self.skills.check_promotion(poor["id"]))  # rate < 0.8

    def test_three_consecutive_failures_retire_skill(self):
        skill = self.skills.create(
            name="会失败的技能",
            description="d",
            keywords=["失败"],
            body="# body",
            source="user",
            enabled=True,
        )
        result = None
        for _ in range(3):
            result = self.skills.record_use(skill["id"], False, event="applied: failure")
        self.assertTrue(result["retired"])
        self.assertFalse(self.skills.load(skill["id"])["enabled"])

    def test_skill_files_written_to_disk(self):
        provider = RecordingProvider(multi_step_turns("summary.md"))
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK_A)
        sid = self.skills.list()[0]["id"]
        entry = self.config.skills_dir / sid
        self.assertTrue((entry / "skill.json").exists())
        self.assertTrue((entry / "SKILL.md").exists())


class TestAutoSelectionIntegration(SkillLoopBase):
    def test_two_rounds_learn_skill_and_third_round_uses_it(self):
        """Integration (b): skill file after two rounds, injected in round 3."""
        provider = RecordingProvider(
            multi_step_turns("summary.md")
            + multi_step_turns("report.md")
            + [AssistantTurn(content="要点已整理。")]
        )
        loop = self.make_loop(provider)

        # rounds 1 + 2: similar multi-step tasks -> skill extracted & promoted
        self.run_turn(loop, TASK_A)
        self.run_turn(loop, TASK_B)
        items = self.skills.list()
        self.assertTrue(items, "no skill file generated after two rounds")
        sid = items[0]["id"]
        self.assertTrue((self.config.skills_dir / sid / "skill.json").exists())

        # round 3: the skill must be injected into the provider's prompt
        result = self.run_turn(loop, TASK_C)
        self.assertEqual(result.status, "done")
        self.assertTrue(provider.seen, "provider saw no prompts")
        system_prompt = provider.seen[-1][0].content
        self.assertEqual(provider.seen[-1][0].role, "system")
        self.assertIn("【可用技能】", system_prompt)
        self.assertIn(items[0]["name"], system_prompt)
        self.assertIn("步骤", system_prompt)

        # skill_applied event (after turn_start) carries skill + turn ids
        applied = [d for k, d in self.events if k == "skill_applied"]
        self.assertTrue(applied)
        self.assertEqual(applied[-1]["skill_id"], sid)
        self.assertEqual(applied[-1]["turn_id"], result.turn_id)
        self.assertEqual(applied[-1]["skill_name"], items[0]["name"])
        kinds = [k for k, _ in self.events]
        self.assertLess(kinds.index("turn_start"), kinds.index("skill_applied"))

        # the applied success counts into the skill's stats
        skill = self.skills.load(sid)
        self.assertGreaterEqual(skill["success_count"], 3)
        self.assertGreaterEqual(skill["uses"], skill["success_count"])

    def test_unrelated_task_does_not_inject_skill(self):
        provider = RecordingProvider(
            multi_step_turns("summary.md")
            + multi_step_turns("report.md")
            + [AssistantTurn(content="今天天气晴。")]
        )
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK_A)
        self.run_turn(loop, TASK_B)
        self.run_turn(loop, "今天天气怎么样？")
        system_prompt = provider.seen[-1][0].content
        self.assertNotIn("【可用技能】", system_prompt)


class TestEvolutionLog(unittest.TestCase):
    def test_record_and_list_newest_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = EvolutionLog(Path(tmp) / "evolution.jsonl")
            first = log.record("skill_promoted", "技能 A 晋升", evidence="uses=3")
            second = log.record("behavior_tuned", "写入避坑提示", evidence="tool=X")
            events = log.list(limit=50)
            self.assertEqual(len(events), 2)
            self.assertEqual(events[0]["id"], second["id"])
            self.assertEqual(events[1]["id"], first["id"])
            for e in events:
                self.assertEqual(
                    set(e.keys()), {"id", "kind", "summary", "evidence", "created_at"}
                )
                self.assertIn(e["kind"], KINDS)
            self.assertEqual(len(log.list(limit=1)), 1)

    def test_invalid_kind_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = EvolutionLog(Path(tmp) / "evolution.jsonl")
            with self.assertRaises(ValueError):
                log.record("bogus_kind", "x")


class TestRpcContract(SkillLoopBase):
    def _kernel(self):
        kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(kernel.memory.close)
        return kernel

    def test_skills_list_shape(self):
        kernel = self._kernel()
        kernel.skills.create(
            name="示例技能", description="描述", keywords=["示例"], body="# 步骤"
        )
        result = kernel.handle("skills/list", {})
        self.assertEqual(set(result.keys()), {"skills"})
        self.assertTrue(result["skills"])
        item = result["skills"][0]
        self.assertEqual(
            set(item.keys()),
            {
                "id",
                "name",
                "description",
                "enabled",
                "source",
                "uses",
                "success_rate",
                "created_at",
            },
        )
        self.assertIsInstance(item["enabled"], bool)
        self.assertIsInstance(item["uses"], int)
        self.assertIsInstance(item["success_rate"], float)
        self.assertIn(item["source"], ("user", "extracted"))

    def test_skills_get_and_not_found(self):
        kernel = self._kernel()
        created = kernel.skills.create(
            name="示例技能", description="描述", keywords=["示例", "关键词"], body="# 步骤"
        )
        result = kernel.handle("skills/get", {"id": created["id"]})
        self.assertEqual(
            set(result.keys()),
            {
                "id",
                "name",
                "description",
                "body",
                "keywords",
                "enabled",
                "uses",
                "success_rate",
                "source",
                "history",
            },
        )
        self.assertEqual(result["keywords"], ["示例", "关键词"])
        self.assertTrue(result["history"])
        self.assertEqual(set(result["history"][0].keys()), {"at", "event"})

        with self.assertRaises(RpcError) as cm:
            kernel.handle("skills/get", {"id": "sk-doesnotexist"})
        self.assertEqual(cm.exception.code, -32020)
        self.assertEqual(cm.exception.message, "skill not found")

    def test_skills_set_enabled(self):
        kernel = self._kernel()
        created = kernel.skills.create(
            name="示例技能", description="描述", keywords=["示例"], body="# 步骤"
        )
        result = kernel.handle(
            "skills/set_enabled", {"id": created["id"], "enabled": True}
        )
        self.assertIs(result["ok"], True)
        item = result["skill"]
        self.assertEqual(
            set(item.keys()),
            {
                "id",
                "name",
                "description",
                "enabled",
                "source",
                "uses",
                "success_rate",
                "created_at",
            },
        )
        self.assertTrue(item["enabled"])
        self.assertTrue(kernel.handle("skills/get", {"id": created["id"]})["enabled"])

        with self.assertRaises(RpcError) as cm:
            kernel.handle("skills/set_enabled", {"id": "sk-nope", "enabled": True})
        self.assertEqual(cm.exception.code, -32020)

    def test_evolution_list_shape_and_default_limit(self):
        kernel = self._kernel()
        kernel.evolution.record("skill_applied", "技能「示例」注入本轮提示", evidence="turn-1")
        kernel.evolution.record("skill_promoted", "技能「示例」自动晋升启用", evidence="uses=3")
        result = kernel.handle("evolution/list", {})
        self.assertEqual(set(result.keys()), {"events"})
        self.assertGreaterEqual(len(result["events"]), 2)
        for e in result["events"]:
            self.assertEqual(
                set(e.keys()), {"id", "kind", "summary", "evidence", "created_at"}
            )
            self.assertIn(e["kind"], KINDS)
        # newest first
        self.assertEqual(result["events"][0]["kind"], "skill_promoted")

        one = kernel.handle("evolution/list", {"limit": 1})
        self.assertEqual(len(one["events"]), 1)

        with self.assertRaises(RpcError):
            kernel.handle("evolution/list", {"limit": "many"})

    def test_evolution_has_real_events_after_turns(self):
        """Integration (c): real turns leave real evolution events."""
        provider = RecordingProvider(
            multi_step_turns("summary.md")
            + multi_step_turns("report.md")
            + [AssistantTurn(content="完成。")]
        )
        loop = self.make_loop(provider)
        self.run_turn(loop, TASK_A)
        self.run_turn(loop, TASK_B)
        self.run_turn(loop, TASK_C)

        kernel = self._kernel()
        result = kernel.handle("evolution/list", {})
        kinds = [e["kind"] for e in result["events"]]
        self.assertIn("skill_promoted", kinds)
        self.assertIn("skill_applied", kinds)
        for e in result["events"]:
            self.assertTrue(e["summary"])
            self.assertTrue(e["created_at"])


if __name__ == "__main__":
    unittest.main()
