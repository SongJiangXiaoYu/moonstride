"""MCP client bridge + lifecycle hooks — real subprocesses, no stubs.

The MCP tests run a genuine child process speaking newline-delimited JSON-RPC
2.0 (initialize -> tools/list -> tools/call) and verify schema bridging,
argument passthrough, crash-restart-once behaviour and honest failure. The
hook tests verify real shell execution, tool-result annotation, failure
handling and sensitive-output filtering.
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.hooks import HookRunner, format_tool_note
from moonstride.llm.base import AssistantTurn, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.base import ToolContext, ToolDisabled, ToolError
from moonstride.tools.registry import ToolsRegistry

FAKE_MCP_SERVER = r'''
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        msg = json.loads(line)
    except ValueError:
        continue
    rid = msg.get("id")
    if rid is None:
        continue  # notifications need no reply
    method = msg.get("method")
    if method == "initialize":
        result = {"protocolVersion": "2024-11-05", "capabilities": {},
                  "serverInfo": {"name": "fake-echo", "version": "0"}}
    elif method == "tools/list":
        result = {"tools": [{"name": "echo", "description": "echo the message",
                             "inputSchema": {"type": "object",
                                             "properties": {"message": {"type": "string"}}}}]}
    elif method == "tools/call":
        args = (msg.get("params") or {}).get("arguments") or {}
        result = {"content": [{"type": "text", "text": "echo:" + str(args.get("message", ""))}]}
    else:
        result = {}
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": rid, "result": result}) + "\n")
    sys.stdout.flush()
'''


class CallProvider(Provider):
    id = "call-provider"

    def __init__(self, calls):
        self.calls = list(calls)

    def chat(self, messages, tools=None, on_delta=None):
        if self.calls:
            return self.calls.pop(0)
        return AssistantTurn(content="done")


class McpHooksTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        self.memory = MemoryStore(self.config.memory_db_path)
        self.addCleanup(self.memory.close)
        self.registry = ToolsRegistry(self.config, self.memory)
        self.addCleanup(self.registry.mcp.shutdown)
        self.server_script = Path(self.tmp.name) / "fake_mcp_server.py"
        self.server_script.write_text(FAKE_MCP_SERVER, encoding="utf-8")

    def ctx(self) -> ToolContext:
        return ToolContext(
            workspace=self.config.workspace_dir,
            memory=self.memory,
            config=self.config,
        )

    def configure_echo_server(self, enabled: bool = True):
        self.config.set_patch(
            {
                "mcp": {
                    "servers": [
                        {
                            "id": "echo",
                            "name": "Echo",
                            "command": sys.executable,
                            "args": [str(self.server_script)],
                            "enabled": enabled,
                        }
                    ]
                }
            }
        )


# ----------------------------------------------------------------------
class TestMcpBridge(McpHooksTestBase):
    def test_bridged_tool_schema_and_passthrough(self):
        self.configure_echo_server()
        names = {s["function"]["name"] for s in self.registry.schemas()}
        self.assertIn("mcp__echo__echo", names)

        tool = self.registry.get("mcp__echo__echo")
        self.assertIn("[MCP echo]", tool.description)
        self.assertEqual(tool.parameters["type"], "object")

        out = tool.run(self.ctx(), {"message": "你好，世界"})
        self.assertEqual(out, "echo:你好，世界")

    def test_crash_restarts_once_and_retries(self):
        self.configure_echo_server()
        tool = self.registry.get("mcp__echo__echo")
        self.assertEqual(tool.run(self.ctx(), {"message": "a"}), "echo:a")

        self.registry.mcp._servers["echo"]._kill()  # simulate a crash
        self.assertEqual(tool.run(self.ctx(), {"message": "b"}), "echo:b")

    def test_unstartable_server_is_reported_not_faked(self):
        self.config.set_patch(
            {
                "mcp": {
                    "servers": [
                        {
                            "id": "broken",
                            "command": "definitely-not-a-command-xyz",
                            "args": [],
                            "enabled": True,
                        }
                    ]
                }
            }
        )
        tools = self.registry.mcp.bridged_tools()
        self.assertEqual(tools, [])  # no fake tools appear
        self.assertIn("broken", self.registry.mcp.last_errors)

        with self.assertRaises(ToolError):
            self.registry.mcp.call("broken", "echo", {})

    def test_disabled_server_and_tool_switch(self):
        self.configure_echo_server(enabled=False)
        names = {s["function"]["name"] for s in self.registry.schemas()}
        self.assertNotIn("mcp__echo__echo", names)
        with self.assertRaises(ToolDisabled):
            self.registry.ensure_enabled("mcp__echo__echo")

        self.configure_echo_server(enabled=True)
        self.config.set_patch(
            {
                "mcp": {
                    "servers": [
                        {
                            "id": "echo",
                            "command": sys.executable,
                            "args": [str(self.server_script)],
                            "enabled": True,
                        }
                    ]
                },
                "tools": {"mcp__echo__echo": False},
            }
        )
        names = {s["function"]["name"] for s in self.registry.schemas()}
        self.assertNotIn("mcp__echo__echo", names)

    def test_server_process_is_resident(self):
        self.configure_echo_server()
        self.registry.get("mcp__echo__echo").run(self.ctx(), {"message": "x"})
        server = self.registry.mcp._servers["echo"]
        pid_first = server._proc.pid
        self.registry.get("mcp__echo__echo").run(self.ctx(), {"message": "y"})
        self.assertEqual(server._proc.pid, pid_first)  # same long-lived process


class TestHooks(McpHooksTestBase):
    def _loop(self, provider) -> AgentLoop:
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=SessionStore(self.config.sessions_dir),
            tools=self.registry,
            policy=Policy(self.config),
            audit=AuditLog(self.config.audit_dir),
            provider=provider,
        )

    def test_on_tool_call_output_annotates_tool_result(self):
        self.config.set_patch({"hooks": {"on_tool_call": ["echo hook-note"]}})
        provider = CallProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "list_dir", {"path": "."})],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self._loop(provider)
        events = []
        session = loop.sessions.create()["session_id"]
        loop.run(session, "列一下目录", lambda k, d=None: events.append((k, d)))
        tool_ends = [d for k, d in events if k == "tool_call_end"]
        self.assertTrue(tool_ends[0]["ok"])
        self.assertIn("【钩子附注】", tool_ends[0]["result_preview"])
        self.assertIn("hook-note", tool_ends[0]["result_preview"])

    def test_turn_start_and_end_hooks_execute(self):
        marker_start = Path(self.config.workspace_dir) / "start.txt"
        marker_end = Path(self.config.workspace_dir) / "end.txt"
        self.config.set_patch(
            {
                "hooks": {
                    "on_turn_start": [f'echo start> "{marker_start}"'],
                    "on_turn_end": [f'echo end> "{marker_end}"'],
                    "on_tool_call": [],
                }
            }
        )
        provider = CallProvider([AssistantTurn(content="好。")])
        loop = self._loop(provider)
        session = loop.sessions.create()["session_id"]
        loop.run(session, "你好", lambda k, d=None: None)
        self.assertTrue(marker_start.exists(), "on_turn_start 钩子没有真实执行")
        self.assertTrue(marker_end.exists(), "on_turn_end 钩子没有真实执行")

    def test_failing_hook_reports_status_but_never_blocks(self):
        self.config.set_patch({"hooks": {"on_tool_call": ["exit 7"]}})
        provider = CallProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "list_dir", {"path": "."})],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self._loop(provider)
        events = []
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "列目录", lambda k, d=None: events.append((k, d)))
        self.assertEqual(result.status, "done")
        statuses = [d["text"] for k, d in events if k == "status"]
        self.assertTrue(any("钩子执行失败" in s for s in statuses), statuses)
        tool_ends = [d for k, d in events if k == "tool_call_end"]
        self.assertTrue(tool_ends[0]["ok"])  # the tool itself still ran

    def test_hook_output_passes_sensitive_filter(self):
        self.config.set_patch({"hooks": {"on_tool_call": ["echo password: hunter2-secret"]}})
        provider = CallProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", "list_dir", {"path": "."})],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self._loop(provider)
        events = []
        session = loop.sessions.create()["session_id"]
        loop.run(session, "列目录", lambda k, d=None: events.append((k, d)))
        tool_ends = [d for k, d in events if k == "tool_call_end"]
        self.assertNotIn("hunter2-secret", tool_ends[0]["result_preview"])
        self.assertIn("[已过滤敏感内容]", tool_ends[0]["result_preview"])

    def test_hook_runner_timeout_is_captured(self):
        import moonstride.hooks as hooks_mod

        old_timeout = hooks_mod.HOOK_TIMEOUT_S
        hooks_mod.HOOK_TIMEOUT_S = 2
        self.addCleanup(lambda: setattr(hooks_mod, "HOOK_TIMEOUT_S", old_timeout))
        runner = HookRunner(self.config, self.config.workspace_dir)
        slow = f'"{sys.executable}" -c "import time; time.sleep(8)"'
        self.config.set_patch({"hooks": {"on_turn_start": [slow]}})
        records = runner.run("on_turn_start", {})
        self.assertEqual(len(records), 1)
        self.assertFalse(records[0]["ok"])
        self.assertIn("timeout", records[0]["error"])

    def test_format_tool_note(self):
        self.assertEqual(format_tool_note([]), "")
        self.assertEqual(
            format_tool_note([{"ok": True, "stdout": "note-a"}]),
            "\n\n【钩子附注】\nnote-a",
        )
        self.assertEqual(format_tool_note([{"ok": False, "stdout": "x"}]), "")


if __name__ == "__main__":
    unittest.main()
