"""Lifecycle hooks: real shell commands configured in ``config.hooks``.

``hooks.on_turn_start`` / ``hooks.on_turn_end`` / ``hooks.on_tool_call`` are
lists of shell command lines. Every hook runs via ``subprocess`` (``shell=True``,
10s timeout, cwd = workspace) with the lifecycle context exported as
``MOONSTRIDE_*`` environment variables; stdout is captured and passed through
the shared sensitive filter.

Contract with the agent loop:

- ``on_tool_call`` stdout is appended to the tool result as a
  ``【钩子附注】`` block (it becomes part of the model's context);
- a failing hook never blocks the flow — the caller emits a ``status`` event
  describing the failure and continues.
"""

from __future__ import annotations

import os
import subprocess

from moonstride.memory.filter import strip_sensitive

HOOK_TIMEOUT_S = 10
MAX_HOOK_OUTPUT = 2000


class HookRunner:
    def __init__(self, config, workspace=None):
        self.config = config
        self.workspace = workspace

    def commands(self, kind: str) -> list[str]:
        raw = self.config.get("hooks", kind, default=None) or []
        return [str(c) for c in raw if isinstance(c, str) and c.strip()]

    def run(self, kind: str, env: dict | None = None) -> list[dict]:
        """Run every hook of *kind*; returns one record per command."""
        records: list[dict] = []
        for command in self.commands(kind):
            records.append(self._run_one(kind, command, env or {}))
        return records

    def _run_one(self, kind: str, command: str, extra_env: dict) -> dict:
        run_env = dict(os.environ)
        run_env.update({k: str(v) for k, v in extra_env.items()})
        run_env["MOONSTRIDE_HOOK"] = kind
        try:
            proc = subprocess.run(
                command,
                shell=True,
                cwd=str(self.workspace) if self.workspace else None,
                capture_output=True,
                text=True,
                timeout=HOOK_TIMEOUT_S,
                encoding="utf-8",
                errors="replace",
                env=run_env,
            )
        except subprocess.TimeoutExpired:
            return {
                "kind": kind,
                "command": command,
                "ok": False,
                "stdout": "",
                "error": f"timeout after {HOOK_TIMEOUT_S}s",
            }
        except OSError as exc:
            return {
                "kind": kind,
                "command": command,
                "ok": False,
                "stdout": "",
                "error": str(exc),
            }
        stdout = strip_sensitive(proc.stdout or "")[:MAX_HOOK_OUTPUT]
        return {
            "kind": kind,
            "command": command,
            "ok": proc.returncode == 0,
            "stdout": stdout,
            "error": "" if proc.returncode == 0 else f"exit code {proc.returncode}",
        }


def format_tool_note(records: list[dict]) -> str:
    """Render successful on_tool_call hook output as a tool-result note."""
    notes = [r["stdout"].strip() for r in records if r.get("ok") and r.get("stdout", "").strip()]
    if not notes:
        return ""
    return "\n\n【钩子附注】\n" + "\n".join(notes)
