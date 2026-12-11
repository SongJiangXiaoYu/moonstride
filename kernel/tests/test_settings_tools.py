"""MiniMax Code settings parity: real backends for every setting.

Covers web_fetch (real HTTP), the patch tool, the git worktree toolset, the
code_review tool (LLM path + honest degradation) and the tools master switch
(both directions: schema filtering and -32010 tool disabled on invocation).
"""

import json
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.base import TOOL_DISABLED, ToolContext, ToolDisabled, ToolError
from moonstride.tools.registry import ToolsRegistry

LONG_BODY = "长文本内容用于截断测试。" * 800  # > 4000 chars


class _Handler(BaseHTTPRequestHandler):
    seen_user_agents: list = []

    def do_GET(self):  # noqa: N802
        _Handler.seen_user_agents.append(self.headers.get("User-Agent"))
        if self.path == "/slow":
            import time

            time.sleep(3)
            body = "<html><body><p>slow</p></body></html>"
        elif self.path == "/long":
            body = f"<html><body><p>{LONG_BODY}</p></body></html>"
        elif self.path == "/secret":
            body = "<html><body><p>password: hunter2-secret</p></body></html>"
        else:
            body = (
                "<html><head><style>p{color:red}</style>"
                "<script>var x = '<b>nope</b>';</script></head>"
                "<body><h1>标题</h1><p>正文：发布日期为 6 月 1 日。</p></body></html>"
            )
        data = body.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):  # silence
        pass


def git(args: list[str], cwd: str) -> str:
    proc = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60
    )
    assert proc.returncode == 0, proc.stderr
    return proc.stdout


class ToolsTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        self.memory = MemoryStore(self.config.memory_db_path)
        self.addCleanup(self.memory.close)
        self.registry = ToolsRegistry(self.config, self.memory)

    def ctx(self, provider=None) -> ToolContext:
        return ToolContext(
            workspace=self.config.workspace_dir,
            memory=self.memory,
            config=self.config,
            provider=provider,
        )


# ----------------------------------------------------------------------
class TestWebFetch(ToolsTestBase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def url(self, path="") -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def test_fetch_extracts_text_and_strips_html(self):
        out = self.registry.get("web_fetch").run(self.ctx(), {"url": self.url()})
        self.assertIn("发布日期为 6 月 1 日。", out)
        self.assertNotIn("<p>", out)
        self.assertNotIn("<script", out)
        self.assertNotIn("nope", out)  # script body removed
        self.assertTrue(out.startswith("[200]"))

    def test_user_agent_and_timeout_follow_config(self):
        _Handler.seen_user_agents.clear()
        self.config.set_patch({"browser": {"user_agent": "Moonstride-Test/9.9"}})
        self.registry.get("web_fetch").run(self.ctx(), {"url": self.url()})
        self.assertIn("Moonstride-Test/9.9", _Handler.seen_user_agents)

        self.config.set_patch({"browser": {"timeout_s": 1, "user_agent": "x"}})
        with self.assertRaises(ToolError) as cm:
            self.registry.get("web_fetch").run(self.ctx(), {"url": self.url("/slow")})
        self.assertIn("timed out", str(cm.exception).lower())
        self.assertEqual(cm.exception.kind, "retryable")

    def test_result_truncated_to_4000_chars(self):
        out = self.registry.get("web_fetch").run(self.ctx(), {"url": self.url("/long")})
        text = out.split("\n", 1)[1]
        self.assertLessEqual(len(text), 4000)
        self.assertGreater(len(text), 3500)

    def test_sensitive_lines_filtered(self):
        out = self.registry.get("web_fetch").run(self.ctx(), {"url": self.url("/secret")})
        self.assertNotIn("hunter2-secret", out)
        self.assertIn("[已过滤敏感内容]", out)

    def test_non_http_rejected(self):
        with self.assertRaises(ToolError):
            self.registry.get("web_fetch").run(self.ctx(), {"url": "file:///etc/passwd"})


class TestPatchTool(ToolsTestBase):
    def test_patch_replaces_exact_string(self):
        self.registry.get("write_file").run(
            self.ctx(), {"path": "a.txt", "content": "hello world\nhello again"}
        )
        out = self.registry.get("patch").run(
            self.ctx(),
            {"path": "a.txt", "old_string": "hello world", "new_string": "你好世界"},
        )
        self.assertIn("replaced 1", out)
        text = (self.config.workspace_dir / "a.txt").read_text(encoding="utf-8")
        self.assertEqual(text, "你好世界\nhello again")

    def test_patch_requires_unique_match(self):
        self.registry.get("write_file").run(
            self.ctx(), {"path": "b.txt", "content": "dup dup"}
        )
        with self.assertRaises(ToolError):
            self.registry.get("patch").run(
                self.ctx(), {"path": "b.txt", "old_string": "dup", "new_string": "x"}
            )
        out = self.registry.get("patch").run(
            self.ctx(),
            {"path": "b.txt", "old_string": "dup", "new_string": "x", "replace_all": True},
        )
        self.assertIn("replaced 2", out)


class TestWorktreeTools(ToolsTestBase):
    def setUp(self):
        super().setUp()
        self.repo = Path(self.tmp.name) / "repo"
        self.repo.mkdir()
        git(["init"], str(self.repo))
        git(["config", "user.email", "t@example.com"], str(self.repo))
        git(["config", "user.name", "tester"], str(self.repo))
        (self.repo / "README.md").write_text("hello\n", encoding="utf-8")
        git(["add", "."], str(self.repo))
        git(["commit", "-m", "init"], str(self.repo))
        self.config.set_patch({"worktree": {"base_dir": str(self.repo)}})

    def test_worktree_lifecycle(self):
        listed = json.loads(
            self.registry.get("worktree_list").run(self.ctx(), {})
        )
        self.assertEqual(listed["count"], 1)
        self.assertIn("worktrees", listed)

        created = json.loads(
            self.registry.get("worktree_create").run(self.ctx(), {"name": "feat-x"})
        )
        self.assertTrue(created["ok"])
        self.assertTrue(Path(created["path"]).exists())
        self.assertEqual(created["branch"], "feat-x")

        listed = json.loads(self.registry.get("worktree_list").run(self.ctx(), {}))
        self.assertEqual(listed["count"], 2)

        removed = json.loads(
            self.registry.get("worktree_remove").run(self.ctx(), {"name": "feat-x"})
        )
        self.assertTrue(removed["ok"])
        listed = json.loads(self.registry.get("worktree_list").run(self.ctx(), {}))
        self.assertEqual(listed["count"], 1)

    def test_non_git_directory_reports_honestly(self):
        plain = Path(self.tmp.name) / "plain"
        plain.mkdir()
        self.config.set_patch({"worktree": {"base_dir": str(plain)}})
        with self.assertRaises(ToolError) as cm:
            self.registry.get("worktree_list").run(self.ctx(), {})
        self.assertIn("not a git repository", str(cm.exception))

    def test_bad_worktree_name_rejected(self):
        with self.assertRaises(ToolError):
            self.registry.get("worktree_create").run(self.ctx(), {"name": "../evil"})


class TestCodeReviewTool(ToolsTestBase):
    class FakeProvider(Provider):
        id = "fake-llm"

        def __init__(self):
            self.seen: list[list[ChatMessage]] = []

        def chat(self, messages, tools=None, on_delta=None):
            self.seen.append(list(messages))
            return AssistantTurn(content="审查结论：无阻塞问题，建议补测试。")

    def setUp(self):
        super().setUp()
        self.repo = self.config.workspace_dir
        git(["init"], str(self.repo))
        git(["config", "user.email", "t@example.com"], str(self.repo))
        git(["config", "user.name", "tester"], str(self.repo))
        (self.repo / "app.py").write_text("print('v1')\n", encoding="utf-8")
        git(["add", "."], str(self.repo))
        git(["commit", "-m", "init"], str(self.repo))
        # one staged + one unstaged change
        (self.repo / "app.py").write_text("print('v2')\n# staged line\n", encoding="utf-8")
        git(["add", "app.py"], str(self.repo))
        (self.repo / "app.py").write_text("print('v3')\n# staged line\n", encoding="utf-8")
        (self.repo / "new.py").write_text("x = 1\n", encoding="utf-8")
        git(["add", "-N", "new.py"], str(self.repo))  # show new.py in git diff

    def test_llm_review_uses_diff_and_checklist(self):
        provider = self.FakeProvider()
        self.config.set_patch(
            {"code_review": {"enabled": True, "checklist": "检查空指针"}}
        )
        out = self.registry.get("code_review").run(self.ctx(provider), {})
        data = json.loads(out)
        self.assertIn("无阻塞问题", data["review"])
        self.assertGreaterEqual(data["stats"]["files_changed"], 2)
        prompt = "\n".join(m.content for m in provider.seen[0])
        self.assertIn("检查空指针", prompt)
        self.assertIn("+print('v2')", prompt)  # staged diff content reached the model
        self.assertIn("app.py", prompt)

    def test_degrades_to_diff_stats_without_model(self):
        out = self.registry.get("code_review").run(self.ctx(provider=None), {})
        data = json.loads(out)
        self.assertIn("降级", data["review"])
        self.assertGreaterEqual(data["stats"]["insertions"], 1)
        self.assertGreaterEqual(data["stats"]["deletions"], 1)

    def test_no_changes_reports_clean(self):
        git(["reset", "--hard", "HEAD"], str(self.repo))
        (self.repo / "new.py").unlink(missing_ok=True)
        out = json.loads(self.registry.get("code_review").run(self.ctx(), {}))
        self.assertIn("没有需要审查的改动", out["review"])


class TestToolsToggle(ToolsTestBase):
    class CallProvider(Provider):
        id = "call-recorder"

        def __init__(self, calls):
            self.calls = list(calls)
            self.seen_tools = []

        def chat(self, messages, tools=None, on_delta=None):
            self.seen_tools.append(tools or [])
            if self.calls:
                return self.calls.pop(0)
            return AssistantTurn(content="done")

    def test_disabled_tool_out_of_schema_and_rejected(self):
        self.config.set_patch({"tools": {"read_file": False}})
        names = {
            s["function"]["name"] for s in self.registry.schemas()
        }
        self.assertNotIn("read_file", names)
        self.assertIn("write_file", names)

        with self.assertRaises(ToolDisabled) as cm:
            self.registry.ensure_enabled("read_file")
        self.assertEqual(cm.exception.code, TOOL_DISABLED)
        self.assertEqual(str(cm.exception), "tool disabled")

        # re-enable -> back in the schema list
        self.config.set_patch({"tools": {"read_file": True}})
        names = {s["function"]["name"] for s in self.registry.schemas()}
        self.assertIn("read_file", names)
        self.registry.ensure_enabled("read_file")

    def test_loop_rejects_disabled_tool_call(self):
        self.config.set_patch({"tools": {"read_file": False}})
        provider = self.CallProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "read_file", {"path": "notes.md"})],
                ),
                AssistantTurn(content="已跳过。"),
            ]
        )
        loop = AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=SessionStore(self.config.sessions_dir),
            tools=self.registry,
            policy=Policy(self.config),
            audit=AuditLog(self.config.audit_dir),
            provider=provider,
        )
        events = []
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "读一下 notes.md", lambda k, d=None: events.append((k, d)))
        self.assertEqual(result.status, "done")
        tool_ends = [d for k, d in events if k == "tool_call_end"]
        self.assertFalse(tool_ends[0]["ok"])
        self.assertIn("tool disabled", tool_ends[0]["result_preview"])
        self.assertIn(str(TOOL_DISABLED), tool_ends[0]["result_preview"])
        # the disabled tool was never offered to the model
        offered = {
            s["function"]["name"] for s in provider.seen_tools[0]
        }
        self.assertNotIn("read_file", offered)

    def test_alias_run_command_toggles_run_shell(self):
        self.config.set_patch({"tools": {"run_command": False}})
        with self.assertRaises(ToolDisabled):
            self.registry.ensure_enabled("run_shell")
        self.config.set_patch({"tools": {"run_shell": True, "run_command": True}})
        self.registry.ensure_enabled("run_shell")

    def test_browser_gate_controls_web_fetch(self):
        self.config.set_patch({"browser": {"tool_enabled": False}})
        with self.assertRaises(ToolDisabled):
            self.registry.ensure_enabled("web_fetch")
        self.config.set_patch({"browser": {"tool_enabled": True}})
        self.registry.ensure_enabled("web_fetch")

    def test_code_review_gate(self):
        self.config.set_patch({"code_review": {"enabled": False}})
        with self.assertRaises(ToolDisabled):
            self.registry.ensure_enabled("code_review")
        self.config.set_patch({"code_review": {"enabled": True}})
        self.registry.ensure_enabled("code_review")


if __name__ == "__main__":
    unittest.main()
