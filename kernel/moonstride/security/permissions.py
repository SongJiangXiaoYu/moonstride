"""Tool-call permission policy.

Decisions: 'allow' (run silently), 'prompt' (human approval required),
'deny' (refuse). Defaults:

- read-class tools            -> allow
- write_file inside workspace -> allow
- write_file outside workspace-> prompt
- run_shell                   -> prompt
- memory_put / memory_search  -> allow
- computer tools              -> prompt
- anything unknown            -> prompt

Per-tool overrides come from ``config.permissions`` (e.g.
``{"run_shell": "deny"}``).
"""

from __future__ import annotations

from pathlib import Path

VALID_DECISIONS = ("allow", "prompt", "deny")

READ_TOOLS = {"read_file", "list_dir", "search_files", "memory_search"}
WRITE_TOOLS = {"write_file"}
MEMORY_TOOLS = {"memory_put"}
SHELL_TOOLS = {"run_shell"}
COMPUTER_TOOLS = {"screenshot", "type", "click"}


class Policy:
    def __init__(self, config):
        self.config = config
        overrides = config.get("permissions", default={}) or {}
        self.overrides = {
            name: decision
            for name, decision in overrides.items()
            if decision in VALID_DECISIONS
        }

    # ------------------------------------------------------------------
    def _within_workspace(self, path: str) -> bool:
        workspace = Path(self.config.workspace_dir).resolve()
        p = Path(path or "").expanduser()
        if not p.is_absolute():
            p = workspace / p
        try:
            return p.resolve().is_relative_to(workspace)
        except OSError:
            return False

    def classify(self, tool: str, args: dict | None = None) -> str:
        args = args or {}
        if tool in self.overrides:
            return self.overrides[tool]
        if tool in READ_TOOLS:
            return "allow"
        if tool in MEMORY_TOOLS:
            return "allow"
        if tool in SHELL_TOOLS:
            return "prompt"
        if tool in COMPUTER_TOOLS:
            return "prompt"
        if tool in WRITE_TOOLS:
            path = args.get("path", "")
            return "allow" if self._within_workspace(path) else "prompt"
        return "prompt"
