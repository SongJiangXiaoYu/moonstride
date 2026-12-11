"""Roundtable groups (圆桌小组): real cross-session collaboration.

A group is an ordered list of 2..6 sessions — member order is the speaking
order — persisted in ``<config>/groups.json``. Two collaboration modes:

1. **圆桌 (roundtable)** — one task, members speak strictly serially. Each
   member's prompt carries the task plus a ``【圆桌讨论记录】`` block holding
   every earlier member's output from *this* roundtable (full text, token
   budget truncated), while its own session memory recall works as usual.
2. **常规互通 (shared context)** — any ordinary ``session/prompt`` of a group
   member injects a ``【圆桌小组·共享上下文】`` block with the latest
   assistant outputs of the group's other sessions (<= 2 entries, token
   budget truncated), so group sessions stay mutually aware even outside a
   roundtable.

All cross-session text passes the sensitive filter
(:func:`moonstride.memory.filter.strip_sensitive`) before injection.
"""

from __future__ import annotations

import datetime as dt
import json
import threading
import uuid
from pathlib import Path

MIN_MEMBERS = 2
MAX_MEMBERS = 6
ROUNDTABLE_BUDGET_CHARS = 2000
ROUNDTABLE_ENTRY_MAX_CHARS = 800
SHARED_CONTEXT_MAX_ENTRIES = 2
SHARED_CONTEXT_BUDGET_CHARS = 1200
SHARED_ENTRY_MAX_CHARS = 400


class GroupNotFound(Exception):
    """Raised for unknown group ids (maps to RPC -32021)."""


class GroupValidationError(ValueError):
    """Raised for invalid names / members / tasks (maps to RPC -32602)."""


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def _validate_members(session_ids, max_members: int = MAX_MEMBERS) -> list[str]:
    if not isinstance(session_ids, (list, tuple)):
        raise GroupValidationError("session_ids must be a list of strings")
    out: list[str] = []
    for sid in session_ids:
        if not isinstance(sid, str) or not sid:
            raise GroupValidationError("session_ids must be a list of strings")
        if sid not in out:
            out.append(sid)
    max_members = max(MIN_MEMBERS, min(int(max_members), MAX_MEMBERS))
    if len(out) < MIN_MEMBERS or len(out) > max_members:
        raise GroupValidationError(f"小组需要 {MIN_MEMBERS} 至 {max_members} 名成员")
    return out


def sanitize(text: str) -> str:
    from moonstride.memory.filter import strip_sensitive

    return strip_sensitive(text or "")


def format_roundtable_block(entries: list[dict]) -> str:
    """``【圆桌讨论记录】`` block: earlier members' outputs, in speaking order.

    Each entry is ``{session_id, text}`` (the member's latest output). Full
    text with per-entry and total budget truncation, sensitive lines stripped.
    """
    lines: list[str] = []
    used = 0
    for entry in entries:
        text = sanitize(str(entry.get("text") or "")).strip()
        if not text:
            continue
        text = text[:ROUNDTABLE_ENTRY_MAX_CHARS]
        line = f"- {entry.get('session_id')}：{text}"
        if used + len(line) > ROUNDTABLE_BUDGET_CHARS:
            lines.append(f"- {entry.get('session_id')}：…（发言超出预算，已截断）")
            break
        used += len(line)
        lines.append(line)
    if not lines:
        return ""
    return "【圆桌讨论记录】（小组此前成员的发言，按发言顺序）\n" + "\n".join(lines)


def format_shared_block(entries: list[dict]) -> str:
    """``【圆桌小组·共享上下文】`` block: latest outputs of other sessions."""
    lines: list[str] = []
    used = 0
    for entry in entries[:SHARED_CONTEXT_MAX_ENTRIES]:
        text = sanitize(str(entry.get("text") or "")).strip()
        if not text:
            continue
        text = text[:SHARED_ENTRY_MAX_CHARS]
        line = f"- {entry.get('session_id')}：{text}"
        if used + len(line) > SHARED_CONTEXT_BUDGET_CHARS:
            break
        used += len(line)
        lines.append(line)
    if not lines:
        return ""
    return "【圆桌小组·共享上下文】\n" + "\n".join(lines)


class GroupsStore:
    """``groups.json`` persistence: {id, name, session_ids, created_at}."""

    def __init__(self, path: str | Path, sessions=None, config=None):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.sessions = sessions  # SessionStore, used to validate session ids
        self.config = config  # agents.roundtable_max overrides the fixed cap
        self._lock = threading.Lock()

    def max_members(self) -> int:
        """Group size cap: ``agents.roundtable_max`` (clamped to 2..6)."""
        configured = MAX_MEMBERS
        if self.config is not None:
            try:
                configured = int(
                    self.config.get("agents", "roundtable_max", default=MAX_MEMBERS)
                    or MAX_MEMBERS
                )
            except (TypeError, ValueError):
                configured = MAX_MEMBERS
        return max(MIN_MEMBERS, min(configured, MAX_MEMBERS))

    # ------------------------------------------------------------------
    def _load(self) -> list[dict]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
        groups = data.get("groups") if isinstance(data, dict) else None
        return groups if isinstance(groups, list) else []

    def _save(self, groups: list[dict]) -> None:
        with self._lock:
            self.path.write_text(
                json.dumps({"groups": groups}, ensure_ascii=False, indent=1),
                encoding="utf-8",
            )

    @staticmethod
    def _item(group: dict) -> dict:
        return {
            "id": str(group.get("id") or ""),
            "name": str(group.get("name") or ""),
            "session_ids": [str(s) for s in (group.get("session_ids") or [])],
            "created_at": str(group.get("created_at") or ""),
        }

    # ------------------------------------------------------------------
    def _check_sessions(self, session_ids: list[str]) -> None:
        if self.sessions is None:
            return
        for sid in session_ids:
            if not self.sessions.exists(sid):
                raise GroupValidationError(f"unknown session_id: {sid}")

    def list(self) -> list[dict]:
        items = [self._item(g) for g in self._load()]
        items.sort(key=lambda g: (g["created_at"], g["id"]))
        return items

    def get(self, group_id: str) -> dict | None:
        if not isinstance(group_id, str) or not group_id:
            return None
        for group in self._load():
            if str(group.get("id")) == group_id:
                return self._item(group)
        return None

    def create(self, name: str, session_ids=None) -> dict:
        if not isinstance(name, str) or not name.strip():
            raise GroupValidationError("name is required")
        members = _validate_members(
            [] if session_ids is None else session_ids, self.max_members()
        )
        self._check_sessions(members)
        group = {
            "id": "grp-" + uuid.uuid4().hex[:12],
            "name": name.strip()[:120],
            "session_ids": members,
            "created_at": _now(),
        }
        groups = self._load()
        groups.append(group)
        self._save(groups)
        return self._item(group)

    def update(self, group_id: str, name=None, session_ids=None) -> dict | None:
        groups = self._load()
        for group in groups:
            if str(group.get("id")) != group_id:
                continue
            if name is not None:
                if not isinstance(name, str) or not name.strip():
                    raise GroupValidationError("name is required")
                group["name"] = name.strip()[:120]
            if session_ids is not None:
                members = _validate_members(session_ids, self.max_members())
                self._check_sessions(members)
                group["session_ids"] = members
            self._save(groups)
            return self._item(group)
        return None

    def delete(self, group_id: str) -> bool:
        groups = self._load()
        kept = [g for g in groups if str(g.get("id")) != group_id]
        if len(kept) == len(groups):
            return False
        self._save(kept)
        return True

    # ------------------------------------------------------------------
    def groups_for_session(self, session_id: str) -> list[dict]:
        return [
            self._item(g)
            for g in self._load()
            if session_id in [str(s) for s in (g.get("session_ids") or [])]
        ]

    def shared_context(self, session_id: str) -> list[dict]:
        """Latest assistant outputs of the group's other sessions (<= 2).

        Entries are ``{session_id, text, ts}`` — one per other session (its
        newest non-empty assistant message), newest first, capped at 2.
        """
        if self.sessions is None:
            return []
        others: dict[str, dict] = {}
        for group in self.groups_for_session(session_id):
            for sid in group["session_ids"]:
                if sid == session_id or sid in others:
                    continue
                data = self.sessions.load(sid) or {}
                for message in reversed(data.get("messages") or []):
                    if message.get("role") != "assistant":
                        continue
                    text = str(message.get("content") or "").strip()
                    if not text:
                        continue
                    others[sid] = {
                        "session_id": sid,
                        "text": text,
                        "ts": str(message.get("ts") or ""),
                    }
                    break
        entries = sorted(
            others.values(), key=lambda e: (e["ts"], e["session_id"]), reverse=True
        )
        return entries[:SHARED_CONTEXT_MAX_ENTRIES]


# ----------------------------------------------------------------------
class RoundtableRunner:
    """Executes one roundtable strictly serially, sharing the discussion.

    ``make_loop()`` returns an AgentLoop-like object (``run(session_id, text,
    emit, turn_id=..., task_text=...) -> result with .final_text``) and
    ``make_emit(session_id)`` returns the per-session event sink.

    With ``config.agents.coordinator`` on, a coordinator turn runs first and
    produces a division-of-labour plan; every member prompt then carries
    「你的分工：…」.
    """

    def __init__(self, groups: GroupsStore, make_loop, make_emit, config=None):
        self.groups = groups
        self.make_loop = make_loop
        self.make_emit = make_emit
        self.config = config

    def _run_coordinator(self, members: list[str], task: str) -> tuple[dict, str]:
        """Coordinator turn -> ({session_id: assignment}, plan_text)."""
        sessions = self.groups.sessions
        if sessions is not None:
            coord_session = sessions.create(title=f"协调者·{task[:16]}")["session_id"]
        else:
            coord_session = members[0]
        coord_task = (
            "你是圆桌协调者。请为下列成员分工，每人一行，格式「<session_id>：<分工>」。\n"
            + "\n".join(f"- {sid}" for sid in members)
            + f"\n\n任务：{task}"
        )
        loop = self.make_loop()
        result = loop.run(
            coord_session,
            coord_task,
            self.make_emit(coord_session),
            turn_id=f"turn-{uuid.uuid4().hex[:12]}",
            task_text=task,
            group_context=False,
        )
        plan = str(getattr(result, "final_text", "") or "")
        assignments: dict[str, str] = {}
        for line in plan.splitlines():
            line = line.strip()
            for sid in members:
                if sid in line and sid not in assignments:
                    _, _, tail = line.partition(sid)
                    tail = tail.lstrip("：: ").strip()
                    if tail:
                        assignments[sid] = tail[:200]
        for sid in members:
            assignments.setdefault(sid, plan.strip()[:300] or "（协调者未给出明确分工）")
        return assignments, plan

    def run(
        self, group_id: str, task: str, turn_ids: list[str] | None = None
    ) -> list[str]:
        group = self.groups.get(group_id)
        if group is None:
            raise GroupNotFound(group_id)
        members = list(group["session_ids"])
        _validate_members(members, self.groups.max_members())  # defense in depth
        if not isinstance(task, str) or not task.strip():
            raise GroupValidationError("task is required")
        if turn_ids is not None and len(turn_ids) != len(members):
            raise GroupValidationError("turn_ids must match member count")
        if turn_ids is None:
            turn_ids = [f"turn-{uuid.uuid4().hex[:12]}" for _ in members]

        coordinator_on = False
        if self.config is not None:
            coordinator_on = bool(self.config.get("agents", "coordinator", default=False))
        assignments: dict[str, str] = {}
        if coordinator_on:
            assignments, _plan = self._run_coordinator(members, task.strip())

        outputs: list[dict] = []
        for index, session_id in enumerate(members):
            block = format_roundtable_block(outputs)
            prompt = f"{task.strip()}\n\n{block}" if block else task.strip()
            assignment = assignments.get(session_id)
            if assignment:
                prompt += f"\n\n你的分工：{assignment}"
            loop = self.make_loop()
            result = loop.run(
                session_id,
                prompt,
                self.make_emit(session_id),
                turn_id=turn_ids[index],
                task_text=task.strip(),
                group_context=False,
            )
            outputs.append(
                {
                    "session_id": session_id,
                    "text": str(getattr(result, "final_text", "") or ""),
                }
            )
        return turn_ids
