"""Memory store, retrieval ranking, forget and consolidation tests."""

import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.memory import consolidate, retrieval
from moonstride.memory.filter import reset_seen, worth_remembering
from moonstride.memory.store import MemoryStore


class MemoryTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = MemoryStore(Path(self.tmp.name) / "memory.db")
        reset_seen()

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()


class TestMemoryStore(MemoryTestBase):
    def test_put_and_get(self):
        mem_id = self.store.put(
            "semantic",
            "The project codename is Moonstride.",
            summary="project codename",
            source="test",
            confidence=0.9,
        )
        row = self.store.get(mem_id)
        self.assertIsNotNone(row)
        self.assertEqual(row["type"], "semantic")
        self.assertEqual(row["content"], "The project codename is Moonstride.")
        self.assertEqual(self.store.count(), 1)

    def test_invalid_type_rejected(self):
        with self.assertRaises(ValueError):
            self.store.put("bogus", "x")

    def test_retrieval_ranking_fresh_high_confidence_wins(self):
        fresh_id = self.store.put(
            "semantic",
            "The quantum computing lab meeting happens every Monday at 10am.",
            summary="quantum computing lab meeting schedule",
            confidence=0.95,
        )
        stale_created = (
            dt.datetime.now() - dt.timedelta(days=90)
        ).isoformat(timespec="seconds")
        stale_id = self.store.put(
            "semantic",
            "Old quantum computing scribbles, long outdated and wrong.",
            summary="quantum computing old scribbles",
            confidence=0.2,
            created_at=stale_created,
        )
        items = retrieval.search(self.store, "quantum computing", limit=5)
        self.assertGreaterEqual(len(items), 2)
        self.assertEqual(items[0]["id"], fresh_id)
        self.assertEqual(items[1]["id"], stale_id)
        self.assertGreater(items[0]["score"], items[1]["score"])

    def test_search_bumps_access(self):
        mem_id = self.store.put("semantic", "the launch date is June 1", confidence=1.0)
        retrieval.search(self.store, "launch date", limit=5)
        row = self.store.get(mem_id)
        self.assertGreaterEqual(row["access_count"], 1)
        self.assertIsNotNone(row["last_access"])

    def test_forget(self):
        mem_id = self.store.put("working", "temporary scratch note to forget")
        self.assertTrue(self.store.forget(mem_id))
        self.assertFalse(self.store.forget(mem_id))
        self.assertIsNone(self.store.get(mem_id))
        self.assertEqual(self.store.count(), 0)

    def test_consolidate_dedupes_and_promotes(self):
        a = self.store.put("episodic", "User prefers dark mode in all apps", summary="dark mode")
        b = self.store.put("episodic", "user prefers  dark mode in all apps.")
        self.assertEqual(self.store.count(), 2)

        stats = consolidate.consolidate(self.store)
        self.assertEqual(stats["deduped"], 1)
        self.assertEqual(self.store.count(), 1)
        self.assertIsNotNone(self.store.get(a))
        self.assertIsNone(self.store.get(b))

        # promote: episodic accessed >= 5 times becomes a semantic copy
        for _ in range(5):
            self.store.bump_access([a])
        stats = consolidate.consolidate(self.store)
        self.assertEqual(stats["promoted"], 1)
        types = sorted(r["type"] for r in self.store.all_rows())
        self.assertEqual(types, ["episodic", "semantic"])
        episodic = self.store.get(a)
        self.assertTrue(episodic["metadata"].get("promoted"))

        # second run must not promote again
        stats = consolidate.consolidate(self.store)
        self.assertEqual(stats["promoted"], 0)

    def test_filter_heuristics_and_dedupe(self):
        self.assertTrue(worth_remembering("请记住：我的名字是张三"))
        self.assertTrue(worth_remembering("remember that the API key rotates monthly"))
        self.assertTrue(worth_remembering("用户希望所有内核输出都使用简体中文进行交流。"))
        self.assertFalse(worth_remembering("ok"))
        self.assertFalse(worth_remembering("ok"))  # duplicate hash skipped

    def test_like_fallback_handles_fts_syntax(self):
        mem_id = self.store.put("episodic", "special marker value 12345")
        # 'NEAR(' is invalid FTS5 syntax -> must fall back to LIKE, not crash
        items = retrieval.search(self.store, "NEAR(", limit=5)
        self.assertIsInstance(items, list)
        items = retrieval.search(self.store, "marker value 12345", limit=5)
        self.assertTrue(any(i["id"] == mem_id for i in items))


if __name__ == "__main__":
    unittest.main()
