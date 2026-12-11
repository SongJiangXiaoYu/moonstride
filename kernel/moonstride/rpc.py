"""NDJSON JSON-RPC 2.0 stdio server (the only UI<->kernel interface).

- stdin/stdout: one JSON object per line (JSON-RPC 2.0)
- stderr: logs only
- one thread per request + a global write lock so every stdout line is atomic;
  ``session/prompt`` blocks in its own thread while ``session/interrupt`` and
  ``approval/respond`` keep being served
- approvals wait on ``threading.Event`` with a 300s timeout (timeout = reject)
- all string fields are truncated to 2000 chars (``*_preview`` fields: 300)
"""

from __future__ import annotations

import json
import sys
import threading
import traceback
import uuid

from moonstride import __version__
from moonstride.config import Config, safe_id
from moonstride.events import EventHub
from moonstride.evolution.log import EvolutionLog
from moonstride.evolution.stats import StatsTracker
from moonstride.groups import (
    MAX_MEMBERS,
    MIN_MEMBERS,
    GroupNotFound,
    GroupValidationError,
    GroupsStore,
    RoundtableRunner,
)
from moonstride.llm import registry as llm_registry
from moonstride.loop import AgentLoop, SessionStore
from moonstride.memory import consolidate as memory_consolidate
from moonstride.memory import retrieval as memory_retrieval
from moonstride.memory.store import MemoryStore, VALID_TYPES
from moonstride.security.audit import AuditLog
from moonstride.security.permissions import Policy
from moonstride.skills.store import SkillsStore, parse_skill_md
from moonstride.tools.registry import ToolsRegistry
from moonstride.trace import read_trace

MAX_STR = 2000
PREVIEW_STR = 300
APPROVAL_TIMEOUT_S = 300.0
PROTOCOL_VERSION = "0.1"

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
APP_ERROR = -32000
SKILL_NOT_FOUND = -32020
GROUP_NOT_FOUND = -32021


class RpcError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _truncate(value, key=None):
    if isinstance(value, str):
        limit = PREVIEW_STR if (isinstance(key, str) and key.endswith("_preview")) else MAX_STR
        return value if len(value) <= limit else value[:limit]
    return value


def sanitize(obj, key=None):
    """Recursively truncate long strings (2000 / 300 for *_preview)."""
    if isinstance(obj, str):
        return _truncate(obj, key)
    if isinstance(obj, dict):
        return {k: sanitize(v, k) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize(v) for v in obj]
    return obj


# ----------------------------------------------------------------------
class Kernel:
    def __init__(self, config: Config | None = None, stdout=None):
        self.config = config or Config()
        self.memory = MemoryStore(self.config.memory_db_path)
        self.sessions = SessionStore(self.config.sessions_dir)
        self.tools = ToolsRegistry(self.config, self.memory)
        self.policy = Policy(self.config)
        self.audit = AuditLog(self.config.audit_dir)
        self.skills = SkillsStore(self.config.skills_dir)
        self.evolution = EvolutionLog(self.config.base_dir / "evolution.jsonl")
        self.stats = StatsTracker(self.config.base_dir / "stats.json")
        self.groups = GroupsStore(
            self.config.base_dir / "groups.json", self.sessions, config=self.config
        )
        self.loop_provider: object | None = None  # tests inject scripted providers
        self._roundtable_threads: list[threading.Thread] = []
        self._session_locks: dict[str, threading.Lock] = {}
        self._active_turns: dict[str, dict] = {}
        try:  # auto_cleanup: startup pass (then daily after turn_end)
            from moonstride.cleanup import AutoCleanup

            AutoCleanup(self.config, self.memory, self.config.workspace_dir).maybe_run()
        except Exception:  # noqa: BLE001
            pass
        self._write_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._approvals: dict[str, dict] = {}
        self._interrupts: dict[str, threading.Event] = {}
        # multi-sink event bus: stdio (first sink) + SSE subscriber queues
        self.events = EventHub()
        self.stdout = stdout if stdout is not None else sys.stdout

    # ---------------- output ----------------
    def send(self, obj: dict) -> None:
        line = json.dumps(obj, ensure_ascii=False)
        with self._write_lock:
            self.stdout.write(line + "\n")
            self.stdout.flush()

    def send_result(self, req_id, result: dict) -> None:
        self.send({"jsonrpc": "2.0", "id": req_id, "result": sanitize(result)})

    def send_error(self, req_id, code: int, message: str) -> None:
        self.send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": code, "message": str(message)[:MAX_STR]},
            }
        )

    def send_event(self, params: dict) -> None:
        note = {"jsonrpc": "2.0", "method": "event", "params": sanitize(params)}
        self.send(note)  # stdio sink (per-line write lock inside)
        self.events.publish(note)  # SSE sinks (one queue per subscriber)

    def make_emit(self, session_id: str):
        def emit(kind: str, data: dict | None = None) -> None:
            payload = {"kind": kind, "session_id": session_id}
            if data:
                payload.update(data)
            self.send_event(payload)

        return emit

    # ---------------- approvals / interrupts ----------------
    def wait_approval(self, call_id: str) -> bool:
        event = threading.Event()
        entry = {"event": event, "approved": False}
        with self._state_lock:
            self._approvals[call_id] = entry
        satisfied = event.wait(APPROVAL_TIMEOUT_S)  # timeout => reject
        with self._state_lock:
            self._approvals.pop(call_id, None)
        return bool(satisfied and entry["approved"])

    def respond_approval(self, call_id: str, approved: bool) -> bool:
        with self._state_lock:
            entry = self._approvals.get(call_id)
            if entry is None:
                return False
            entry["approved"] = bool(approved)
            entry["event"].set()
        return True

    def _interrupt_event(self, session_id: str) -> threading.Event:
        with self._state_lock:
            event = self._interrupts.get(session_id)
            if event is None:
                event = threading.Event()
                self._interrupts[session_id] = event
            return event

    def request_interrupt(self, session_id: str) -> bool:
        self._interrupt_event(session_id).set()
        return True

    def check_interrupt(self, session_id: str) -> bool:
        event = self._interrupt_event(session_id)
        if event.is_set():
            event.clear()
            return True
        return False

    # ---------------- methods ----------------
    def handle(self, method: str, params: dict) -> dict:
        handlers = {
            "app/health": self._app_health,
            "config/get": self._config_get,
            "config/set": self._config_set,
            "session/new": self._session_new,
            "session/list": self._session_list,
            "session/prompt": self._session_prompt,
            "session/interrupt": self._session_interrupt,
            "session/history": self._session_history,
            "memory/put": self._memory_put,
            "memory/search": self._memory_search,
            "memory/list": self._memory_list,
            "memory/forget": self._memory_forget,
            "skills/list": self._skills_list,
            "skills/get": self._skills_get,
            "skills/set_enabled": self._skills_set_enabled,
            "skills/install_from_git": self._skills_install_from_git,
            "skills/save": self._skills_save,
            "skills/delete": self._skills_delete,
            "mcp/test": self._mcp_test,
            "evolution/list": self._evolution_list,
            "groups/list": self._groups_list,
            "groups/create": self._groups_create,
            "groups/update": self._groups_update,
            "groups/delete": self._groups_delete,
            "groups/roundtable": self._groups_roundtable,
            "trace/list": self._trace_list,
            "approval/respond": self._approval_respond,
        }
        handler = handlers.get(method)
        if handler is None:
            raise RpcError(METHOD_NOT_FOUND, f"method not found: {method}")
        return handler(params or {})

    # --
    def _app_health(self, params: dict) -> dict:
        tools = [
            {
                "name": t.name,
                "description": t.description,
                "requires_approval": bool(t.requires_approval),
            }
            for t in self.tools.list()
        ]
        return {
            "ok": True,
            "kernel_version": __version__,
            "providers": llm_registry.list_providers(self.config),
            "tools": tools,
            "memory": {"count": self.memory.count()},
            "models": llm_registry.list_models(),
        }

    def _config_get(self, params: dict) -> dict:
        return {"config": json.loads(json.dumps(self.config.data))}

    def _config_set(self, params: dict) -> dict:
        patch = params.get("patch")
        if not isinstance(patch, dict):
            raise RpcError(INVALID_PARAMS, "patch must be an object")
        try:
            self.config.set_patch(patch)
        except ValueError as exc:
            raise RpcError(INVALID_PARAMS, str(exc))
        return {"config": json.loads(json.dumps(self.config.data))}

    def _session_new(self, params: dict) -> dict:
        title = params.get("title") or ""
        if not isinstance(title, str):
            raise RpcError(INVALID_PARAMS, "title must be a string")
        data = self.sessions.create(title=title)
        self.audit.record("session_new", {"session_id": data["session_id"]})
        return {"session_id": data["session_id"]}

    def _session_list(self, params: dict) -> dict:
        return {"sessions": self.sessions.list()}

    def _session_prompt(self, params: dict) -> dict:
        session_id, text = self.validate_prompt_params(params)
        return self.run_prompt(session_id, text)

    def validate_prompt_params(self, params: dict) -> tuple[str, str]:
        """Validate session/prompt params (shared by stdio and gateway)."""
        session_id = params.get("session_id")
        text = params.get("text")
        if not isinstance(session_id, str) or not session_id:
            raise RpcError(INVALID_PARAMS, "session_id is required")
        if not isinstance(text, str):
            raise RpcError(INVALID_PARAMS, "text must be a string")
        try:
            safe_id(session_id)
        except ValueError:
            raise RpcError(INVALID_PARAMS, "invalid session_id")
        if not self.sessions.exists(session_id):
            raise RpcError(APP_ERROR, f"unknown session: {session_id}")
        return session_id, text

    def _make_loop(self) -> AgentLoop:
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
            wait_approval=self.wait_approval,
            interrupt_check=self.check_interrupt,
            provider=self.loop_provider,
            skills=self.skills,
            evolution=self.evolution,
            stats=self.stats,
            groups=self.groups,
        )

    def run_prompt(self, session_id: str, text: str, turn_id: str | None = None) -> dict:
        """Execute one turn; *turn_id* lets the gateway pre-announce it (202).

        ``followup_mode`` decides what a follow-up does while a turn is
        already running for this session: ``queue`` waits (serialized per
        session), ``steer`` injects the text into the running turn's context
        as 「用户中途补充：…」 and returns that turn's result.
        """
        mode = str(self.config.get("followup_mode", default="queue") or "queue")
        if mode == "steer":
            active = self._active_turns.get(session_id)
            if active is not None:
                active["inbox"].append(text)
                active["done"].wait(600)
                if active.get("result"):
                    return dict(active["result"])

        with self._session_lock(session_id):
            inbox: list = []
            done = threading.Event()
            active = {"inbox": inbox, "done": done, "result": None}
            self._active_turns[session_id] = active
            try:
                result = self._make_loop().run(
                    session_id,
                    text,
                    self.make_emit(session_id),
                    turn_id=turn_id,
                    steer_inbox=inbox,
                )
                payload = {
                    "status": result.status,
                    "turn_id": result.turn_id,
                    "usage": {
                        "input_tokens": result.usage.get("input_tokens", 0),
                        "output_tokens": result.usage.get("output_tokens", 0),
                    },
                    "cost_usd": result.cost_usd,
                }
                active["result"] = payload
                return payload
            finally:
                active["done"].set()
                self._active_turns.pop(session_id, None)

    def _session_lock(self, session_id: str) -> threading.Lock:
        with self._state_lock:
            lock = self._session_locks.get(session_id)
            if lock is None:
                lock = threading.Lock()
                self._session_locks[session_id] = lock
            return lock

    def _session_interrupt(self, params: dict) -> dict:
        session_id = params.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            raise RpcError(INVALID_PARAMS, "session_id is required")
        try:
            safe_id(session_id)
        except ValueError:
            raise RpcError(INVALID_PARAMS, "invalid session_id")
        exists = self.sessions.exists(session_id)
        if exists:
            self.request_interrupt(session_id)
        return {"ok": bool(exists)}

    def _session_history(self, params: dict) -> dict:
        session_id = params.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            raise RpcError(INVALID_PARAMS, "session_id is required")
        limit = params.get("limit")
        try:
            limit = int(limit) if limit is not None else None
        except (TypeError, ValueError):
            raise RpcError(INVALID_PARAMS, "limit must be an integer")
        try:
            safe_id(session_id)
        except ValueError:
            raise RpcError(INVALID_PARAMS, "invalid session_id")
        return {"messages": self.sessions.history(session_id, limit=limit)}

    def _memory_put(self, params: dict) -> dict:
        mem_type = params.get("type")
        content = params.get("content")
        if mem_type not in VALID_TYPES:
            raise RpcError(INVALID_PARAMS, f"type must be one of {list(VALID_TYPES)}")
        if not isinstance(content, str) or not content.strip():
            raise RpcError(INVALID_PARAMS, "content must be a non-empty string")
        summary = params.get("summary")
        source = params.get("source")
        confidence = params.get("confidence", 1.0)
        try:
            confidence = float(confidence)
        except (TypeError, ValueError):
            raise RpcError(INVALID_PARAMS, "confidence must be a number")
        confidence = max(0.0, min(confidence, 1.0))
        mem_id = self.memory.put(
            mem_type,
            content,
            summary=summary if isinstance(summary, str) else None,
            source=source if isinstance(source, str) else None,
            confidence=confidence,
            importance=1.0,  # hand-written memories carry the highest weight
        )
        self.audit.record(
            "memory_write",
            {"id": mem_id, "type": mem_type, "source": source or "rpc"},
        )
        return {"id": mem_id}

    def _memory_search(self, params: dict) -> dict:
        query = params.get("query")
        if not isinstance(query, str) or not query.strip():
            raise RpcError(INVALID_PARAMS, "query must be a non-empty string")
        mem_type = params.get("type")
        if mem_type is not None and mem_type not in VALID_TYPES:
            raise RpcError(INVALID_PARAMS, f"type must be one of {list(VALID_TYPES)}")
        try:
            limit = int(params.get("limit") or 10)
        except (TypeError, ValueError):
            raise RpcError(INVALID_PARAMS, "limit must be an integer")
        items = memory_retrieval.search(self.memory, query, type=mem_type, limit=limit)
        return {"items": items}

    def _memory_list(self, params: dict) -> dict:
        mem_type = params.get("type")
        if mem_type is not None and mem_type not in VALID_TYPES:
            raise RpcError(INVALID_PARAMS, f"type must be one of {list(VALID_TYPES)}")
        try:
            limit = int(params.get("limit") or 50)
            offset = int(params.get("offset") or 0)
        except (TypeError, ValueError):
            raise RpcError(INVALID_PARAMS, "limit/offset must be integers")
        rows, total = self.memory.list(type=mem_type, limit=limit, offset=offset)
        items = [
            {
                "id": r["id"],
                "type": r["type"],
                "content": r["content"],
                "summary": r["summary"],
                "source": r["source"],
                "confidence": r["confidence"],
                "created_at": r["created_at"],
                "score": 0.0,
            }
            for r in rows
        ]
        return {"items": items, "total": total}

    def _memory_forget(self, params: dict) -> dict:
        mem_id = params.get("id")
        if not isinstance(mem_id, int) or isinstance(mem_id, bool):
            raise RpcError(INVALID_PARAMS, "id must be an integer")
        ok = self.memory.forget(mem_id)
        if ok:
            self.audit.record("memory_forget", {"id": mem_id})
        return {"ok": bool(ok)}

    def _skills_list(self, params: dict) -> dict:
        return {"skills": self.skills.list()}

    def _skills_get(self, params: dict) -> dict:
        skill_id = params.get("id")
        if not isinstance(skill_id, str) or not skill_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        data = self.skills.full(skill_id)
        if data is None:
            raise RpcError(SKILL_NOT_FOUND, "skill not found")
        return data

    def _skills_set_enabled(self, params: dict) -> dict:
        skill_id = params.get("id")
        enabled = params.get("enabled")
        if not isinstance(skill_id, str) or not skill_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        if not isinstance(enabled, bool):
            raise RpcError(INVALID_PARAMS, "enabled must be a boolean")
        item = self.skills.set_enabled(skill_id, enabled)
        if item is None:
            raise RpcError(SKILL_NOT_FOUND, "skill not found")
        self.audit.record(
            "skill_set_enabled", {"id": skill_id, "enabled": enabled}
        )
        return {"ok": True, "skill": item}

    def _skills_install_from_git(self, params: dict) -> dict:
        import re as _re
        import shutil as _shutil
        import subprocess as _subprocess

        url = params.get("url")
        if not isinstance(url, str) or not url.strip():
            raise RpcError(INVALID_PARAMS, "url is required")
        url = url.strip()
        if "\n" in url or url.startswith("-"):
            raise RpcError(INVALID_PARAMS, "url is invalid")
        repo_name = url.rstrip("/").split("/")[-1]
        repo_name = _re.sub(r"\.git$", "", repo_name, flags=_re.IGNORECASE)
        slug = _re.sub(r"[^a-z0-9]+", "-", repo_name.lower()).strip("-") or "skill"
        skill_id = f"sk-{slug[:40]}"
        if self.skills.load(skill_id) is not None:
            raise RpcError(INVALID_PARAMS, f"skill already installed: {skill_id}")
        target = self.config.skills_dir / skill_id
        try:
            proc = _subprocess.run(
                ["git", "clone", "--depth", "1", url, str(target)],
                capture_output=True,
                text=True,
                timeout=120,
                encoding="utf-8",
                errors="replace",
            )
        except (_subprocess.TimeoutExpired, OSError) as exc:
            raise RpcError(INVALID_PARAMS, f"clone failed: {exc}")
        if proc.returncode != 0:
            _shutil.rmtree(target, ignore_errors=True)
            raise RpcError(
                INVALID_PARAMS,
                f"clone failed: {(proc.stderr or proc.stdout or '').strip()[:200]}",
            )
        skill_md = target / "SKILL.md"
        if not skill_md.exists():
            _shutil.rmtree(target, ignore_errors=True)
            raise RpcError(INVALID_PARAMS, "SKILL.md not found in repository")
        body = skill_md.read_text(encoding="utf-8", errors="replace")
        meta = parse_skill_md(body, fallback_name=repo_name)
        skill = self.skills.create(
            name=meta["name"],
            description=meta["description"],
            keywords=meta["keywords"],
            body=body,
            source="user",
            enabled=True,
            uses=0,
            success_count=0,
            skill_id=skill_id,
            first_event=f"installed from {url}",
        )
        self.audit.record("skill_install", {"id": skill_id, "url": url})
        return {"skill": self.skills.list_item(skill)}

    def _skills_save(self, params: dict) -> dict:
        skill_id = params.get("id")
        name = params.get("name")
        description = params.get("description")
        keywords = params.get("keywords")
        body = params.get("body")
        if not isinstance(name, str) or not name.strip():
            raise RpcError(INVALID_PARAMS, "name is required")
        if not isinstance(body, str):
            raise RpcError(INVALID_PARAMS, "body must be a string")
        if description is not None and not isinstance(description, str):
            raise RpcError(INVALID_PARAMS, "description must be a string")
        if keywords is not None and (
            not isinstance(keywords, list)
            or any(not isinstance(k, str) for k in keywords)
        ):
            raise RpcError(INVALID_PARAMS, "keywords must be a list of strings")
        if skill_id is not None:
            if not isinstance(skill_id, str) or not skill_id:
                raise RpcError(INVALID_PARAMS, "id must be a string")
            item = self.skills.save_fields(
                skill_id,
                name=name,
                description=description,
                keywords=keywords,
                body=body,
            )
            if item is None:
                raise RpcError(SKILL_NOT_FOUND, "skill not found")
        else:
            skill = self.skills.create(
                name=name,
                description=description or "",
                keywords=keywords or [],
                body=body,
                source="user",
                enabled=True,
                uses=0,
                success_count=0,
                first_event="created by user",
            )
            item = self.skills.list_item(skill)
        self.audit.record("skill_save", {"id": item["id"]})
        return {"skill": item}

    def _skills_delete(self, params: dict) -> dict:
        skill_id = params.get("id")
        if not isinstance(skill_id, str) or not skill_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        if not self.skills.delete(skill_id):
            raise RpcError(SKILL_NOT_FOUND, "skill not found")
        self.audit.record("skill_delete", {"id": skill_id})
        return {"ok": True}

    def _mcp_test(self, params: dict) -> dict:
        from moonstride.mcp import McpServer

        server_id = params.get("id")
        if not isinstance(server_id, str) or not server_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        spec = next(
            (
                s
                for s in self.tools.mcp.server_specs()
                if str(s.get("id")) == server_id
            ),
            None,
        )
        if spec is None:
            return {
                "ok": False,
                "tools": [],
                "error": f"mcp server not found: {server_id}",
            }
        server = None
        try:
            server = McpServer(spec)
            tools = server.list_tools()
            return {
                "ok": True,
                "tools": [
                    {"name": t["name"], "description": t["description"]} for t in tools
                ],
            }
        except Exception as exc:  # noqa: BLE001 - honest failure result
            return {"ok": False, "tools": [], "error": str(exc)[:500]}
        finally:
            if server is not None:
                server._kill()

    def _evolution_list(self, params: dict) -> dict:
        limit = params.get("limit")
        if limit is None:
            limit = 50
        if isinstance(limit, bool) or not isinstance(limit, int):
            raise RpcError(INVALID_PARAMS, "limit must be an integer")
        return {"events": self.evolution.list(limit=limit)}

    # ------------------------------------------------------------------
    # 圆桌小组 (roundtable groups)
    def _groups_list(self, params: dict) -> dict:
        return {"groups": self.groups.list()}

    def _groups_create(self, params: dict) -> dict:
        name = params.get("name")
        session_ids = params.get("session_ids")
        if not isinstance(name, str) or not name.strip():
            raise RpcError(INVALID_PARAMS, "name is required")
        if session_ids is not None and not isinstance(session_ids, list):
            raise RpcError(INVALID_PARAMS, "session_ids must be a list of strings")
        try:
            group = self.groups.create(name, session_ids)
        except GroupValidationError as exc:
            raise RpcError(INVALID_PARAMS, str(exc))
        self.audit.record("group_create", {"id": group["id"], "name": group["name"]})
        return {"group": group}

    def _groups_update(self, params: dict) -> dict:
        group_id = params.get("id")
        name = params.get("name")
        session_ids = params.get("session_ids")
        if not isinstance(group_id, str) or not group_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        if name is not None and not isinstance(name, str):
            raise RpcError(INVALID_PARAMS, "name must be a string")
        if session_ids is not None and not isinstance(session_ids, list):
            raise RpcError(INVALID_PARAMS, "session_ids must be a list of strings")
        try:
            group = self.groups.update(group_id, name=name, session_ids=session_ids)
        except GroupValidationError as exc:
            raise RpcError(INVALID_PARAMS, str(exc))
        if group is None:
            raise RpcError(GROUP_NOT_FOUND, "group not found")
        self.audit.record("group_update", {"id": group_id})
        return {"group": group}

    def _groups_delete(self, params: dict) -> dict:
        group_id = params.get("id")
        if not isinstance(group_id, str) or not group_id:
            raise RpcError(INVALID_PARAMS, "id is required")
        if not self.groups.delete(group_id):
            raise RpcError(GROUP_NOT_FOUND, "group not found")
        self.audit.record("group_delete", {"id": group_id})
        return {"ok": True}

    def _group_emit(self, session_id: str, group_id: str):
        """Per-session emit that stamps group_id on turn_start/turn_end."""
        base = self.make_emit(session_id)

        def emit(kind: str, data: dict | None = None) -> None:
            payload = dict(data or {})
            if kind in ("turn_start", "turn_end"):
                payload["group_id"] = group_id
            base(kind, payload)

        return emit

    def run_roundtable(
        self, group_id: str, task: str, turn_ids: list[str] | None = None
    ) -> list[str]:
        """Synchronous roundtable execution (serial, shared discussion)."""
        runner = RoundtableRunner(
            self.groups,
            self._make_loop,
            lambda sid: self._group_emit(sid, group_id),
            config=self.config,
        )
        try:
            done_ids = runner.run(group_id, task, turn_ids)
        except GroupNotFound:
            raise RpcError(GROUP_NOT_FOUND, "group not found")
        except GroupValidationError as exc:
            raise RpcError(INVALID_PARAMS, str(exc))
        self.audit.record(
            "roundtable",
            {"group_id": group_id, "task": task[:200], "turn_ids": done_ids},
        )
        return done_ids

    def _roundtable_worker(self, group_id: str, task: str, turn_ids: list[str]) -> None:
        try:
            self.run_roundtable(group_id, task, turn_ids)
        except Exception as exc:  # noqa: BLE001 - report over the event stream
            group = self.groups.get(group_id) or {}
            members = group.get("session_ids") or []
            if members:
                self.make_emit(members[0])(
                    "error",
                    {"message": f"roundtable failed: {exc}"[:500], "code": "roundtable_error"},
                )

    def _groups_roundtable(self, params: dict) -> dict:
        group_id = params.get("group_id")
        task = params.get("task")
        if not isinstance(group_id, str) or not group_id:
            raise RpcError(INVALID_PARAMS, "group_id is required")
        if not isinstance(task, str) or not task.strip():
            raise RpcError(INVALID_PARAMS, "task is required")
        group = self.groups.get(group_id)
        if group is None:
            raise RpcError(GROUP_NOT_FOUND, "group not found")
        members = list(group["session_ids"])
        max_members = self.groups.max_members()
        if not (MIN_MEMBERS <= len(members) <= max_members):
            raise RpcError(
                INVALID_PARAMS, f"小组需要 {MIN_MEMBERS} 至 {max_members} 名成员"
            )
        # pre-announce turn ids, execute serially in the background
        turn_ids = [f"turn-{uuid.uuid4().hex[:12]}" for _ in members]
        thread = threading.Thread(
            target=self._roundtable_worker,
            args=(group_id, task.strip(), turn_ids),
            daemon=True,
            name=f"roundtable-{group_id}",
        )
        self._roundtable_threads.append(thread)
        thread.start()
        self.audit.record("roundtable_accepted", {"group_id": group_id, "turn_ids": turn_ids})
        return {"accepted": True, "turn_ids": turn_ids}

    def _trace_list(self, params: dict) -> dict:
        session_id = params.get("session_id")
        if not isinstance(session_id, str) or not session_id:
            raise RpcError(INVALID_PARAMS, "session_id is required")
        try:
            limit = int(params.get("limit") or 100)
        except (TypeError, ValueError):
            raise RpcError(INVALID_PARAMS, "limit must be an integer")
        try:
            events = read_trace(self.config.traces_dir, session_id, limit=limit)
        except ValueError:
            raise RpcError(INVALID_PARAMS, "invalid session_id")
        return {"events": events}

    def _approval_respond(self, params: dict) -> dict:
        call_id = params.get("call_id")
        approved = params.get("approved")
        if not isinstance(call_id, str) or not call_id:
            raise RpcError(INVALID_PARAMS, "call_id is required")
        if not isinstance(approved, bool):
            raise RpcError(INVALID_PARAMS, "approved must be a boolean")
        ok = self.respond_approval(call_id, approved)
        self.audit.record(
            "approval_respond",
            {"call_id": call_id, "approved": approved, "matched": ok},
        )
        return {"ok": bool(ok)}


# ----------------------------------------------------------------------
def _serve_request(kernel: Kernel, req_id, method: str, params: dict) -> None:
    try:
        result = kernel.handle(method, params)
        kernel.send_result(req_id, result)
    except RpcError as exc:
        kernel.send_error(req_id, exc.code, exc.message)
    except Exception as exc:  # keep the server alive on handler bugs
        traceback.print_exc(file=sys.stderr)
        kernel.send_error(req_id, INTERNAL_ERROR, f"{type(exc).__name__}: {exc}")


def serve_stdio(kernel: Kernel | None = None) -> None:
    """Run the NDJSON JSON-RPC server on stdin/stdout until EOF."""
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

    kernel = kernel or Kernel()
    print(f"moonstride kernel {__version__} ready", file=sys.stderr, flush=True)

    threads: list[threading.Thread] = []
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            kernel.send_error(None, PARSE_ERROR, "parse error")
            continue
        if not isinstance(request, dict):
            kernel.send_error(None, INVALID_REQUEST, "invalid request")
            continue

        req_id = request.get("id")
        if req_id is None:
            continue  # notification: nothing to answer
        method = request.get("method")
        params = request.get("params") or {}
        if not isinstance(method, str):
            kernel.send_error(req_id, INVALID_REQUEST, "missing method")
            continue
        if not isinstance(params, dict):
            kernel.send_error(req_id, INVALID_PARAMS, "params must be an object")
            continue

        thread = threading.Thread(
            target=_serve_request,
            args=(kernel, req_id, method, params),
            daemon=True,
            name=f"rpc-{method}",
        )
        threads.append(thread)
        thread.start()

    # EOF: drain in-flight request threads before exiting
    for thread in threads:
        thread.join(timeout=30)
    kernel.memory.close()
    print("moonstride kernel exiting", file=sys.stderr, flush=True)
