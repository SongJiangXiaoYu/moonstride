"""Agent loop test with the deterministic mock provider."""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.registry import ToolsRegistry
from moonstride.trace import Trace


class TestAgentLoop(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Config(base_dir=self.tmp.name)
        self.memory = MemoryStore(self.config.memory_db_path)
        self.sessions = SessionStore(self.config.sessions_dir)
        self.tools = ToolsRegistry(self.config, self.memory)
        self.policy = Policy(self.config)
        self.audit = AuditLog(self.config.audit_dir)
        # fixture the mock provider's read_file target
        (self.config.workspace_dir / "notes.md").write_text(
            "Project Moonstride notes: the launch date is June 1.", encoding="utf-8"
        )
        self.events = []

    def tearDown(self):
        self.memory.close()
        self.tmp.cleanup()

    def _emit(self, kind, data=None):
        self.events.append((kind, dict(data or {})))

    def test_mock_tool_call_then_final_answer(self):
        loop = AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
        )
        session = self.sessions.create(title="t")
        result = loop.run(
            session["session_id"],
            "Please read notes.md and summarize it, thanks!",
            self._emit,
        )

        self.assertEqual(result.status, "done")
        self.assertTrue(result.turn_id.startswith("turn-"))
        self.assertIn("input_tokens", result.usage)
        self.assertIn("output_tokens", result.usage)
        self.assertIsInstance(result.cost_usd, float)

        kinds = [k for k, _ in self.events]
        # strict ordering: turn_start -> tool_call_start -> tool_call_end
        #                  -> assistant_message -> turn_end
        expected = ["turn_start", "tool_call_start", "tool_call_end",
                    "assistant_message", "turn_end"]
        positions = [kinds.index(k) for k in expected]
        self.assertEqual(positions, sorted(positions), f"event order wrong: {kinds}")

        # the tool really executed: read_file returned the file contents
        tool_ends = [d for k, d in self.events if k == "tool_call_end"]
        self.assertEqual(len(tool_ends), 1)
        self.assertTrue(tool_ends[0]["ok"])
        self.assertIn("launch date is June 1", tool_ends[0]["result_preview"])

        tool_starts = [d for k, d in self.events if k == "tool_call_start"]
        self.assertEqual(tool_starts[0]["tool"], "read_file")

        # deltas were streamed and the final message matches
        deltas = [d for k, d in self.events if k == "assistant_delta"]
        self.assertTrue(deltas)
        finals = [d for k, d in self.events if k == "assistant_message"]
        self.assertEqual(len(finals), 1)
        self.assertTrue(finals[0]["text"])

        # conversation persisted for session/history
        history = self.sessions.history(session["session_id"])
        roles = [m["role"] for m in history]
        self.assertIn("user", roles)
        self.assertIn("tool", roles)
        self.assertIn("assistant", roles)

    def test_unknown_tool_is_classified_error(self):
        loop = AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
        )
        result, ok = loop._execute_tool(
            type("C", (), {"id": "x", "name": "no_such_tool", "arguments": {}})(),
            self.sessions.create()["session_id"],
            self._emit,
            Trace(self.config.traces_dir, "s-test00000001"),
        )
        self.assertFalse(ok)
        self.assertIn("tool_error", result)


if __name__ == "__main__":
    unittest.main()
