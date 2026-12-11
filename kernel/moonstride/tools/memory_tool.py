"""Agent-facing memory tools: memory_put / memory_search."""

from __future__ import annotations

import json

from moonstride.memory import retrieval as memory_retrieval
from moonstride.memory.store import VALID_TYPES
from moonstride.tools.base import Tool, ToolContext, ToolError


def _memory_put(ctx: ToolContext, args: dict) -> str:
    mem_type = args.get("type")
    content = args.get("content")
    if mem_type not in VALID_TYPES:
        raise ToolError(
            f"type must be one of {list(VALID_TYPES)}", "needs_alternative"
        )
    if not isinstance(content, str) or not content.strip():
        raise ToolError("content must be a non-empty string", "needs_alternative")
    if ctx.memory is None:
        raise ToolError("memory store unavailable", "needs_escalation")
    try:
        confidence = float(args.get("confidence", 1.0))
    except (TypeError, ValueError):
        confidence = 1.0
    mem_id = ctx.memory.put(
        mem_type,
        content,
        summary=args.get("summary"),
        source=args.get("source") or "agent",
        confidence=max(0.0, min(confidence, 1.0)),
    )
    return json.dumps({"id": mem_id, "type": mem_type}, ensure_ascii=False)


def _memory_search(ctx: ToolContext, args: dict) -> str:
    query = args.get("query")
    if not isinstance(query, str) or not query.strip():
        raise ToolError("query must be a non-empty string", "needs_alternative")
    if ctx.memory is None:
        raise ToolError("memory store unavailable", "needs_escalation")
    try:
        limit = int(args.get("limit") or 5)
    except (TypeError, ValueError):
        limit = 5
    items = memory_retrieval.search(ctx.memory, query, type=args.get("type"), limit=limit)
    return json.dumps(items, ensure_ascii=False)


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="memory_put",
            description=(
                "Store a memory. type: working | episodic | semantic | procedural. "
                "Use for facts worth keeping across sessions."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "type": {
                        "type": "string",
                        "enum": ["working", "episodic", "semantic", "procedural"],
                    },
                    "content": {"type": "string"},
                    "summary": {"type": "string"},
                    "source": {"type": "string"},
                    "confidence": {"type": "number", "minimum": 0, "maximum": 1},
                },
                "required": ["type", "content"],
            },
            run=_memory_put,
        ),
        Tool(
            name="memory_search",
            description="Search long-term memory by keyword; returns ranked items.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "type": {
                        "type": "string",
                        "enum": ["working", "episodic", "semantic", "procedural"],
                    },
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                },
                "required": ["query"],
            },
            run=_memory_search,
        ),
    ]
