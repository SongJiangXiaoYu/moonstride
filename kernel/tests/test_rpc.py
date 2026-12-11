"""RPC server test: kernel subprocess, NDJSON JSON-RPC over stdio."""

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

KERNEL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KERNEL_DIR))

from moonstride.config import Config
from moonstride.llm.base import AssistantTurn, Provider, ToolCall
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory.store import MemoryStore
from moonstride.rpc import Kernel
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.tools.registry import ToolsRegistry


class ScriptedProvider(Provider):
    """Returns a fixed sequence of turns (for the approval flow test)."""

    def __init__(self, turns):
        self.turns = list(turns)

    def chat(self, messages, tools=None, on_delta=None):
        return self.turns.pop(0)


class TestApprovalConcurrency(unittest.TestCase):
    """session/prompt blocks on approval; approval/respond must still be served."""

    def test_blocking_approval_resolved_concurrently(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Config(base_dir=tmp)
            kernel = Kernel(config)
            provider = ScriptedProvider(
                [
                    AssistantTurn(
                        content="",
                        tool_calls=[
                            ToolCall("c1", "run_shell", {"command": "echo approved-run"})
                        ],
                    ),
                    AssistantTurn(content="all good"),
                ]
            )
            loop = AgentLoop(
                config=config,
                memory=kernel.memory,
                sessions=kernel.sessions,
                tools=kernel.tools,
                policy=kernel.policy,
                audit=kernel.audit,
                wait_approval=kernel.wait_approval,
                interrupt_check=kernel.check_interrupt,
                provider=provider,
            )
            session = kernel.sessions.create()
            events = []

            def emit(kind, data=None):
                events.append((kind, dict(data or {})))
                if kind == "approval_request":
                    # UI responds while the prompt thread is blocked in wait_approval
                    def respond():
                        time.sleep(0.2)
                        kernel.handle(
                            "approval/respond",
                            {"call_id": data["call_id"], "approved": True},
                        )

                    threading.Thread(target=respond, daemon=True).start()

            started = time.monotonic()
            result = loop.run(
                session["session_id"],
                "Please run the approved shell command now.",
                emit,
            )
            elapsed = time.monotonic() - started

            self.assertEqual(result.status, "done")
            self.assertLess(elapsed, 20)  # resolved by respond, not by 300s timeout
            kinds = [k for k, _ in events]
            self.assertIn("approval_request", kinds)
            self.assertIn("tool_call_end", kinds)
            tool_end = [d for k, d in events if k == "tool_call_end"][0]
            self.assertTrue(tool_end["ok"])
            self.assertIn("approved-run", tool_end["result_preview"])
            kernel.memory.close()


class TestRpcSubprocess(unittest.TestCase):
    def test_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = dict(os.environ)
            env["MOONSTRIDE_CONFIG_DIR"] = tmp
            env.setdefault("PYTHONIOENCODING", "utf-8")
            proc = subprocess.Popen(
                [sys.executable, "-m", "moonstride"],
                cwd=str(KERNEL_DIR),
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                bufsize=1,
            )
            try:
                def request(method, params, req_id):
                    proc.stdin.write(
                        json.dumps(
                            {
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "method": method,
                                "params": params,
                            },
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
                    proc.stdin.flush()
                    events = []
                    while True:
                        line = proc.stdout.readline()
                        if not line:
                            raise AssertionError("kernel closed stdout early")
                        obj = json.loads(line)
                        self.assertEqual(obj.get("jsonrpc"), "2.0")
                        if obj.get("method") == "event":
                            events.append(obj["params"])
                            continue
                        self.assertEqual(obj.get("id"), req_id)
                        return obj, events

                # 1) app/health
                health, _ = request("app/health", {}, 1)
                self.assertIn("result", health)
                h = health["result"]
                self.assertIs(h["ok"], True)
                self.assertTrue(h["kernel_version"])
                provider_ids = [p["id"] for p in h["providers"]]
                self.assertIn("mock", provider_ids)
                self.assertIn("openai", provider_ids)
                for p in h["providers"]:
                    self.assertIsInstance(p["configured"], bool)
                tool_names = [t["name"] for t in h["tools"]]
                self.assertIn("run_shell", tool_names)
                for t in h["tools"]:
                    self.assertIn("requires_approval", t)
                self.assertIsInstance(h["memory"]["count"], int)
                self.assertTrue(h["models"])
                for m in h["models"]:
                    self.assertEqual(set(m.keys()), {"provider", "id", "label"})

                # 2) session/new
                created, _ = request("session/new", {"title": "rpc test"}, 2)
                session_id = created["result"]["session_id"]
                self.assertTrue(session_id)

                # 3) session/prompt — events must arrive BEFORE the response
                prompt, events = request(
                    "session/prompt",
                    {
                        "session_id": session_id,
                        "text": "Please read notes.md and tell me the launch date.",
                    },
                    3,
                )
                res = prompt["result"]
                self.assertEqual(res["status"], "done")
                self.assertIn("turn_id", res)
                self.assertIn("input_tokens", res["usage"])
                self.assertIn("output_tokens", res["usage"])
                self.assertIsInstance(res["cost_usd"], float)
                self.assertGreater(len(events), 0)

                kinds = [e["kind"] for e in events]
                self.assertIn("turn_start", kinds)
                self.assertIn("tool_call_start", kinds)
                self.assertIn("tool_call_end", kinds)
                self.assertIn("assistant_message", kinds)
                self.assertIn("turn_end", kinds)
                self.assertLess(kinds.index("turn_start"), kinds.index("assistant_message"))
                self.assertLess(kinds.index("assistant_message"), kinds.index("turn_end"))
                for e in events:
                    self.assertIn("kind", e)
                    if e["kind"] not in ("status", "error"):
                        self.assertIn("session_id", e)

                # 4) session/history reflects the executed turn
                history, _ = request("session/history", {"session_id": session_id}, 4)
                roles = [m["role"] for m in history["result"]["messages"]]
                self.assertIn("user", roles)
                self.assertIn("assistant", roles)

                # 5) memory round trip through RPC
                put, _ = request(
                    "memory/put",
                    {"type": "semantic", "content": "the launch date is June 1", "confidence": 0.9},
                    5,
                )
                self.assertIsInstance(put["result"]["id"], int)
                found, _ = request("memory/search", {"query": "launch date"}, 6)
                self.assertTrue(found["result"]["items"])

                # 6) config get/set
                cfg, _ = request("config/get", {}, 7)
                self.assertEqual(cfg["result"]["config"]["model"]["provider"], "mock")
                patched, _ = request(
                    "config/set", {"patch": {"budget": {"max_turns": 7, "max_cost_usd": 0.5}}}, 8
                )
                self.assertEqual(patched["result"]["config"]["budget"]["max_turns"], 7)

                # 7) approval/respond on an unknown call_id is a clean no-op
                resp, _ = request("approval/respond", {"call_id": "nope", "approved": True}, 9)
                self.assertIs(resp["result"]["ok"], False)

                # 8) unknown method -> JSON-RPC error
                bad, _ = request("no/such/method", {}, 10)
                self.assertIn("error", bad)
                self.assertEqual(bad["error"]["code"], -32601)

                # 9) trace/list has the turn's trace events
                trace, _ = request("trace/list", {"session_id": session_id}, 11)
                trace_kinds = [e["kind"] for e in trace["result"]["events"]]
                self.assertIn("turn_start", trace_kinds)
                self.assertIn("turn_end", trace_kinds)
            finally:
                try:
                    proc.stdin.close()
                    proc.stdout.close()
                except Exception:
                    pass
                proc.wait(timeout=15)
                if proc.poll() is None:
                    proc.kill()


if __name__ == "__main__":
    unittest.main()
