"""Tool behaviour (fs sandboxing) and permission classification tests."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.memory.store import MemoryStore
from moonstride.security.permissions import Policy
from moonstride.tools.base import ToolContext, ToolError
from moonstride.tools.registry import ToolsRegistry


class TestTools(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Config(base_dir=self.tmp.name)
        self.memory = MemoryStore(self.config.memory_db_path)
        self.registry = ToolsRegistry(self.config, self.memory)
        self.ctx = self.registry.context()

    def tearDown(self):
        self.memory.close()
        self.tmp.cleanup()

    def _run(self, name, args):
        tool = self.registry.get(name)
        self.assertIsNotNone(tool)
        return tool.run(self.ctx, args)

    def test_fs_tools_roundtrip(self):
        out = self._run("write_file", {"path": "docs/a.txt", "content": "hello moonstride"})
        self.assertIn("wrote 16 chars", out)
        self.assertEqual(self._run("read_file", {"path": "docs/a.txt"}), "hello moonstride")

        listing = self._run("list_dir", {"path": "."})
        self.assertIn("docs", listing)

        found = self._run("search_files", {"pattern": "moonstr", "path": "."})
        self.assertIn("docs/a.txt:1:", found)

    def test_read_missing_file_is_alternative_error(self):
        with self.assertRaises(ToolError) as cm:
            self._run("read_file", {"path": "missing.txt"})
        self.assertEqual(cm.exception.kind, "needs_alternative")

    def test_path_escape_denied(self):
        with self.assertRaises(ToolError) as cm:
            self._run("read_file", {"path": "../escape.txt"})
        self.assertEqual(cm.exception.kind, "needs_escalation")
        with self.assertRaises(ToolError):
            self._run("write_file", {"path": "C:/Windows/evil.txt", "content": "x"})
        with self.assertRaises(ToolError):
            self._run("list_dir", {"path": "C:/"})

    def test_computer_tools_reserved(self):
        for name, args in (("screenshot", {}), ("type", {"text": "x"}), ("click", {"x": 1, "y": 1})):
            with self.assertRaises(ToolError) as cm:
                self._run(name, args)
            self.assertIn("not implemented in v0.1", str(cm.exception))

    def test_memory_tools(self):
        out = self._run(
            "memory_put",
            {"type": "semantic", "content": "the release train leaves at noon", "confidence": 0.8},
        )
        self.assertIn('"id"', out)
        found = self._run("memory_search", {"query": "release train", "limit": 5})
        self.assertIn("release train", found)

    def test_schemas_complete(self):
        names = {t.name for t in self.registry.list()}
        self.assertEqual(
            names,
            {
                "read_file", "write_file", "list_dir", "search_files",
                "run_shell", "memory_put", "memory_search",
                "screenshot", "type", "click",
                # MiniMax Code 设置项配套真实工具（web_fetch/worktree_*/code_review/patch）
                "patch", "web_fetch", "search",
                "worktree_list", "worktree_create", "worktree_remove",
                "code_review",
            },
        )
        for tool in self.registry.list():
            self.assertIn("type", tool.parameters)
            self.assertIn("properties", tool.parameters)
            self.assertIsInstance(tool.description, str)
            self.assertTrue(tool.description)


class TestPermissions(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Config(base_dir=self.tmp.name)
        self.policy = Policy(self.config)

    def tearDown(self):
        self.tmp.cleanup()

    def test_classification(self):
        self.assertEqual(self.policy.classify("read_file", {"path": "a.txt"}), "allow")
        self.assertEqual(self.policy.classify("list_dir", {}), "allow")
        self.assertEqual(self.policy.classify("search_files", {"pattern": "x"}), "allow")
        self.assertEqual(self.policy.classify("memory_search", {"query": "x"}), "allow")
        self.assertEqual(self.policy.classify("memory_put", {"type": "semantic", "content": "x"}), "allow")
        self.assertEqual(self.policy.classify("write_file", {"path": "a.txt"}), "allow")
        self.assertEqual(self.policy.classify("run_shell", {"command": "ls"}), "prompt")
        self.assertEqual(
            self.policy.classify("write_file", {"path": "C:/outside/evil.txt"}), "prompt"
        )
        self.assertEqual(self.policy.classify("unknown_tool", {}), "prompt")

    def test_config_overrides(self):
        self.config.set_patch({"permissions": {"run_shell": "deny", "read_file": "prompt"}})
        policy = Policy(self.config)
        self.assertEqual(policy.classify("run_shell", {"command": "ls"}), "deny")
        self.assertEqual(policy.classify("read_file", {"path": "a.txt"}), "prompt")
        # non-preset mapping: run_shell tool still declares requires_approval
        self.assertTrue(self.config.get("permissions", "run_shell") == "deny")


if __name__ == "__main__":
    unittest.main()
