"""Per-session JSONL trace log: traces/<session_id>.jsonl."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from moonstride.config import safe_id


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="milliseconds")


class Trace:
    def __init__(self, traces_dir: str | Path, session_id: str):
        safe_id(session_id)
        self.dir = Path(traces_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.session_id = session_id
        self.path = self.dir / f"{session_id}.jsonl"

    def log(self, kind: str, data: dict | None = None) -> dict:
        entry = {"ts": _now(), "kind": kind, "data": data or {}}
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry


def read_trace(traces_dir: str | Path, session_id: str, limit: int = 100) -> list[dict]:
    safe_id(session_id)
    path = Path(traces_dir) / f"{session_id}.jsonl"
    if not path.exists():
        return []
    events: list[dict] = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    if limit and len(events) > limit:
        events = events[-limit:]
    return events
