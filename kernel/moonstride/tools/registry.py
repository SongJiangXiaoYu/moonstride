"""Tool registry: built-in tools + MCP bridges, with per-tool switches.

``config.tools`` is the master toggle map ``{<tool_name>: bool}`` (MiniMax
Code settings parity). A switched-off tool is kept out of the LLM tool list
(:meth:`ToolsRegistry.schemas`) and direct calls are refused with
``ToolError('tool disabled', code=-32010)`` — see
:mod:`moonstride.tools.base`. Feature gates layered on top:

- ``web_fetch``     also requires ``browser.tool_enabled``
- ``code_review``   also requires ``code_review.enabled``
- ``mcp__*``        requires the owning MCP server to be ``enabled``

``run_command`` is accepted in ``config.tools`` as an alias of ``run_shell``
(the MiniMax Code spelling); ``edit_file`` aliases ``patch``.
"""

from __future__ import annotations

from moonstride.mcp import McpManager
from moonstride.tools import (
    code_review_tool,
    computer_tool,
    fs_tools,
    memory_tool,
    search_tool,
    shell_tool,
    web_fetch,
    worktree_tools,
)
from moonstride.tools.base import Tool, ToolContext, ToolDisabled, ToolError

# MiniMax Code tool spelling -> Moonstride tool name
ALIASES = {"run_command": "run_shell", "edit_file": "patch"}

# risk classes: these tools only read — they pass ask_user_policy skip/auto
READ_ONLY_TOOLS = {
    "read_file",
    "list_dir",
    "search_files",
    "search",
    "memory_search",
    "web_fetch",
    "worktree_list",
    "code_review",
}


class ToolsRegistry:
    def __init__(self, config, memory=None):
        self.config = config
        self.memory = memory
        self._tools: dict[str, Tool] = {}
        for builder in (
            fs_tools.build_tools,
            shell_tool.build_tools,
            memory_tool.build_tools,
            computer_tool.build_tools,
            web_fetch.build_tools,
            worktree_tools.build_tools,
            code_review_tool.build_tools,
            search_tool.build_tools,
        ):
            for tool in builder():
                tool.read_only = tool.name in READ_ONLY_TOOLS
                self._tools[tool.name] = tool
        self.mcp = McpManager(config)

    # ------------------------------------------------------------------
    def _all(self) -> dict[str, Tool]:
        tools = dict(self._tools)
        for tool in self.mcp.bridged_tools():
            tools[tool.name] = tool
        return tools

    def list(self) -> list[Tool]:
        return list(self._all().values())

    def get(self, name: str) -> Tool | None:
        return self._all().get(name)

    def schemas(self) -> list[dict]:
        """Tool schemas for the LLM: disabled tools are excluded."""
        return [
            tool.schema()
            for name, tool in self._all().items()
            if not self.is_disabled(name)
        ]

    # ------------------------------------------------------------------
    def _switch(self, name: str) -> bool:
        switches = self.config.get("tools", default=None) or {}
        if not isinstance(switches, dict):
            return True
        if name in switches:
            return bool(switches[name])
        for alias, target in ALIASES.items():
            if target == name and alias in switches:
                return bool(switches[alias])
        return True

    def is_disabled(self, name: str) -> bool:
        if not self._switch(name):
            return True
        if name == "web_fetch":
            return not bool(self.config.get("browser", "tool_enabled", default=True))
        if name == "code_review":
            return not bool(self.config.get("code_review", "enabled", default=True))
        if name.startswith("mcp__"):
            parts = name.split("__", 2)
            if len(parts) == 3:
                for spec in self.mcp.server_specs():
                    if str(spec.get("id")) == parts[1]:
                        return not bool(spec.get("enabled", True))
                return True  # owning server no longer configured
        return False

    def ensure_enabled(self, name: str) -> Tool:
        if self.is_disabled(name):
            raise ToolDisabled(name)  # -32010 'tool disabled' wins over unknown
        tool = self.get(name)
        if tool is None:
            raise ToolError(f"unknown tool: {name}", "needs_alternative")
        return tool

    # ------------------------------------------------------------------
    def context(self, provider=None) -> ToolContext:
        return ToolContext(
            workspace=self.config.workspace_dir,
            memory=self.memory,
            config=self.config,
            provider=provider,
        )
