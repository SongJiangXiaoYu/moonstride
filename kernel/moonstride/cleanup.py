"""Auto cleanup (config.auto_cleanup): retention + size caps.

Runs at kernel startup and at most once per calendar day after ``turn_end``.
Retention mapping (documented in docs/rpc-protocol.md):

- ``backups_days``      episodic memories + trace/audit files retention (days)
- ``cache_days``        cache + temp files retention (days)
- ``screenshots_max_mb`` size cap for cache/ and screenshots/ dirs (oldest out)

Every pass returns honest counts; nothing is faked when a directory is empty.
"""

from __future__ import annotations

import datetime as dt
import json
import time
from pathlib import Path


def _days(value, default: int) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return default


class AutoCleanup:
    def __init__(self, config, memory=None, workspace=None):
        self.config = config
        self.memory = memory
        self.workspace = workspace or (config.workspace_dir if config else None)
        self.state_path = (
            config.base_dir / "cleanup_state.json" if config is not None else None
        )

    # ------------------------------------------------------------------
    def maybe_run(self, force: bool = False) -> dict | None:
        """Run at most once per day (unless *force*); None when skipped."""
        if self.state_path is None:
            return None
        today = dt.date.today().isoformat()
        last = ""
        try:
            last = json.loads(self.state_path.read_text(encoding="utf-8")).get("last_run", "")
        except (OSError, json.JSONDecodeError, AttributeError):
            last = ""
        if not force and last == today:
            return None
        result = self.run()
        try:
            self.state_path.write_text(
                json.dumps({"last_run": today}, ensure_ascii=False), encoding="utf-8"
            )
        except OSError:
            pass
        return result

    # ------------------------------------------------------------------
    def run(self) -> dict:
        backups_days = _days(
            self.config.get("auto_cleanup", "backups_days", default=30), 30
        )
        cache_days = _days(self.config.get("auto_cleanup", "cache_days", default=7), 7)
        try:
            size_cap_mb = float(
                self.config.get("auto_cleanup", "screenshots_max_mb", default=100) or 100
            )
        except (TypeError, ValueError):
            size_cap_mb = 100.0
        size_cap = max(0.0, size_cap_mb) * 1024 * 1024

        stats = {
            "episodic_deleted": 0,
            "traces_deleted": 0,
            "cache_deleted": 0,
            "screenshots_deleted": 0,
        }
        stats["episodic_deleted"] = self._clean_episodic(backups_days)
        stats["traces_deleted"] = self._clean_dir_by_age(
            self.config.base_dir / "traces", backups_days
        )
        audit = self.config.base_dir / "audit"
        stats["traces_deleted"] += self._clean_dir_by_age(audit, backups_days)
        cache = self.config.base_dir / "cache"
        stats["cache_deleted"] = self._clean_dir_by_age(cache, cache_days)
        if self.workspace is not None:
            stats["cache_deleted"] += self._clean_dir_by_age(
                Path(self.workspace) / "tmp", cache_days
            )
        # size caps: cache/ and screenshots/ dirs
        stats["cache_deleted"] += self._clean_dir_by_size(cache, size_cap)
        if self.workspace is not None:
            stats["screenshots_deleted"] = self._clean_dir_by_size(
                Path(self.workspace) / "screenshots", size_cap
            )
        return stats

    # ------------------------------------------------------------------
    def _clean_episodic(self, days: int) -> int:
        if self.memory is None or days <= 0:
            return 0
        cutoff = (dt.datetime.now() - dt.timedelta(days=days)).isoformat(timespec="seconds")
        deleted = 0
        for row in self.memory.all_rows():
            if row.get("type") != "episodic":
                continue
            created = str(row.get("created_at") or "")
            if created and created < cutoff:
                if self.memory.forget(int(row["id"])):
                    deleted += 1
        return deleted

    def _clean_dir_by_age(self, directory: Path, days: int) -> int:
        if days <= 0 or not directory.exists():
            return 0
        cutoff = time.time() - days * 86400
        deleted = 0
        for path in directory.rglob("*"):
            if not path.is_file():
                continue
            try:
                if path.stat().st_mtime < cutoff:
                    path.unlink()
                    deleted += 1
            except OSError:
                continue
        return deleted

    def _clean_dir_by_size(self, directory: Path, cap_bytes: float) -> int:
        if cap_bytes <= 0 or not directory.exists():
            return 0
        files = []
        total = 0.0
        for path in directory.rglob("*"):
            if path.is_file():
                try:
                    stat = path.stat()
                except OSError:
                    continue
                files.append((stat.st_mtime, stat.st_size, path))
                total += stat.st_size
        if total <= cap_bytes:
            return 0
        deleted = 0
        for _mtime, size, path in sorted(files):  # oldest first
            if total <= cap_bytes:
                break
            try:
                path.unlink()
                total -= size
                deleted += 1
            except OSError:
                continue
        return deleted
