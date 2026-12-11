"""Shell tool: run_shell. Requires human approval; captures output + timeout."""

from __future__ import annotations

import subprocess

from moonstride.tools.base import Tool, ToolContext, ToolError

MAX_OUTPUT = 8000
DEFAULT_TIMEOUT = 60
MAX_TIMEOUT = 300


def _shell_argv(config, command: str) -> list[str] | None:
    """Explicit shell per config.shell; None = platform default (shell=True)."""
    shell = ""
    if config is not None:
        shell = str(config.get("shell", default="") or "").strip().lower()
    if shell == "cmd":
        return ["cmd", "/c", command]
    if shell == "powershell":
        return ["powershell", "-NoProfile", "-Command", command]
    if shell in ("git-bash", "gitbash", "bash"):
        return ["bash", "-lc", command]
    return None


def _run_shell(ctx: ToolContext, args: dict) -> str:
    command = args.get("command")
    if not isinstance(command, str) or not command.strip():
        raise ToolError("command is required", "needs_alternative")
    try:
        timeout = float(args.get("timeout_sec") or DEFAULT_TIMEOUT)
    except (TypeError, ValueError):
        timeout = float(DEFAULT_TIMEOUT)
    timeout = max(1.0, min(timeout, float(MAX_TIMEOUT)))

    argv = _shell_argv(ctx.config, command)
    try:
        proc = subprocess.run(
            argv if argv is not None else command,
            shell=argv is None,
            cwd=str(ctx.workspace),
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
            errors="replace",
        )
    except subprocess.TimeoutExpired:
        raise ToolError(f"command timed out after {timeout}s", "retryable")
    except OSError as exc:
        raise ToolError(f"cannot execute command: {exc}", "needs_alternative")

    parts = [f"exit_code: {proc.returncode}"]
    if proc.stdout:
        parts.append(proc.stdout)
    if proc.stderr:
        parts.append("[stderr]\n" + proc.stderr)
    return "\n".join(parts)[:MAX_OUTPUT]


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="run_shell",
            description=(
                "Run a shell command inside the workspace directory. "
                "Requires human approval. Captures stdout/stderr; 300s max timeout."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "shell command line"},
                    "timeout_sec": {"type": "number", "description": "timeout, default 60"},
                },
                "required": ["command"],
            },
            requires_approval=True,
            run=_run_shell,
        )
    ]
