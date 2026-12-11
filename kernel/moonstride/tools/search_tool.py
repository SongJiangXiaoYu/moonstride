"""search tool: keyword search over the workspace (index-accelerated).

With ``config.general.indexing`` on, the query runs against the cached
inverted index (``cache/index.json``, per-file mtime invalidation, refreshed
before each search); with it off the tool scans the workspace live. Either
way results are ``file:line: text`` lines, sensitive-filtered.
"""

from __future__ import annotations

from moonstride.indexing import WorkspaceIndex, realtime_search
from moonstride.memory.filter import strip_sensitive
from moonstride.tools.base import Tool, ToolContext, ToolError

MAX_RESULTS = 20


def _search(ctx: ToolContext, args: dict) -> str:
    query = args.get("query")
    if not isinstance(query, str) or not query.strip():
        raise ToolError("query is required", "needs_alternative")
    try:
        limit = int(args.get("limit") or MAX_RESULTS)
    except (TypeError, ValueError):
        limit = MAX_RESULTS
    limit = max(1, min(limit, MAX_RESULTS))

    indexing_on = True
    if ctx.config is not None:
        indexing_on = bool(ctx.config.get("general", "indexing", default=True))

    if indexing_on:
        results = WorkspaceIndex(ctx.config).search(query, limit=limit)
        source = "index"
    else:
        results = realtime_search(ctx.workspace, query, limit=limit)
        source = "scan"

    lines = [
        strip_sensitive(f"{r['file']}:{r['line']}: {r['text']}") for r in results
    ]
    header = f"[search:{source}] {len(results)} hits for {query[:60]!r}"
    return header + ("\n" + "\n".join(lines) if lines else "\n(no matches)")


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="search",
            description=(
                "Keyword search over workspace files (CJK friendly). Uses the "
                "cached index when general.indexing is on, live scan otherwise. "
                "Returns 'file:line: text' hits."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "keywords to find"},
                    "limit": {"type": "integer", "description": "max hits, default 20"},
                },
                "required": ["query"],
            },
            run=_search,
        )
    ]
