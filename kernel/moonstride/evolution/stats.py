"""Turn statistics and the behaviour-tuning signal.

Every turn appends one record (status, usage, cost, tool retries, tool error
signatures) to ``<config>/stats.json``. The aggregate (turn success rate,
average tool retries, token/cost totals) is recomputed on write — this is the
``stats`` the trace layer feeds.

Behaviour tuning reads the recent turns: when the last two *failed* turns
failed on the same tool error signature ``(tool, kind)``, the caller should
write an "避坑提示" semantic memory and record a ``behavior_tuned`` event.
"""

from __future__ import annotations

import datetime as dt
import json
import threading
from pathlib import Path

RECENT_TURNS_KEPT = 100


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


class StatsTracker:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._data = self._load()

    def _load(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        data.setdefault("turns", [])
        data.setdefault("aggregate", {})
        return data

    def _save(self) -> None:
        with self._lock:
            self.path.write_text(
                json.dumps(self._data, ensure_ascii=False, indent=1), encoding="utf-8"
            )

    # ------------------------------------------------------------------
    def record_turn(
        self,
        turn_id: str,
        status: str,
        *,
        achieved: bool = True,
        usage: dict | None = None,
        cost_usd: float = 0.0,
        tool_retries: int = 0,
        tool_errors: list[tuple[str, str]] | None = None,
    ) -> dict:
        usage = usage or {}
        record = {
            "turn_id": turn_id,
            "status": status,
            "achieved": bool(achieved),
            "at": _now(),
            "input_tokens": int(usage.get("input_tokens") or 0),
            "output_tokens": int(usage.get("output_tokens") or 0),
            "cost_usd": round(float(cost_usd), 6),
            "tool_retries": int(tool_retries),
            "tool_errors": [[str(t), str(k)] for t, k in (tool_errors or [])],
        }
        self._data["turns"].append(record)
        self._data["turns"] = self._data["turns"][-RECENT_TURNS_KEPT:]
        turns = self._data["turns"]
        done = [t for t in turns if t.get("achieved")]
        self._data["aggregate"] = {
            "turns": len(turns),
            "success_rate": round(len(done) / len(turns), 4) if turns else 0.0,
            "avg_tool_retries": round(
                sum(int(t.get("tool_retries") or 0) for t in turns) / len(turns), 4
            )
            if turns
            else 0.0,
            "total_input_tokens": sum(int(t.get("input_tokens") or 0) for t in turns),
            "total_output_tokens": sum(int(t.get("output_tokens") or 0) for t in turns),
            "total_cost_usd": round(sum(float(t.get("cost_usd") or 0.0) for t in turns), 6),
        }
        self._save()
        return record

    def aggregate(self) -> dict:
        return dict(self._data.get("aggregate") or {})

    def recent(self, n: int = 2) -> list[dict]:
        return list(self._data.get("turns") or [])[-max(1, int(n)):]

    def repeated_failure_signature(self, window: int = 2) -> tuple[str, str] | None:
        """Same tool-error signature on the last *window* failed turns."""
        turns = self.recent(window)
        if len(turns) < window:
            return None
        signatures: list[set[tuple[str, str]]] = []
        for turn in turns:
            if turn.get("achieved"):
                return None
            errors = { (str(t), str(k)) for t, k in (turn.get("tool_errors") or []) }
            if not errors:
                return None
            signatures.append(errors)
        shared = set.intersection(*signatures)
        return sorted(shared)[0] if shared else None
