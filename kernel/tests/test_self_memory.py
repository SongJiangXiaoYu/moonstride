"""Self-memory tests: four layers, recall injection, sensitive filtering.

Integration (a): a fact written in turn 1 must appear inside the provider's
turn-2 prompt (asserted on the provider's actual input messages, across two
different sessions so only recall can carry it).
"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.evolution.log import EvolutionLog
from moonstride.evolution.stats import StatsTracker
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory import consolidate, extract, retrieval
from moonstride.memory.filter import is_sensitive
from moonstride.memory.scoring import match_score, text_tokens
from moonstride.memory.store import MemoryStore
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.registry import ToolsRegistry


class RecordingProvider(Provider):
    """Scripted provider that records every message list it receives."""

    id = "recording"

    def __init__(self, turns):
        self.turns = list(turns)
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="（脚本已耗尽）")
        return self.turns.pop(0)


class LoopTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        self.memory = MemoryStore(self.config.memory_db_path)
        self.addCleanup(self.memory.close)
        self.sessions = SessionStore(self.config.sessions_dir)
        self.tools = ToolsRegistry(self.config, self.memory)
        self.policy = Policy(self.config)
        self.audit = AuditLog(self.config.audit_dir)
        self.skills = __import__(
            "moonstride.skills.store", fromlist=["SkillsStore"]
        ).SkillsStore(self.config.skills_dir)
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


# ----------------------------------------------------------------------
class TestNgramScoring(unittest.TestCase):
    def test_cjk_fuzzy_overlap(self):
        # "官网" only shares characters with "官方网站" — still a match
        self.assertGreater(match_score(["官网"], "官方网站"), 0.3)
        self.assertGreater(match_score(["官方网站"], "来个官网看看"), 0.2)

    def test_unrelated_texts_do_not_match(self):
        self.assertLess(match_score(["量子计算例会"], "今天天气怎么样"), 0.1)

    def test_text_tokens_mixes_words_bigrams_chars(self):
        tokens = text_tokens("读取 notes.md 并总结要点")
        self.assertIn("notes", tokens)
        self.assertIn("总结", tokens)
        self.assertIn("读", tokens)


class TestSensitiveFilter(unittest.TestCase):
    def test_secret_shapes_detected(self):
        self.assertTrue(is_sensitive("api_key=sk-live-1234567890"))
        self.assertTrue(is_sensitive("password: hunter2"))
        self.assertTrue(is_sensitive("我的令牌: abcdef123456"))
        self.assertTrue(is_sensitive("sk-abcdefghijklmnopqrstuv"))
        self.assertFalse(is_sensitive("remember that the API key rotates monthly"))
        self.assertFalse(is_sensitive("发布日期为 6 月 1 日"))

    def test_store_rejects_secrets(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = MemoryStore(Path(tmp) / "m.db")
            try:
                with self.assertRaises(ValueError):
                    store.put("semantic", "token=abcdef1234567890")
            finally:
                store.close()


class TestMemoryExtraction(unittest.TestCase):
    def test_fact_extraction_and_importance(self):
        facts = extract.extract_facts("请记住：我的代号是北斗七星。")
        self.assertTrue(any("北斗七星" in f for f in facts))
        high = extract.score_importance("我的代号是北斗七星", "请记住：我的代号是北斗七星。")
        low = extract.score_importance("我的代号是北斗七星", "随便聊聊")
        self.assertGreater(high, low)
        self.assertGreaterEqual(high, 0.7)

    def test_step_pattern(self):
        line = extract.step_pattern(["read_file", "write_file"], "整理笔记")
        self.assertIn("read_file -> write_file", line)
        self.assertIn("整理笔记", line)


class TestConsolidation(unittest.TestCase):
    def test_episodic_overflow_merges_into_semantic(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = MemoryStore(Path(tmp) / "m.db")
            try:
                ids = []
                for i in range(30):
                    ids.append(
                        store.put(
                            "episodic",
                            f"每周一上午十点开量子计算例会讨论进度 {i}",
                            summary=f"量子计算例会 {i}",
                            importance=0.7,
                        )
                    )
                    store.put(
                        "episodic",
                        f"发布流程要求先跑测试再打标签 第 {i} 次确认",
                        summary=f"发布流程 {i}",
                    )
                stats = consolidate.consolidate(store)
                self.assertGreaterEqual(stats["consolidated"], 1)
                self.assertTrue(stats["events"])
                self.assertEqual(stats["events"][0]["kind"], "memory_consolidated")
                semantic = [r for r in store.all_rows() if r["type"] == "semantic"]
                self.assertTrue(semantic)
                merged = semantic[0]
                self.assertTrue(dict(merged["metadata"] or {}).get("source_ids"))
                self.assertGreaterEqual(round(float(merged["importance"]), 2), 0.9)
                # source rows stay queryable and are marked merged
                origin = store.get(ids[0]) or {}
                self.assertTrue(dict(origin["metadata"] or {}).get("merged"))
            finally:
                store.close()

    def test_below_threshold_no_merge(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = MemoryStore(Path(tmp) / "m.db")
            try:
                for i in range(3):
                    store.put("episodic", f"今天做了第 {i} 次代码走查记录")
                stats = consolidate.consolidate(store)
                self.assertEqual(stats["consolidated"], 0)
            finally:
                store.close()


class TestRecallInjection(LoopTestBase):
    def test_turn1_fact_appears_in_turn2_provider_prompt(self):
        """Integration (a): turn-1 fact must reach the turn-2 provider input."""
        provider = RecordingProvider(
            [
                AssistantTurn(content="好的，我记住了：你的代号是北斗七星。"),
                AssistantTurn(content="你的代号是北斗七星。"),
            ]
        )
        loop = self.make_loop(provider)

        s1 = self.sessions.create(title="turn1")
        loop.run(s1["session_id"], "请记住：我的代号是北斗七星。", self.emit)

        # the fact was distilled into the semantic layer
        rows = [r for r in self.memory.all_rows() if "北斗七星" in r["content"]]
        self.assertTrue(rows, "turn 1 did not write the fact to memory")
        self.assertTrue(any(r["type"] == "semantic" for r in rows))

        # turn 2 runs in a DIFFERENT session: only recall can carry the fact
        s2 = self.sessions.create(title="turn2")
        loop.run(s2["session_id"], "我的代号是什么？", self.emit)

        self.assertEqual(len(provider.seen), 2)
        turn2_messages = provider.seen[1]
        system_prompt = turn2_messages[0].content
        self.assertEqual(turn2_messages[0].role, "system")
        self.assertIn("北斗七星", system_prompt)
        self.assertIn("【相关记忆】", system_prompt)
        # and it is inside the recall block, not just anywhere
        recall_block = system_prompt.split("【相关记忆】", 1)[1]
        self.assertIn("北斗七星", recall_block)

    def test_manual_memory_gets_highest_importance(self):
        mem_id = self.memory.put(
            "semantic", "用户偏好的代码风格是严格类型", source="user", importance=1.0
        )
        row = self.memory.get(mem_id)
        self.assertEqual(row["importance"], 1.0)
        auto_id = self.memory.put("semantic", "自动抽取的一条普通事实")
        self.assertGreater(
            row["importance"], self.memory.get(auto_id)["importance"]
        )

    def test_recall_respects_topk_and_budget(self):
        for i in range(20):
            self.memory.put("semantic", f"第 {i} 条与月球漫步相关的事实记录")
        items = retrieval.recall(self.memory, "月球漫步", limit=8, budget_chars=200)
        self.assertLessEqual(len(items), 8)
        total = sum(len(i["summary"] or i["content"]) for i in items)
        self.assertLessEqual(total, 250)

    def test_secrets_never_stored(self):
        provider = RecordingProvider(
            [AssistantTurn(content="好的，已记录 api_key=*** 请勿泄露。")]
        )
        loop = self.make_loop(provider)
        s = self.sessions.create()
        secret = "".join(["api_key", "=sk-", "live-abc1234567890"])
        loop.run(s["session_id"], "请记住：" + secret, self.emit)
        for row in self.memory.all_rows():
            self.assertNotIn(secret, row["content"])


if __name__ == "__main__":
    unittest.main()
