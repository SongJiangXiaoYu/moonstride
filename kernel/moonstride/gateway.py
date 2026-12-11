"""Network gateway: HTTP + SSE transport for the JSON-RPC contract (v0.2).

Implements the "网络传输映射（v0.2 扩展）" section of docs/rpc-protocol.md on
stdlib ``http.server.ThreadingHTTPServer``:

- ``POST /rpc``    one JSON-RPC request -> one JSON-RPC response.
  Exception ``session/prompt``: responds ``202 {"accepted": true, "turn_id": ...}``
  immediately; the whole turn streams over ``/events`` and the ``turn_end`` or
  ``error`` event is the terminal signal (its usage/cost_usd/status is the
  result).
- ``GET /events``  SSE (``text/event-stream``): each message is
  ``event: rpc\\ndata: <JSON-RPC notification>\\n\\n`` (the exact notification
  the stdio transport emits), a comment-line heartbeat every 15s, and an
  optional ``?session_id=`` filter.
- ``POST /pair``   ``{code}`` -> ``{token, port}``; the 6-digit pairing code is
  single-use with a 600s TTL (see moonstride.pairing).

Auth: every endpoint except ``/pair`` requires ``Authorization: Bearer <token>``
(401 otherwise).  CORS is limited to the localhost dev origins configured under
``gateway.cors_origins`` (OPTIONS preflight supported).
"""

from __future__ import annotations

# Tauri v2 桌面壳 webview 的固定源（Windows/WebView2 为 https://tauri.localhost）。
REQUIRED_ORIGINS = (
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
)

import json
import queue
import secrets
import sys
import threading
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from moonstride.pairing import PairingError, PairingManager
from moonstride.rpc import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    INVALID_REQUEST,
    PARSE_ERROR,
    Kernel,
    RpcError,
    sanitize,
)

DEFAULT_PORT = 47820
HEARTBEAT_S = 15.0
MAX_BODY_BYTES = 1_000_000
MAX_STR = 2000


class GatewayServer(ThreadingHTTPServer):
    """Threading HTTP server carrying a Kernel, a PairingManager and settings."""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, kernel: Kernel, pairing: PairingManager | None = None,
                 heartbeat_s: float = HEARTBEAT_S):
        super().__init__(addr, GatewayHandler)
        self.kernel = kernel
        self.pairing = pairing or PairingManager(kernel.config)
        self.heartbeat_s = heartbeat_s
        origins = kernel.config.get("gateway", "cors_origins") or []
        # Tauri 桌面壳的 webview 源恒定放行：打包版界面跑在 tauri:// 源下，
        # 用户持久化配置里的白名单不能把它挡掉，否则桌面端永远配不上对（实测踩坑）。
        self.cors_origins = list(
            dict.fromkeys(
                [o for o in origins if isinstance(o, str) and o] + list(REQUIRED_ORIGINS)
            )
        )


class GatewayHandler(BaseHTTPRequestHandler):
    server: GatewayServer
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # stderr is for logs; keep access log quiet
        pass

    # ---------------- helpers ----------------
    def _apply_cors(self) -> bool:
        """Add CORS headers when the Origin is an allowed dev origin."""
        origin = self.headers.get("Origin")
        if origin and origin in self.server.cors_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            return True
        return origin is None

    def _send_json(self, status: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        # 浏览器 keep-alive 连接池与 http.server 有经典竞态（复用时服务端已关连接
        # → fetch 报 Failed to fetch）：JSON 响应一律 Connection: close，由客户端
        # 每请求新建连接（本机回环零成本），从源头消灭竞态。
        self.send_header("Connection", "close")
        self.close_connection = True
        self._apply_cors()
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        header = self.headers.get("Authorization") or ""
        expected = "Bearer " + self.server.pairing.token()
        return secrets.compare_digest(header, expected)

    def _require_auth(self) -> bool:
        if self._authorized():
            return True
        self._discard_body()
        self.send_response(401)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("WWW-Authenticate", "Bearer")
        body = json.dumps({"error": "unauthorized"}, ensure_ascii=False).encode("utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._apply_cors()
        self.end_headers()
        self.wfile.write(body)
        return False

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY_BYTES:
            raise ValueError("missing or oversized request body")
        raw = self.rfile.read(length)
        return json.loads(raw)

    def _discard_body(self) -> None:
        """Consume an unread request body so keep-alive framing stays intact."""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if 0 < length <= MAX_BODY_BYTES:
            self.rfile.read(length)

    def _jsonrpc_error(self, req_id, code: int, message: str) -> None:
        self._send_json(200, {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": code, "message": str(message)[:MAX_STR]},
        })

    # ---------------- routing ----------------
    def do_OPTIONS(self) -> None:
        origin = self.headers.get("Origin")
        if origin and origin not in self.server.cors_origins:
            self._discard_body()
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(204)
        self._apply_cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path != "/events":
            self._discard_body()
            self._send_json(404, {"error": "not found"})
            return
        if not self._require_auth():
            return
        self._handle_events()

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path == "/pair":
            self._handle_pair()
            return
        if path != "/rpc":
            self._discard_body()
            self._send_json(404, {"error": "not found"})
            return
        if not self._require_auth():
            return
        self._handle_rpc()

    # ---------------- /pair ----------------
    def _handle_pair(self) -> None:
        try:
            body = self._read_json()
        except (ValueError, json.JSONDecodeError):
            self._send_json(400, {"error": "body must be a JSON object"})
            return
        if not isinstance(body, dict) or not body.get("code"):
            self._send_json(400, {"error": "code is required"})
            return
        try:
            token = self.server.pairing.redeem(body.get("code"))
        except PairingError as exc:
            self._send_json(exc.status, {"error": str(exc)})
            return
        self._send_json(200, {"token": token, "port": self.server.server_address[1]})

    # ---------------- /rpc ----------------
    def _handle_rpc(self) -> None:
        try:
            request = self._read_json()
        except (ValueError, json.JSONDecodeError):
            self._jsonrpc_error(None, PARSE_ERROR, "parse error")
            return
        if not isinstance(request, dict):
            self._jsonrpc_error(None, INVALID_REQUEST, "invalid request")
            return
        req_id = request.get("id")
        method = request.get("method")
        params = request.get("params") or {}
        if not isinstance(method, str):
            self._jsonrpc_error(req_id, INVALID_REQUEST, "missing method")
            return
        if not isinstance(params, dict):
            self._jsonrpc_error(req_id, INVALID_PARAMS, "params must be an object")
            return

        kernel = self.server.kernel
        if method == "session/prompt":
            self._handle_prompt(req_id, params)
            return
        try:
            result = kernel.handle(method, params)
            self._send_json(200, {"jsonrpc": "2.0", "id": req_id, "result": sanitize(result)})
        except RpcError as exc:
            self._jsonrpc_error(req_id, exc.code, exc.message)
        except Exception as exc:  # keep the gateway alive on handler bugs
            traceback.print_exc(file=sys.stderr)
            self._jsonrpc_error(req_id, INTERNAL_ERROR, f"{type(exc).__name__}: {exc}")

    def _handle_prompt(self, req_id, params: dict) -> None:
        """session/prompt: accept immediately (202), stream the turn on /events."""
        kernel = self.server.kernel
        try:
            session_id, text = kernel.validate_prompt_params(params)
        except RpcError as exc:
            self._jsonrpc_error(req_id, exc.code, exc.message)
            return

        turn_id = "turn-" + uuid.uuid4().hex[:12]

        def run() -> None:
            try:
                kernel.run_prompt(session_id, text, turn_id=turn_id)
            except Exception as exc:  # validation already done; belt and braces
                traceback.print_exc(file=sys.stderr)
                kernel.send_event({
                    "kind": "error",
                    "message": f"{type(exc).__name__}: {exc}"[:MAX_STR],
                    "code": "gateway_error",
                })

        threading.Thread(
            target=run, daemon=True, name=f"prompt-{turn_id}"
        ).start()
        self._send_json(202, {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {"accepted": True, "turn_id": turn_id},
        })

    # ---------------- /events (SSE) ----------------
    def _handle_events(self) -> None:
        query = parse_qs(urlparse(self.path).query)
        session_id = (query.get("session_id") or [None])[0] or None
        kernel = self.server.kernel
        sub = kernel.events.subscribe(session_id=session_id)
        self.close_connection = True  # the stream ends only when the socket dies
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "close")
            self._apply_cors()
            self.end_headers()
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                try:
                    note = sub.queue.get(timeout=self.server.heartbeat_s)
                except queue.Empty:
                    self.wfile.write(b": heartbeat\n\n")
                    self.wfile.flush()
                    continue
                if note is None:  # sentinel from Subscription.stop()
                    break
                data = json.dumps(note, ensure_ascii=False)
                self.wfile.write(f"event: rpc\ndata: {data}\n\n".encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass  # client went away
        finally:
            kernel.events.unsubscribe(sub)


# ----------------------------------------------------------------------
def create_server(
    kernel: Kernel,
    host: str = "127.0.0.1",
    port: int = 0,
    heartbeat_s: float = HEARTBEAT_S,
    pairing: PairingManager | None = None,
) -> GatewayServer:
    """Bind a gateway server (port 0 = pick a free port; see server_address)."""
    return GatewayServer((host, port), kernel, pairing=pairing, heartbeat_s=heartbeat_s)


def serve_gateway(
    kernel: Kernel,
    host: str = "0.0.0.0",
    port: int = DEFAULT_PORT,
    heartbeat_s: float = HEARTBEAT_S,
) -> None:
    """Run the gateway in the calling thread until shutdown (LAN by default)."""
    server = create_server(kernel, host=host, port=port, heartbeat_s=heartbeat_s)
    print(f"gateway listening on {host}:{server.server_address[1]}", file=sys.stderr, flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
