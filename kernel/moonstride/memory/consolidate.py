"""Memory consolidation.

1. Deduplicates rows sharing the same normalized content_hash (keeps the
   earliest id, drops the rest).
2. Promotes episodic memories accessed >= 5 times into a semantic copy and
   leaves a promotion trail in the episodic row's metadata.
3. When the episodic layer outgrows ``EPISODIC_MERGE_THRESHOLD`` entries,
   merges same-topic episodic entries into semantic summary entries: the
   summary raises importance, records ``source_ids`` and each merged episodic
   row keeps a ``merged`` trail. Every merged group produces one
   ``memory_consolidated`` event in ``stats['events']`` for the evolution log.
"""

from __future__ import annotations

from moonstride.memory.scoring import overlap_score, text_tokens
from moonstride.memory.store import MemoryStore

PROMOTE_THRESHOLD = 5
EPISODIC_MERGE_THRESHOLD = 50
MERGE_MIN_GROUP = 2
MERGE_SIMILARITY = 0.18


def _topic_groups(rows: list[dict]) -> list[list[dict]]:
    """Greedy single-linkage clustering of episodic rows by n-gram overlap."""
    groups: list[list[dict]] = []
    tokens_cache: dict[int, set[str]] = {
        int(r["id"]): text_tokens(f"{r.get('content') or ''} {r.get('summary') or ''}")
        for r in rows
    }
    for row in rows:
        placed = False
        for group in groups:
            head = tokens_cache[int(group[0]["id"])]
            if overlap_score(tokens_cache[int(row["id"])], head) >= MERGE_SIMILARITY:
                group.append(row)
                placed = True
                break
        if not placed:
            groups.append([row])
    return groups


def consolidate(store: MemoryStore, episodic_threshold: int | None = None) -> dict:
    stats = {"deduped": 0, "promoted": 0, "consolidated": 0, "events": []}
    threshold = EPISODIC_MERGE_THRESHOLD if episodic_threshold is None else int(episodic_threshold)
    rows = store.all_rows()

    kept: list[dict] = []
    seen: dict[str, int] = {}
    for row in rows:
        digest = row["content_hash"]
        if digest in seen:
            store.forget(int(row["id"]))
            stats["deduped"] += 1
        else:
            seen[digest] = int(row["id"])
            kept.append(row)

    for row in kept:
        if row["type"] != "episodic":
            continue
        if int(row.get("access_count") or 0) < PROMOTE_THRESHOLD:
            continue
        metadata = dict(row.get("metadata") or {})
        if metadata.get("promoted"):
            continue
        semantic_id = store.put(
            "semantic",
            row["content"],
            summary=(row.get("summary") or row["content"])[:120],
            source="consolidate",
            confidence=max(0.5, float(row.get("confidence") or 0.5)),
            metadata={"promoted_from": int(row["id"])},
            importance=max(0.5, float(row.get("importance") or 0.5)),
        )
        metadata["promoted"] = True
        metadata["promoted_to"] = int(semantic_id)
        store.update(int(row["id"]), metadata=metadata)
        stats["promoted"] += 1

    # ---- episodic -> semantic topic merge (the self-memory consolidation) --
    episodic = [
        r
        for r in kept
        if r["type"] == "episodic" and not (r.get("metadata") or {}).get("merged")
    ]
    if threshold > 0 and len(episodic) > threshold:
        for group in _topic_groups(episodic):
            if len(group) < MERGE_MIN_GROUP:
                continue
            source_ids = [int(r["id"]) for r in group]
            summaries = [str(r.get("summary") or r.get("content") or "")[:80] for r in group]
            content = "主题摘要（合并 {} 条事件记忆）：{}".format(
                len(group), " / ".join(summaries)[:600]
            )
            best_importance = max(float(r.get("importance") or 0.5) for r in group)
            semantic_id = store.put(
                "semantic",
                content,
                summary=content[:120],
                source="consolidation",
                confidence=max(0.5, max(float(r.get("confidence") or 0.5) for r in group)),
                metadata={"source_ids": source_ids},
                importance=min(1.0, best_importance + 0.2),
            )
            for r in group:
                metadata = dict(r.get("metadata") or {})
                metadata["merged"] = True
                metadata["merged_to"] = int(semantic_id)
                store.update(int(r["id"]), metadata=metadata)
            stats["consolidated"] += 1
            stats["events"].append(
                {
                    "kind": "memory_consolidated",
                    "summary": f"合并 {len(group)} 条 episodic 记忆为 semantic 摘要 #{semantic_id}",
                    "evidence": f"source_ids={source_ids}, semantic_id={semantic_id}",
                }
            )

    return stats
