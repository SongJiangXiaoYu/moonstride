"""第二批设置真实后端：PTC 并行、索引、shell、ask_user_policy、
auto_cleanup、通知 webhook、config 往返（含仅存取字段）。
"""

import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.cleanup import AutoCleanup
from moonstride.config import Config
from moonstride.llm.base import AssistantTurn, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.rpc import Kernel, RpcError
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.base import Tool, ToolContext
from moonstride.tools.registry import ToolsRegistry


class ScriptedProvider(Provider):
    id = "scripted"

    def __init__(self, turns):
        self.turns = list(turns)
        self.seen = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="完毕。")
        return self.turns.pop(0)


class SettingsGeneralBase(unittest.TestCase):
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

    def ctx(self, provider=None) -> ToolContext:
        return ToolContext(
            workspace=self.config.workspace_dir,
            memory=self.memory,
            config=self.config,
            provider=provider,
        )

    def make_loop(self, provider, wait_approval=None, **kwargs) -> AgentLoop:
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=SessionStore(self.config.sessions_dir),
            tools=self.registry,
            policy=Policy(self.config),
            audit=AuditLog(self.config.audit_dir),
            wait_approval=wait_approval,
            provider=provider,
            **kwargs,
        )


# ----------------------------------------------------------------------
class TestConfigRoundTrip(SettingsGeneralBase):
    def test_new_settings_fields_round_trip(self):
        kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(kernel.memory.close)
        patch = {
            "general": {
                "tray": False,
                "autostart": True,
                "keep_awake": True,
                "early_access": True,
                "ptc": True,
                "indexing": False,
            },
            "notifications": {
                "desktop": False,
                "subtask_progress": False,
                "webhook_url": "http://127.0.0.1:9/hook",
            },
            "advisor": {"enabled": True, "model": "deepseek-chat", "interval_steps": 3},
            "failover": {
                "enabled": True,
                "backup_provider": "openai",
                "backup_model": "gpt-4o-mini",
            },
            "ask_user_policy": {"mode": "auto"},
            "followup_mode": "steer",
            "memory_model": "deepseek-chat",
            "agents": {"coordinator": True},
            "shell": "powershell",
            "auto_cleanup": {"backups_days": 3, "cache_days": 2, "screenshots_max_mb": 5},
            "shortcuts": {"toggle-steer": "Ctrl+J"},
            "ssh_hosts": [{"host": "example.com", "user": "me"}],
        }
        kernel.handle("config/set", {"patch": patch})
        got = kernel.handle("config/get", {})["config"]
        for key, value in patch.items():
            self.assertEqual(got[key], value, key)

    def test_defaults_present(self):
        kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(kernel.memory.close)
        got = kernel.handle("config/get", {})["config"]
        for key in (
            "general",
            "notifications",
            "advisor",
            "failover",
            "ask_user_policy",
            "followup_mode",
            "memory_model",
            "shell",
            "auto_cleanup",
            "shortcuts",
            "ssh_hosts",
        ):
            self.assertIn(key, got, key)
        self.assertIn("coordinator", got["agents"])
        self.assertIn("ptc", got["general"])
        self.assertIn("indexing", got["general"])


class TestPtcParallelTools(SettingsGeneralBase):
    def _slow_tool(self, name: str, seconds: float, finish_order: list):
        def run(ctx, args):
            time.sleep(seconds)
            finish_order.append(name)
            return f"{name} done"

        return Tool(
            name=name,
            description=f"sleep {seconds}",
            parameters={"type": "object", "properties": {}},
            run=run,
        )

    def _run_with(self, ptc: bool, sleep_a: float = 0.6, sleep_b: float = 0.6):
        finish_order: list = []
        self.registry._tools["slow_a"] = self._slow_tool("slow_a", sleep_a, finish_order)
        self.registry._tools["slow_b"] = self._slow_tool("slow_b", sleep_b, finish_order)
        self.config.set_patch({"general": {"ptc": ptc}})
        provider = ScriptedProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[
                        ToolCall("c1", "slow_a", {}),
                        ToolCall("c2", "slow_b", {}),
                    ],
                ),
                AssistantTurn(content="完成。"),
            ]
        )
        loop = self.make_loop(provider, wait_approval=lambda cid: True)
        session = loop.sessions.create()["session_id"]
        started = time.monotonic()
        result = loop.run(session, "跑两个慢工具", self.emit)
        elapsed = time.monotonic() - started
        self.assertEqual(result.status, "done")
        # tool result messages must stay in call order regardless of finish order
        tool_roles = [
            m.name for m in provider.seen[-1] if m.role == "tool"
        ]
        return elapsed, finish_order, tool_roles

    def test_ptc_runs_in_parallel_and_merges_by_call_order(self):
        parallel_elapsed, _, parallel_roles = self._run_with(ptc=True)
        serial_elapsed, _, serial_roles = self._run_with(ptc=False)
        self.assertLess(
            parallel_elapsed, serial_elapsed * 0.75,
            f"parallel={parallel_elapsed:.2f} serial={serial_elapsed:.2f}",
        )
        self.assertEqual(parallel_roles, ["slow_a", "slow_b"])  # 归并按 call 顺序
        self.assertEqual(serial_roles, ["slow_a", "slow_b"])

    def test_completion_order_does_not_affect_merge(self):
        # slow_b 先完成、slow_a 后完成，但工具结果仍按 call 顺序归并
        _, finish_order, tool_roles = self._run_with(
            ptc=True, sleep_a=0.5, sleep_b=0.05
        )
        self.assertEqual(finish_order, ["slow_b", "slow_a"])
        self.assertEqual(tool_roles, ["slow_a", "slow_b"])


class TestIndexingSearch(SettingsGeneralBase):
    def test_index_build_search_and_mtime_invalidation(self):
        ws = self.config.workspace_dir
        (ws / "a.txt").write_text("量子计算例会在周一上午召开\n", encoding="utf-8")
        (ws / "b.txt").write_text("发布流程要求先跑测试\n", encoding="utf-8")
        self.config.set_patch({"general": {"indexing": True}})

        out = self.registry.get("search").run(self.ctx(), {"query": "量子计算例会"})
        self.assertIn("[search:index]", out)
        self.assertIn("a.txt:1", out)
        self.assertTrue((self.config.base_dir / "cache" / "index.json").exists())

        # 修改文件（mtime 变化）-> 索引失效重建
        time.sleep(0.01)
        (ws / "a.txt").write_text("全新主题：极地考察计划\n", encoding="utf-8")
        os.utime(ws / "a.txt", (time.time() + 5, time.time() + 5))
        out = self.registry.get("search").run(self.ctx(), {"query": "极地考察"})
        self.assertIn("a.txt:1", out)
        # 旧内容的独有词不再命中（索引确实按 mtime 失效重建）
        out = self.registry.get("search").run(self.ctx(), {"query": "周一上午召开"})
        self.assertNotIn("a.txt", out)

    def test_indexing_off_uses_live_scan(self):
        ws = self.config.workspace_dir
        (ws / "c.txt").write_text("深海探测预算评审\n", encoding="utf-8")
        self.config.set_patch({"general": {"indexing": False}})
        out = self.registry.get("search").run(self.ctx(), {"query": "深海探测"})
        self.assertIn("[search:scan]", out)
        self.assertIn("c.txt:1", out)


class TestShellConfig(SettingsGeneralBase):
    def test_shell_switches_interpreter(self):
        cases = [
            ("cmd", "echo %OS%", "Windows_NT"),
            ("powershell", "echo $env:OS", "Windows_NT"),
        ]
        for shell, command, expect in cases:
            self.config.set_patch({"shell": shell})
            out = self.registry.get("run_shell").run(self.ctx(), {"command": command})
            self.assertIn(expect, out, shell)

        if shutil.which("bash"):
            self.config.set_patch({"shell": "git-bash"})
            out = self.registry.get("run_shell").run(
                self.ctx(), {"command": 'echo "$OS"'}
            )
            self.assertIn("Windows_NT", out)
            out = self.registry.get("run_shell").run(
                self.ctx(), {"command": "echo %OS%"}
            )
            self.assertNotIn("Windows_NT", out)  # bash 不会展开 cmd 语法
        else:
            self.skipTest("bash not on PATH")


class TestAskUserPolicy(SettingsGeneralBase):
    def _approval_probe(self, read_only: bool):
        calls = []

        def run(ctx, args):
            calls.append(1)
            return "probe executed"

        tool = Tool(
            name="probe_ro" if read_only else "probe_rw",
            description="probe",
            parameters={"type": "object", "properties": {}},
            requires_approval=True,
            read_only=read_only,
            run=run,
        )
        self.registry._tools[tool.name] = tool
        return tool, calls

    def _run_turn(self, tool_name, mode, wait_approval=None):
        self.config.set_patch({"ask_user_policy": {"mode": mode}})
        provider = ScriptedProvider(
            [
                AssistantTurn(
                    content="",
                    tool_calls=[ToolCall("c1", tool_name, {})],
                ),
                AssistantTurn(content="好。"),
            ]
        )
        loop = self.make_loop(provider, wait_approval=wait_approval)
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "执行探针", self.emit)
        tool_ends = [d for k, d in self.events if k == "tool_call_end"]
        approvals = [d for k, d in self.events if k == "approval_request"]
        self.events.clear()
        return result, tool_ends[-1], approvals

    def test_block_mode_waits_for_approval(self):
        tool, calls = self._approval_probe(read_only=True)
        asked = []
        result, end, approvals = self._run_turn(
            tool.name, "block", wait_approval=lambda cid: asked.append(cid) or True
        )
        self.assertTrue(approvals, "block 模式必须发出审批请求")
        self.assertTrue(asked)
        self.assertTrue(end["ok"])

    def test_skip_mode_auto_denies_write_tools_with_note(self):
        _, calls = self._approval_probe(read_only=False)
        result, end, approvals = self._run_turn("probe_rw", "skip")
        self.assertFalse(approvals, "skip 模式不应阻塞审批")
        self.assertFalse(end["ok"])
        self.assertIn("已跳过审批，未执行", end["result_preview"])
        self.assertEqual(calls, [], "被跳过的工具绝不能执行")

    def test_skip_mode_passes_read_only_tools(self):
        tool, calls = self._approval_probe(read_only=True)
        result, end, approvals = self._run_turn(tool.name, "skip")
        self.assertFalse(approvals)
        self.assertTrue(end["ok"])
        self.assertEqual(calls, [1], "只读工具应放行执行")

    def test_auto_mode_blocks_writes_passes_reads(self):
        tool, calls = self._approval_probe(read_only=True)
        result, end, approvals = self._run_turn(tool.name, "auto")
        self.assertFalse(approvals)
        self.assertTrue(end["ok"])

        _, _ = self._approval_probe(read_only=False)
        asked = []
        result, end, approvals = self._run_turn(
            "probe_rw", "auto", wait_approval=lambda cid: asked.append(cid) or True
        )
        self.assertTrue(approvals, "auto 模式写入类必须阻塞审批")
        self.assertTrue(asked)


class TestAutoCleanup(SettingsGeneralBase):
    def test_cleanup_prunes_old_and_oversized_data(self):
        base = self.config.base_dir
        (base / "traces").mkdir(exist_ok=True)
        (base / "cache").mkdir(exist_ok=True)
        shots = self.config.workspace_dir / "screenshots"
        shots.mkdir(exist_ok=True)

        old = time.time() - 100 * 86400
        old_trace = base / "traces" / "old.jsonl"
        old_trace.write_text("{}\n", encoding="utf-8")
        os.utime(old_trace, (old, old))
        keep_trace = base / "traces" / "keep.jsonl"
        keep_trace.write_text("{}\n", encoding="utf-8")

        old_cache = base / "cache" / "stale.bin"
        old_cache.write_bytes(b"x" * 10)
        os.utime(old_cache, (old, old))

        old_mem = self.memory.put(
            "episodic", "很久以前的事件记忆", created_at="2020-01-01T00:00:00"
        )
        new_mem = self.memory.put("episodic", "最近的事件记忆")

        big1 = shots / "old.png"
        big2 = shots / "new.png"
        big1.write_bytes(b"1" * 4096)
        big2.write_bytes(b"2" * 4096)
        os.utime(big1, (old, old))

        self.config.set_patch(
            {
                "auto_cleanup": {
                    "backups_days": 30,
                    "cache_days": 7,
                    "screenshots_max_mb": 0.005,
                }
            }
        )
        cleanup = AutoCleanup(self.config, self.memory, self.config.workspace_dir)
        stats = cleanup.run()
        self.assertFalse(old_trace.exists())
        self.assertTrue(keep_trace.exists())
        self.assertFalse(old_cache.exists())
        self.assertIsNone(self.memory.get(old_mem))
        self.assertIsNotNone(self.memory.get(new_mem))
        self.assertFalse(big1.exists())  # oldest screenshot out
        self.assertTrue(big2.exists())
        self.assertGreaterEqual(stats["episodic_deleted"], 1)
        self.assertGreaterEqual(stats["traces_deleted"], 1)

    def test_cleanup_runs_at_most_daily(self):
        cleanup = AutoCleanup(self.config, self.memory, self.config.workspace_dir)
        first = cleanup.maybe_run()
        self.assertIsNotNone(first)
        self.assertIsNone(cleanup.maybe_run())  # same day: skipped
        self.assertIsNotNone(cleanup.maybe_run(force=True))


class TestWebhookNotifications(SettingsGeneralBase):
    def test_turn_end_posts_json_to_webhook(self):
        received: list = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                received.append(json.loads(self.rfile.read(length)))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        port = server.server_address[1]
        self.config.set_patch(
            {"notifications": {"webhook_url": f"http://127.0.0.1:{port}/hook"}}
        )

        loop = self.make_loop(ScriptedProvider([AssistantTurn(content="好。")]))
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "你好", self.emit)
        self.assertEqual(result.status, "done")

        deadline = time.monotonic() + 5
        while not received and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertTrue(received, "webhook 没有收到通知")
        payload = received[0]
        self.assertEqual(set(payload.keys()), {"kind", "session_id", "text"})
        self.assertEqual(payload["kind"], "turn_end")
        self.assertEqual(payload["session_id"], session)

    def test_webhook_failure_reports_status_but_turn_completes(self):
        self.config.set_patch(
            {"notifications": {"webhook_url": "http://127.0.0.1:1/dead"}}
        )
        loop = self.make_loop(ScriptedProvider([AssistantTurn(content="好。")]))
        session = loop.sessions.create()["session_id"]
        result = loop.run(session, "你好", self.emit)
        self.assertEqual(result.status, "done")

        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if any(
                k == "status" and "webhook" in d.get("text", "")
                for k, d in self.events
            ):
                break
            time.sleep(0.05)
        self.assertTrue(
            any(k == "status" and "webhook" in d.get("text", "") for k, d in self.events)
        )


if __name__ == "__main__":
    unittest.main()
