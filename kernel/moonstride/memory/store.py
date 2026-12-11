"""SQLite memory store with FTS5 full-text index (synced via triggers)."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import sqlite3
from pathlib import Path

VALID_TYPES = ("working", "episodic", "semantic", "procedural")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS memories (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    type         TEXT NOT NULL CHECK (type IN ('working','episodic','semantic','procedural')),
    content      TEXT NOT NULL,
    summary      TEXT,
    source       TEXT,
    confidence   REAL NOT NULL DEFAULT 1.0,
    importance   REAL NOT NULL DEFAULT 0.5,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    last_access  TEXT,
    access_count INTEGER NOT NULL DEFAULT 0,
    metadata     TEXT NOT NULL DEFAULT '{}',
    content_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(type);
CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(content_hash);
"""

_TRIGGERS = """
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, summary)
    VALUES (new.id, new.content, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, summary)
    VALUES ('delete', old.id, old.content, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, summary)
    VALUES ('delete', old.id, old.content, old.summary);
    INSERT INTO memories_fts(rowid, content, summary)
    VALUES (new.id, new.content, new.summary);
END;
"""


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def normalize_text(text: str) -> str:
    """Lowercase, strip punctuation, collapse whitespace — for hashing."""
    lowered = (text or "").lower()
    stripped = re.sub(r"[^\w\s\u4e00-\u9fff]", " ", lowered)
    return re.sub(r"\s+", " ", stripped).strip()


def content_hash(text: str) -> str:
    return hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()


class MemoryStore:
    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(_SCHEMA)
        # migration: DBs created before the importance column exist without it
        cols = {
            str(r["name"])
            for r in self.conn.execute("PRAGMA table_info(memories)").fetchall()
        }
        if "importance" not in cols:
            self.conn.execute(
                "ALTER TABLE memories ADD COLUMN importance REAL NOT NULL DEFAULT 0.5"
            )
            self.conn.commit()
        try:
            self.conn.execute(
                "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5("
                "content, summary, content='memories', content_rowid='id', "
                "tokenize='trigram')"
            )
        except sqlite3.OperationalError:
            # very old sqlite without trigram tokenizer
            self.conn.execute(
                "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5("
                "content, summary, content='memories', content_rowid='id')"
            )
        self.conn.executescript(_TRIGGERS)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    # ------------------------------------------------------------------
    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict:
        d = dict(row)
        try:
            d["metadata"] = json.loads(d.get("metadata") or "{}")
        except json.JSONDecodeError:
            d["metadata"] = {}
        return d

    def put(
        self,
        type: str,
        content: str,
        summary: str | None = None,
        source: str | None = None,
        confidence: float = 1.0,
        metadata: dict | None = None,
        created_at: str | None = None,
        access_count: int = 0,
        importance: float | None = None,
    ) -> int:
        if type not in VALID_TYPES:
            raise ValueError(f"invalid memory type: {type}")
        if not content or not content.strip():
            raise ValueError("content must be non-empty")
        # secrets never enter long-term memory (lazy import: filter->store cycle)
        from moonstride.memory.filter import is_sensitive

        if is_sensitive(content) or is_sensitive(summary or ""):
            raise ValueError("sensitive content rejected")
        now = _now()
        created = created_at or now
        cur = self.conn.execute(
            "INSERT INTO memories (type, content, summary, source, confidence,"
            " importance, created_at, updated_at, last_access, access_count,"
            " metadata, content_hash)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                type,
                content,
                summary,
                source,
                float(confidence),
                float(0.5 if importance is None else max(0.0, min(float(importance), 1.0))),
                created,
                now,
                None,
                int(access_count),
                json.dumps(metadata or {}, ensure_ascii=False),
                content_hash(content),
            ),
        )
        self.conn.commit()
        return int(cur.lastrowid)

    def get(self, mem_id: int) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM memories WHERE id = ?", (mem_id,)
        ).fetchone()
        return self._row_to_dict(row) if row else None

    def update(self, mem_id: int, **fields) -> bool:
        allowed = {"type", "content", "summary", "source", "confidence", "importance", "metadata"}
        sets, values = [], []
        for key, value in fields.items():
            if key not in allowed:
                raise ValueError(f"cannot update field: {key}")
            if key == "metadata":
                value = json.dumps(value or {}, ensure_ascii=False)
            sets.append(f"{key} = ?")
            values.append(value)
        if not sets:
            return False
        sets.append("updated_at = ?")
        values.append(_now())
        values.append(mem_id)
        cur = self.conn.execute(
            f"UPDATE memories SET {', '.join(sets)} WHERE id = ?", values
        )
        self.conn.commit()
        return cur.rowcount > 0

    def forget(self, mem_id: int) -> bool:
        cur = self.conn.execute("DELETE FROM memories WHERE id = ?", (mem_id,))
        self.conn.commit()
        return cur.rowcount > 0

    def bump_access(self, mem_ids: list[int]) -> None:
        if not mem_ids:
            return
        now = _now()
        for mem_id in mem_ids:
            self.conn.execute(
                "UPDATE memories SET access_count = access_count + 1, last_access = ?"
                " WHERE id = ?",
                (now, mem_id),
            )
        self.conn.commit()

    def count(self, type: str | None = None) -> int:
        if type:
            row = self.conn.execute(
                "SELECT COUNT(*) AS n FROM memories WHERE type = ?", (type,)
            ).fetchone()
        else:
            row = self.conn.execute("SELECT COUNT(*) AS n FROM memories").fetchone()
        return int(row["n"])

    def list(
        self, type: str | None = None, limit: int = 50, offset: int = 0
    ) -> tuple[list[dict], int]:
        where = "WHERE type = ?" if type else ""
        params: list = [type] if type else []
        total = int(
            self.conn.execute(
                f"SELECT COUNT(*) AS n FROM memories {where}", params
            ).fetchone()["n"]
        )
        rows = self.conn.execute(
            f"SELECT * FROM memories {where} ORDER BY created_at DESC, id DESC"
            " LIMIT ? OFFSET ?",
            params + [int(limit), int(offset)],
        ).fetchall()
        return [self._row_to_dict(r) for r in rows], total

    def all_rows(self) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM memories ORDER BY id ASC"
        ).fetchall()
        return [self._row_to_dict(r) for r in rows]
