"""MCP client: stdio JSON-RPC 2.0 bridge for configured MCP servers.

``config.mcp.servers`` entries look like::

    {"id": "echo", "name": "Echo", "command": "python", "args": ["echo_server.py"],
     "enabled": true}

For every **enabled** server the client runs the MCP handshake
(``initialize`` -> ``notifications/initialized`` -> ``tools/list``) over
newline-delimited JSON-RPC on the child process' stdin/stdout and bridges each
server tool into the kernel tool list as ``mcp__<server_id>__<tool_name>``.
``tools/call`` arguments are passed through verbatim.

Lifecycle: the server process is started lazily on first use and stays
resident; if it crashes, it is restarted **once** and the call retried once —
a second failure surfaces an honest ``ToolError`` (nothing is faked).
"""

from __future__ import annotations

import json
import queue
import subprocess
import sys
import threading
import time

from moonstride.config import safe_id
from moonstride.tools.base import Tool, ToolError

PROTOCOL_VERSION = "2024-11-05"
CLIENT_INFO = {"name": "moonstride", "version": "0.1"}
DEFAULT_TIMEOUT_S = 15.0


class McpError(Exception):
    """Transport/protocol failure talking to an MCP server."""

    def __init__(self, message: str, transport: bool = True):
        super().__init__(message)
        self.transport = transport


class McpServer:
    """One configured MCP server process + JSON-RPC session."""

    def __init__(self, spec: dict, timeout: float = DEFAULT_TIMEOUT_S):
        self.id = safe_id(str(spec.get("id") or "")) if spec.get("id") else ""
        if not self.id:
            raise McpError("mcp server id is required", transport=False)
        self.name = str(spec.get("name") or self.id)
        self.command = str(spec.get("command") or "")
        self.args = [str(a) for a in (spec.get("args") or [])]
        self.enabled = bool(spec.get("enabled", True))
        self.timeout = float(timeout)
        self._lock = threading.RLock()
        self._proc: subprocess.Popen | None = None
        self._queue: queue.Queue = queue.Queue()
        self._next_id = 0
        self._tools_cache: list[dict] | None = None

    # ------------------------------------------------------------------
    def _alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def _spawn(self) -> None:
        if not self.command:
            raise McpError(f"mcp server {self.id}: command is empty", transport=False)
        try:
            self._proc = subprocess.Popen(
                [self.command, *self.args],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
            )
        except OSError as exc:
            raise McpError(f"mcp server {self.id} cannot start: {exc}")
        self._queue = queue.Queue()
        threading.Thread(
            target=self._read_loop, daemon=True, name=f"mcp-{self.id}-reader"
        ).start()
        self._handshake()

    def _read_loop(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        try:
            for line in proc.stdout:
                line = line.strip()
                if line:
                    self._queue.put(line)
        except (OSError, ValueError):
            pass

    def _kill(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is not None:
            try:
                proc.kill()
                proc.wait(timeout=3)
            except Exception:  # noqa: BLE001
                pass
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                try:
                    if stream is not None:
                        stream.close()
                except Exception:  # noqa: BLE001
                    pass

    # ------------------------------------------------------------------
    def _write(self, obj: dict) -> None:
        proc = self._proc
        if proc is None or proc.stdin is None or proc.poll() is not None:
            raise McpError(f"mcp server {self.id} is not running")
        try:
            proc.stdin.write(json.dumps(obj, ensure_ascii=False) + "\n")
            proc.stdin.flush()
        except (OSError, ValueError) as exc:
            raise McpError(f"mcp server {self.id} write failed: {exc}")

    def _request(self, method: str, params: dict | None = None, timeout: float | None = None):
        self._next_id += 1
        rid = self._next_id
        self._write({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
        deadline = time.monotonic() + (timeout or self.timeout)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise McpError(f"mcp server {self.id} timed out on {method}")
            try:
                line = self._queue.get(timeout=min(remaining, 0.5))
            except queue.Empty:
                if not self._alive():
                    raise McpError(f"mcp server {self.id} exited")
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("id") != rid:
                continue  # notifications / stale responses are ignored
            if isinstance(msg.get("error"), dict):
                # server-reported error: not a transport failure
                raise McpError(
                    f"mcp server {self.id} error: {msg['error']}", transport=False
                )
            return msg.get("result")

    def _notify(self, method: str) -> None:
        self._write({"jsonrpc": "2.0", "method": method, "params": {}})

    def _handshake(self) -> None:
        self._request(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": dict(CLIENT_INFO),
            },
        )
        try:
            self._notify("notifications/initialized")
        except McpError:
            pass  # some servers never require the notification

    def _ensure(self) -> None:
        with self._lock:
            if not self._alive():
                self._spawn()

    def _with_restart(self, fn):
        """Run fn(); on transport failure restart the server once and retry."""
        try:
            self._ensure()
            with self._lock:
                return fn()
        except McpError as first:
            if not first.transport:
                raise ToolError(str(first), "needs_alternative")
            self._kill()
            try:
                self._ensure()
                with self._lock:
                    return fn()
            except McpError as second:
                kind = "needs_escalation" if not second.transport else "needs_escalation"
                raise ToolError(
                    f"mcp server {self.id} failed after restart: {second}", kind
                )

    # ------------------------------------------------------------------
    def list_tools(self) -> list[dict]:
        if self._tools_cache is not None:
            return self._tools_cache

        def work():
            if self._tools_cache is not None:
                return self._tools_cache
            result = self._request("tools/list", {}) or {}
            tools = []
            for entry in result.get("tools") or []:
                if not isinstance(entry, dict) or not entry.get("name"):
                    continue
                tools.append(
                    {
                        "name": str(entry["name"]),
                        "description": str(entry.get("description") or ""),
                        "inputSchema": entry.get("inputSchema")
                        or {"type": "object", "properties": {}},
                    }
                )
            self._tools_cache = tools
            return tools

        return self._with_restart(work)

    def call_tool(self, name: str, arguments: dict) -> str:
        def work():
            result = self._request("tools/call", {"name": name, "arguments": arguments})
            return self._render_result(result)

        return self._with_restart(work)

    @staticmethod
    def _render_result(result) -> str:
        if isinstance(result, dict):
            content = result.get("content")
            if isinstance(content, list):
                texts = [
                    str(c.get("text") or "")
                    for c in content
                    if isinstance(c, dict) and c.get("type") in (None, "text")
                ]
                text = "\n".join(t for t in texts if t)
                if result.get("isError"):
                    raise ToolError(
                        f"mcp tool error: {text or 'unknown error'}", "needs_alternative"
                    )
                return text or json.dumps(result, ensure_ascii=False)
            return json.dumps(result, ensure_ascii=False)
        return str(result)


class McpManager:
    """Bridges every enabled MCP server's tools into the kernel tool list."""

    def __init__(self, config):
        self.config = config
        self._servers: dict[str, McpServer] = {}
        self.last_errors: dict[str, str] = {}

    def server_specs(self) -> list[dict]:
        raw = self.config.get("mcp", "servers", default=None) or []
        return [s for s in raw if isinstance(s, dict) and s.get("id")]

    def _server_for(self, spec: dict) -> McpServer:
        server_id = str(spec["id"])
        server = self._servers.get(server_id)
        if server is None or server.command != str(spec.get("command") or ""):
            if server is not None:
                server._kill()
            server = McpServer(spec)
            self._servers[server_id] = server
        return server

    def bridged_tools(self) -> list[Tool]:
        tools: list[Tool] = []
        for spec in self.server_specs():
            if not spec.get("enabled", True):
                continue
            try:
                server = self._server_for(spec)
                definitions = server.list_tools()
            except (ToolError, McpError, ValueError) as exc:
                # honest skip: the server's tools are absent, the error is kept
                self.last_errors[str(spec.get("id"))] = str(exc)
                print(f"[mcp] {spec.get('id')}: {exc}", file=sys.stderr, flush=True)
                continue
            self.last_errors.pop(str(spec.get("id")), None)
            for definition in definitions:
                tools.append(self._bridge(server.id, definition))
        return tools

    def _bridge(self, server_id: str, definition: dict) -> Tool:
        tool_name = f"mcp__{server_id}__{definition['name']}"

        def run(_ctx, args: dict, _sid=server_id, _name=definition["name"]) -> str:
            return self.call(_sid, _name, args)

        return Tool(
            name=tool_name,
            description=f"[MCP {server_id}] {definition['description']}",
            parameters=definition["inputSchema"],
            run=run,
        )

    def call(self, server_id: str, tool_name: str, arguments: dict) -> str:
        for spec in self.server_specs():
            if str(spec.get("id")) == server_id:
                server = self._server_for(spec)
                return server.call_tool(tool_name, arguments or {})
        raise ToolError(f"mcp server not configured: {server_id}", "needs_escalation")

    def shutdown(self) -> None:
        for server in self._servers.values():
            server._kill()
