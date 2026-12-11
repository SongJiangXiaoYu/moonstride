"""Evolution event log: the audit trail of self-improvement.

Every automatic change to the kernel's own behaviour (skill promotion /
retirement / application, memory consolidation, behaviour tuning) appends one
event here. ``evolution/list`` serves this log to the UI. Kinds are fixed by
docs/rpc-protocol.md::

    skill_promoted | skill_retired | skill_applied
    memory_consolidated | behavior_tuned

Storage: one JSONL file (default ``<config>/evolution.jsonl``), one event per
line — append-only, survives restarts, ids are 1-based line numbers.
"""

from __future__ import annotations

import datetime as dt
import json
import threading
from pathlib import Path

KINDS = (
    "skill_promoted",
    "skill_retired",
    "skill_applied",
    "memory_consolidated",
    "behavior_tuned",
)
DEFAULT_LIMIT = 50


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


class EvolutionLog:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _count_lines(self) -> int:
        if not self.path.exists():
            return 0
        n = 0
        with open(self.path, "r", encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    n += 1
        return n

    def record(self, kind: str, summary: str, evidence: str = "") -> dict:
        """Append one event; returns the stored event dict."""
        if kind not in KINDS:
            raise ValueError(f"invalid evolution kind: {kind}")
        with self._lock:
            entry = {
                "id": self._count_lines() + 1,
                "kind": kind,
                "summary": str(summary)[:500],
                "evidence": str(evidence)[:1000],
                "created_at": _now(),
            }
            with open(self.path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def list(self, limit: int = DEFAULT_LIMIT) -> list[dict]:
        """Newest-first event list, each ``{id, kind, summary, evidence, created_at}``."""
        if not self.path.exists():
            return []
        events: list[dict] = []
        with open(self.path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(entry, dict) and entry.get("kind"):
                    events.append(
                        {
                            "id": int(entry.get("id") or 0),
                            "kind": str(entry.get("kind")),
                            "summary": str(entry.get("summary") or ""),
                            "evidence": str(entry.get("evidence") or ""),
                            "created_at": str(entry.get("created_at") or ""),
                        }
                    )
        events.sort(key=lambda e: (e["created_at"], e["id"]), reverse=True)
        limit = max(1, int(limit))
        return events[:limit]
