"""Security audit log: audit/audit-YYYYMMDD.jsonl, one JSON object per line.

Records every tool call, approval decision and memory write.
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="milliseconds")


class AuditLog:
    def __init__(self, audit_dir: str | Path):
        self.dir = Path(audit_dir)
        self.dir.mkdir(parents=True, exist_ok=True)

    def _file(self) -> Path:
        stamp = dt.datetime.now().strftime("%Y%m%d")
        return self.dir / f"audit-{stamp}.jsonl"

    def record(self, kind: str, data: dict | None = None) -> dict:
        entry = {"ts": _now(), "kind": kind, **(data or {})}
        with open(self._file(), "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def read_day(self, day: str | None = None) -> list[dict]:
        stamp = day or dt.datetime.now().strftime("%Y%m%d")
        path = self.dir / f"audit-{stamp}.jsonl"
        if not path.exists():
            return []
        events = []
        with open(path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line:
                    try:
                        events.append(json.loads(line))
                    except json.JSONDecodeError:
                        continue
        return events
