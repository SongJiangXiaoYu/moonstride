"""Hybrid memory retrieval.

score = FTS relevance * confidence * exp(-age_days / 30) * (1 + log(1 + access_count))

The access-count boost is offset by +1 so that never-accessed memories do not
score zero (log(1+0) == 0 would collapse all fresh memories to a tie).

FTS5 with the trigram tokenizer matches substrings (CJK friendly); queries
shorter than 3 characters, or queries whose FTS syntax fails, fall back to a
LIKE scan.
"""

from __future__ import annotations

import datetime as dt
import math
import sqlite3

from moonstride.memory.store import MemoryStore

MAX_AGE_DAYS = 3650.0


def _age_days(created_at: str | None) -> float:
    if not created_at:
        return 0.0
    try:
        created = dt.datetime.fromisoformat(created_at)
    except ValueError:
        return 0.0
    delta = dt.datetime.now() - created
    return max(0.0, min(delta.total_seconds() / 86400.0, MAX_AGE_DAYS))


def score_row(row: dict, relevance: float) -> float:
    freshness = math.exp(-_age_days(row.get("created_at")) / 30.0)
    confidence = max(0.0, min(float(row.get("confidence") or 0.0), 1.0))
    access_boost = 1.0 + math.log(1.0 + max(0, int(row.get("access_count") or 0)))
    return relevance * confidence * freshness * access_boost


def _fts_query(query: str) -> str:
    tokens = [t.replace('"', "") for t in query.split() if t.strip()]
    return " OR ".join(f'"{t}"' for t in tokens)


def _like_rows(store: MemoryStore, query: str, type: str | None, limit: int) -> list[dict]:
    pattern = f"%{query.strip()}%"
    where = "(content LIKE ? OR IFNULL(summary,'') LIKE ?)"
    params: list = [pattern, pattern]
    if type:
        where += " AND type = ?"
        params.append(type)
    rows = store.conn.execute(
        f"SELECT * FROM memories WHERE {where} ORDER BY created_at DESC, id DESC LIMIT ?",
        params + [max(1, int(limit))],
    ).fetchall()
    return [store._row_to_dict(r) for r in rows]


def search(
    store: MemoryStore,
    query: str,
    type: str | None = None,
    limit: int = 5,
) -> list[dict]:
    """Ranked memory search; bumps access counters for returned rows."""
    query = (query or "").strip()
    if not query:
        return []
    limit = max(1, int(limit))

    rows: list[dict] = []
    matched = False
    fts = _fts_query(query)
    if fts and len(query) >= 3:
        sql = (
            "SELECT m.*, bm25(memories_fts) AS rank FROM memories_fts "
            "JOIN memories m ON m.id = memories_fts.rowid "
            "WHERE memories_fts MATCH ?"
        )
        params: list = [fts]
        if type:
            sql += " AND m.type = ?"
            params.append(type)
        sql += " ORDER BY rank LIMIT ?"
        params.append(limit * 4)
        try:
            raw = store.conn.execute(sql, params).fetchall()
            for r in raw:
                row = store._row_to_dict(r)
                row.pop("rank", None)
                relevance = max(0.0, -float(r["rank"]))
                row["score"] = score_row(row, 1.0 + relevance)
                rows.append(row)
            matched = True
        except sqlite3.OperationalError:
            matched = False  # FTS syntax error -> LIKE fallback

    if not matched:
        rows = []
        for row in _like_rows(store, query, type, limit * 4):
            row["score"] = score_row(row, 1.0)
            rows.append(row)

    rows.sort(key=lambda r: r["score"], reverse=True)
    rows = rows[:limit]
    store.bump_access([int(r["id"]) for r in rows])
    return [
        {
            "id": r["id"],
            "type": r["type"],
            "content": r["content"],
            "summary": r["summary"],
            "source": r["source"],
            "confidence": r["confidence"],
            "created_at": r["created_at"],
            "score": round(float(r["score"]), 6),
        }
        for r in rows
    ]


# ----------------------------------------------------------------------
# Recall injection: the block of "相关记忆" that goes into every prompt.

RECALL_LIMIT = 8
RECALL_BUDGET_CHARS = 2000
RECALL_ITEM_MAX_CHARS = 300

# type priors: manual/user-written and distilled facts matter most at prompt time
_TYPE_WEIGHT = {
    "semantic": 1.2,
    "procedural": 1.0,
    "working": 0.9,
    "episodic": 0.8,
}


def _recall_score(row_tokens: set[str], query_tokens: set[str], row: dict) -> float:
    from moonstride.memory.scoring import coverage_score, overlap_score

    relevance = 0.6 * coverage_score(query_tokens, row_tokens) + 0.4 * overlap_score(
        query_tokens, row_tokens
    )
    confidence = max(0.0, min(float(row.get("confidence") or 0.0), 1.0))
    importance = max(0.0, min(float(row.get("importance") or 0.5), 1.0))
    freshness = math.exp(-_age_days(row.get("created_at")) / 30.0)
    access_boost = 1.0 + 0.2 * math.log(1.0 + max(0, int(row.get("access_count") or 0)))
    type_weight = _TYPE_WEIGHT.get(str(row.get("type") or ""), 1.0)
    return (
        relevance * (0.5 + 0.5 * confidence) * (0.6 + 0.8 * importance)
        * freshness * access_boost * type_weight
    )


def recall(
    store: MemoryStore,
    query: str,
    limit: int = RECALL_LIMIT,
    budget_chars: int = RECALL_BUDGET_CHARS,
) -> list[dict]:
    """Top-k memories for prompt injection (CJK n-gram + set overlap scoring).

    Candidates come from the keyword search *and* a full scan scored with
    character n-gram overlap, so Chinese queries match without a tokenizer.
    The result list is then truncated to a token budget: at most *limit*
    entries, each at most 300 chars, total text at most *budget_chars*.
    """
    from moonstride.memory.scoring import text_tokens

    query = (query or "").strip()
    if not query:
        return []
    limit = max(1, int(limit))
    query_tokens = text_tokens(query)

    candidates: dict[int, dict] = {}
    for row in search(store, query, limit=limit * 3):
        candidates[int(row["id"])] = row  # keyword search seeds the candidate set
    for row in store.all_rows():
        candidates.setdefault(int(row["id"]), row)

    scored: list[tuple[float, dict]] = []
    for row in candidates.values():
        tokens = text_tokens(f"{row.get('content') or ''} {row.get('summary') or ''}")
        score = _recall_score(tokens, query_tokens, row)
        if score <= 0.0:
            continue
        scored.append((score, row))
    scored.sort(key=lambda t: (t[0], int(t[1]["id"])), reverse=True)

    out: list[dict] = []
    used_chars = 0
    for score, row in scored:
        if len(out) >= limit:
            break
        content = (row.get("content") or "").strip()
        summary = (row.get("summary") or "").strip()
        text = (summary or content)[:RECALL_ITEM_MAX_CHARS]
        if not text:
            continue
        if used_chars + len(text) > budget_chars:
            if out:
                break
            text = text[: max(0, budget_chars)]
        used_chars += len(text)
        out.append(
            {
                "id": int(row["id"]),
                "type": row.get("type"),
                "content": content,
                "summary": summary,
                "source": row.get("source"),
                "confidence": row.get("confidence"),
                "importance": row.get("importance"),
                "created_at": row.get("created_at"),
                "score": round(float(score), 6),
            }
        )
    if out:
        store.bump_access([m["id"] for m in out])
    return out
