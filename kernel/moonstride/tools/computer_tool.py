"""Computer-control tools (screenshot/type/click) — interface reserved for M2.

v0.1 ships complete schemas but the implementations raise ToolError:
'not implemented in v0.1 — interface reserved'.
"""

from __future__ import annotations

from moonstride.tools.base import Tool, ToolContext, ToolError

RESERVED = "not implemented in v0.1 — interface reserved"


def _screenshot(ctx: ToolContext, args: dict) -> str:
    raise ToolError(RESERVED, "needs_escalation")


def _type(ctx: ToolContext, args: dict) -> str:
    raise ToolError(RESERVED, "needs_escalation")


def _click(ctx: ToolContext, args: dict) -> str:
    raise ToolError(RESERVED, "needs_escalation")


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="screenshot",
            description="Capture a screenshot of the desktop (reserved, not in v0.1).",
            parameters={
                "type": "object",
                "properties": {
                    "display": {"type": "integer", "description": "display index, default 0"},
                    "path": {"type": "string", "description": "output PNG path in workspace"},
                },
                "required": [],
            },
            requires_approval=True,
            run=_screenshot,
        ),
        Tool(
            name="type",
            description="Type text at the focused UI element (reserved, not in v0.1).",
            parameters={
                "type": "object",
                "properties": {
                    "text": {"type": "string"},
                    "delay_ms": {"type": "integer", "description": "per-key delay"},
                },
                "required": ["text"],
            },
            requires_approval=True,
            run=_type,
        ),
        Tool(
            name="click",
            description="Click at screen coordinates (reserved, not in v0.1).",
            parameters={
                "type": "object",
                "properties": {
                    "x": {"type": "integer"},
                    "y": {"type": "integer"},
                    "button": {"type": "string", "enum": ["left", "right", "middle"]},
                },
                "required": ["x", "y"],
            },
            requires_approval=True,
            run=_click,
        ),
    ]
