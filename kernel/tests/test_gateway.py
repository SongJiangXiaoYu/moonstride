"""Gateway tests: HTTP + SSE transport (docs/rpc-protocol.md §网络传输映射).

Covers: bearer-token auth (401), /pair exchange, /rpc dispatch (incl. the
session/prompt 202-accept exception), SSE ordering with ?session_id= filtering,
CORS preflight, and the pairing-code lifecycle (6 digits, 600s TTL, single use,
env override, persistent token).
"""

import http.client
import io
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

KERNEL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KERNEL_DIR))

from moonstride.config import Config
from moonstride.gateway import HEARTBEAT_S, create_server
from moonstride.pairing import (
    PairingError,
    PairingManager,
    generate_pairing_code,
    generate_token,
)
from moonstride.rpc import Kernel

HOST = "127.0.0.1"


# ----------------------------------------------------------------------
def http_json(host, port, method, path, body=None, token=None, headers=None):
    """One JSON HTTP round trip -> (status, headers dict, parsed body or None)."""
    conn = http.client.HTTPConnection(host, port, timeout=30)
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    if token is not None:
        hdrs["Authorization"] = f"Bearer {token}"
    conn.request(method, path, body=data, headers=hdrs)
    resp = conn.getresponse()
    raw = resp.read()
    resp_headers = {k: v for k, v in resp.getheaders()}
    conn.close()
    parsed = None
    if raw:
        parsed = json.loads(raw.decode("utf-8"))
    return resp.status, resp_headers, parsed


class SSEStream:
    """Minimal SSE client over a raw socket, stateful across timeouts."""

    def __init__(self, host, port, path, token=None):
        self.sock = socket.create_connection((host, port), timeout=30)
        lines = [
            "GET " + path + " HTTP/1.1",
            "Host: " + host + ":" + str(port),
            "Accept: text/event-stream",
            "Connection: close",
        ]
        if token:
            lines.insert(2, "Authorization: Bearer " + token)
        req = "\r\n".join(lines) + "\r\n\r\n"
        self.sock.sendall(req.encode("utf-8"))
        self.file = self.sock.makefile("r", encoding="utf-8", newline="\n")
        status_line = self.file.readline()
        if "200" not in status_line:
            raise AssertionError(f"SSE connect failed: {status_line!r}")
        while True:
            line = self.file.readline()
            if line in ("\n", "\r\n", ""):
                break
        self._name = None
        self._data = None

    def read_event(self, timeout=30.0):
        """Return ("event", notification) | ("comment", text) | ("timeout", None)."""
        self.sock.settimeout(timeout)
        while True:
            try:
                line = self.file.readline()
            except (socket.timeout, TimeoutError):
                return ("timeout", None)
            if line == "":
                raise AssertionError("SSE stream closed")
            line = line.rstrip("\r\n")
            if line.startswith(":"):
                return ("comment", line[1:].strip())
            if line.startswith("event:"):
                self._name = line[6:].strip()
            elif line.startswith("data:"):
                self._data = line[5:].strip()
            elif line == "":
                if self._name is not None or self._data is not None:
                    obj = json.loads(self._data) if self._data else None
                    self._name = None
                    self._data = None
                    return ("event", obj)

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


# ----------------------------------------------------------------------
class TestPairingUnit(unittest.TestCase):
    def test_generate_pairing_code_format(self):
        code = generate_pairing_code()
        self.assertRegex(code, r"^\d{6}$")

    def test_generate_token_format(self):
        self.assertRegex(generate_token(), r"^[0-9a-f]{64}$")

    def test_token_persists_across_restarts(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Config(base_dir=tmp)
            manager = PairingManager(config)
            token = manager.token()
            self.assertRegex(token, r"^[0-9a-f]{64}$")
            data = json.loads((Path(tmp) / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(data["gateway"]["token"], token)
            # a new manager over the same config dir (i.e. a restart) keeps it
            self.assertEqual(PairingManager(Config(base_dir=tmp)).token(), token)

    def test_code_single_use_ttl_and_regenerate(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Config(base_dir=tmp)
            now = [100.0]
            manager = PairingManager(config, clock=lambda: now[0])
            code = manager.current_code()
            self.assertRegex(code, r"^\d{6}$")
            self.assertRegex(manager.redeem(code), r"^[0-9a-f]{64}$")
            with self.assertRaises(PairingError):
                manager.redeem(code)  # one-time only
            code2 = manager.current_code()  # auto-regenerates after use
            self.assertNotEqual(code2, code)
            now[0] += 601.0
            with self.assertRaises(PairingError) as exc:
                manager.redeem(code2)  # 600s TTL exceeded
            self.assertEqual(exc.exception.status, 410)
            code3 = manager.regenerate()
            self.assertRegex(manager.redeem(code3), r"^[0-9a-f]{64}$")

    def test_env_override_code(self):
        saved = os.environ.get("MOONSTRIDE_PAIRING_CODE")
        try:
            os.environ["MOONSTRIDE_PAIRING_CODE"] = "135790"
            with tempfile.TemporaryDirectory() as tmp:
                manager = PairingManager(Config(base_dir=tmp))
                self.assertEqual(manager.current_code(), "135790")
                self.assertRegex(manager.redeem("135790"), r"^[0-9a-f]{64}$")
                with self.assertRaises(PairingError):
                    manager.redeem("135790")
        finally:
            if saved is None:
                os.environ.pop("MOONSTRIDE_PAIRING_CODE", None)
            else:
                os.environ["MOONSTRIDE_PAIRING_CODE"] = saved


# ----------------------------------------------------------------------
class GatewayTestCase(unittest.TestCase):
    """Base: temp config dir, workspace/notes.md seeded, gateway on a free port."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "The launch date is June 1.\n", encoding="utf-8"
        )
        self.kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(self.kernel.memory.close)
        self.pairing = PairingManager(self.config)
        self.server = create_server(
            self.kernel, host=HOST, port=0, pairing=self.pairing
        )
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.kernel.events.close_all)
        self.token = self.pairing.token()
        self._saved_env = os.environ.pop("MOONSTRIDE_PAIRING_CODE", None)
        self.addCleanup(self._restore_env)

    def _restore_env(self):
        if self._saved_env is None:
            os.environ.pop("MOONSTRIDE_PAIRING_CODE", None)
        else:
            os.environ["MOONSTRIDE_PAIRING_CODE"] = self._saved_env

    def rpc(self, method, params=None, req_id=1, token="__default__"):
        tok = self.token if token == "__default__" else token
        return http_json(
            HOST, self.port, "POST", "/rpc",
            {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
            token=tok,
        )

    def new_session(self, title="gw test"):
        status, _, body = self.rpc("session/new", {"title": title}, req_id=100)
        self.assertEqual(status, 200)
        return body["result"]["session_id"]


class TestAuth(GatewayTestCase):
    def test_rpc_without_token_is_401(self):
        status, headers, body = http_json(
            HOST, self.port, "POST", "/rpc",
            {"jsonrpc": "2.0", "id": 1, "method": "app/health", "params": {}},
        )
        self.assertEqual(status, 401)
        self.assertIn("Bearer", headers.get("WWW-Authenticate", ""))
        status, _, _ = http_json(
            HOST, self.port, "POST", "/rpc",
            {"jsonrpc": "2.0", "id": 1, "method": "app/health", "params": {}},
            token="wrong-token",
        )
        self.assertEqual(status, 401)

    def test_events_without_token_is_401(self):
        status, _, _ = http_json(HOST, self.port, "GET", "/events")
        self.assertEqual(status, 401)

    def test_health_with_token_ok(self):
        status, _, body = self.rpc("app/health", {})
        self.assertEqual(status, 200)
        self.assertEqual(body["jsonrpc"], "2.0")
        self.assertEqual(body["id"], 1)
        self.assertIs(body["result"]["ok"], True)
        self.assertTrue(body["result"]["kernel_version"])


class TestPairingEndpoint(GatewayTestCase):
    def test_pair_flow(self):
        os.environ["MOONSTRIDE_PAIRING_CODE"] = "042137"
        # wrong code -> 4xx
        status, _, body = http_json(
            HOST, self.port, "POST", "/pair", {"code": "999999"}
        )
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)
        self.assertIn("error", body)
        # right code -> token + port
        status, _, body = http_json(
            HOST, self.port, "POST", "/pair", {"code": "042137"}
        )
        self.assertEqual(status, 200)
        self.assertRegex(body["token"], r"^[0-9a-f]{64}$")
        self.assertEqual(body["port"], self.port)
        # the exchanged token works on /rpc
        status, _, health = http_json(
            HOST, self.port, "POST", "/rpc",
            {"jsonrpc": "2.0", "id": 1, "method": "app/health", "params": {}},
            token=body["token"],
        )
        self.assertIs(health["result"]["ok"], True)
        # one-time: reusing the code -> 4xx
        status, _, _ = http_json(
            HOST, self.port, "POST", "/pair", {"code": "042137"}
        )
        self.assertGreaterEqual(status, 400)
        self.assertLess(status, 500)

    def test_pair_with_generated_code(self):
        code = self.pairing.current_code()
        status, _, body = http_json(
            HOST, self.port, "POST", "/pair", {"code": code}
        )
        self.assertEqual(status, 200)
        self.assertRegex(body["token"], r"^[0-9a-f]{64}$")


class TestRpcPromptOverSse(GatewayTestCase):
    def test_prompt_accepted_and_event_order(self):
        session_id = self.new_session()
        stream = SSEStream(HOST, self.port, "/events", self.token)
        self.addCleanup(stream.close)
        status, _, accepted = self.rpc(
            "session/prompt",
            {"session_id": session_id, "text": "Please read notes.md and tell me the launch date."},
            req_id=2,
        )
        self.assertEqual(status, 202)  # 202 semantics: accepted, result via events
        self.assertIs(accepted["result"]["accepted"], True)
        self.assertTrue(re.match(r"^turn-[0-9a-f]+$", accepted["result"]["turn_id"]))

        events = []
        kinds = []
        while True:
            kind, note = stream.read_event(timeout=30)
            if kind != "event":
                continue
            self.assertEqual(note["method"], "event")
            params = note["params"]
            events.append(params)
            kinds.append(params["kind"])
            if params["kind"] in ("turn_end", "error"):
                break

        expected = ["turn_start", "tool_call_start", "tool_call_end", "assistant_message", "turn_end"]
        positions = [kinds.index(k) for k in expected]
        self.assertEqual(positions, sorted(positions), f"event order wrong: {kinds}")
        tool_end = [e for e in events if e["kind"] == "tool_call_end"][0]
        self.assertTrue(tool_end["ok"])
        self.assertIn("June 1", tool_end["result_preview"])  # mock read_file read notes.md
        final = [e for e in events if e["kind"] == "assistant_message"][0]
        self.assertIn("6 月 1 日", final["text"])
        end = [e for e in events if e["kind"] == "turn_end"][0]
        self.assertEqual(end["turn_id"], accepted["result"]["turn_id"])
        self.assertEqual(end["status"], "done")
        self.assertIn("input_tokens", end["usage"])
        self.assertIn("cost_usd", end)

    def test_prompt_validation_error_is_jsonrpc_error(self):
        status, _, body = self.rpc(
            "session/prompt", {"session_id": "s-doesnotexist", "text": "hi"}, req_id=3
        )
        self.assertEqual(status, 200)  # not accepted
        self.assertNotIn("accepted", body or {})
        self.assertEqual(body["error"]["code"], -32000)


class TestEventsFilterAndHeartbeat(GatewayTestCase):
    def test_session_id_filter(self):
        session_a = self.new_session("A")
        session_b = self.new_session("B")
        stream_all = SSEStream(HOST, self.port, "/events", self.token)
        self.addCleanup(stream_all.close)
        stream_a = SSEStream(
            HOST, self.port, f"/events?session_id={session_a}", self.token
        )
        self.addCleanup(stream_a.close)

        _, _, acc_a = self.rpc(
            "session/prompt", {"session_id": session_a, "text": "read notes.md"}, req_id=2
        )
        _, _, acc_b = self.rpc(
            "session/prompt", {"session_id": session_b, "text": "read notes.md"}, req_id=3
        )

        # the unfiltered stream must see BOTH sessions (positive control)
        seen_all, ended = set(), set()
        while len(ended) < 2:
            kind, note = stream_all.read_event(timeout=30)
            if kind != "event":
                continue
            params = note["params"]
            seen_all.add(params.get("session_id"))
            if params["kind"] == "turn_end":
                ended.add(params["turn_id"])
        self.assertEqual(ended, {acc_a["result"]["turn_id"], acc_b["result"]["turn_id"]})
        self.assertIn(session_a, seen_all)
        self.assertIn(session_b, seen_all)

        # the filtered stream must see only session A
        seen_a = []
        while True:
            kind, note = stream_a.read_event(timeout=30)
            if kind != "event":
                continue
            params = note["params"]
            seen_a.append(params)
            if params["kind"] == "turn_end":
                break
        for params in seen_a:
            self.assertEqual(params.get("session_id"), session_a)
        self.assertTrue(any(p["kind"] == "turn_end" for p in seen_a))
        # drain: session B has already finished, so nothing else may appear
        kind, note = stream_a.read_event(timeout=2.0)
        if kind == "event":
            self.assertEqual(note["params"].get("session_id"), session_a)

    def test_heartbeat_comment_lines(self):
        self.assertEqual(HEARTBEAT_S, 15.0)  # spec default
        self.assertEqual(self.server.heartbeat_s, 15.0)
        self.server.heartbeat_s = 0.3  # shrink only for this test
        stream = SSEStream(HOST, self.port, "/events", self.token)
        self.addCleanup(stream.close)
        kind, text = stream.read_event(timeout=5)
        self.assertEqual((kind, text), ("comment", "connected"))
        got_heartbeat = False
        for _ in range(10):
            kind, text = stream.read_event(timeout=5)
            if kind == "comment" and text == "heartbeat":
                got_heartbeat = True
                break
        self.assertTrue(got_heartbeat)


class TestCors(GatewayTestCase):
    def test_preflight_allowed_origin(self):
        status, headers, _ = http_json(
            HOST, self.port, "OPTIONS", "/rpc",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization, Content-Type",
            },
        )
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://localhost:5173")
        self.assertIn("POST", headers.get("Access-Control-Allow-Methods", ""))
        self.assertIn("Authorization", headers.get("Access-Control-Allow-Headers", ""))

    def test_preflight_disallowed_origin(self):
        status, headers, _ = http_json(
            HOST, self.port, "OPTIONS", "/rpc",
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_cors_headers_on_actual_response(self):
        status, headers, _ = http_json(
            HOST, self.port, "POST", "/pair", {"code": "x"},
            headers={"Origin": "http://localhost:5173"},
        )
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "http://localhost:5173")
        status, headers, _ = http_json(
            HOST, self.port, "POST", "/pair", {"code": "x"},
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertNotIn("Access-Control-Allow-Origin", headers)


if __name__ == "__main__":
    unittest.main()
