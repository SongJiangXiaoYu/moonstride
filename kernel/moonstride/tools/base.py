"""Tool dataclass, tool context and error taxonomy.

Tool failures are classified by ``ToolError.kind``:

- ``retryable``         transient (timeouts, locks) — safe to retry
- ``needs_alternative`` the call is wrong as written — try a different approach
- ``needs_escalation``  the agent cannot resolve it — surface to the user
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

ERROR_KINDS = ("retryable", "needs_alternative", "needs_escalation")

# RPC-style error code carried by tool errors (docs/rpc-protocol.md):
# a tool switched off in config.tools must be rejected with this code.
TOOL_DISABLED = -32010


class ToolError(Exception):
    def __init__(self, message: str, kind: str = "retryable", code: int | None = None):
        super().__init__(message)
        self.kind = kind if kind in ERROR_KINDS else "needs_escalation"
        self.code = code


class ToolDisabled(ToolError):
    """A tool exists but is switched off (config.tools / feature gates)."""

    def __init__(self, name: str = ""):
        super().__init__("tool disabled", kind="needs_escalation", code=TOOL_DISABLED)
        self.name = name


@dataclass
class ToolContext:
    """Runtime context handed to every tool run."""

    workspace: Path
    memory: Any = None
    config: Any = None
    provider: Any = None  # current LLM provider (code_review uses it)


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict = field(default_factory=dict)  # JSON Schema
    requires_approval: bool = False
    read_only: bool = False  # risk class: read-only tools pass ask_user_policy
    run: Optional[Callable[[ToolContext, dict], str]] = None

    def schema(self) -> dict:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }
