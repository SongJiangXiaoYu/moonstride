"""git worktree tools: worktree_list / worktree_create / worktree_remove.

``config.worktree.base_dir`` is the git repository root the tools operate on
(falls back to the workspace). Everything runs through the real ``git``
binary via subprocess; non-git directories fail with an honest error and the
output is structured JSON.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from moonstride.tools.base import Tool, ToolContext, ToolError

GIT_TIMEOUT_S = 30
_NAME_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")


def _git(args: list[str], cwd: str) -> str:
    try:
        proc = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_S,
            encoding="utf-8",
            errors="replace",
        )
    except FileNotFoundError:
        raise ToolError("git is not installed or not on PATH", "needs_escalation")
    except subprocess.TimeoutExpired:
        raise ToolError(f"git {' '.join(args)} timed out", "retryable")
    if proc.returncode != 0:
        raise ToolError(
            f"git {' '.join(args)} failed: {(proc.stderr or proc.stdout or '').strip()[:500]}",
            "needs_alternative",
        )
    return proc.stdout


def _repo_root(ctx: ToolContext) -> Path:
    base = ""
    if ctx.config is not None:
        base = str(ctx.config.get("worktree", "base_dir", default="") or "")
    root = Path(base).expanduser() if base else Path(ctx.workspace)
    if not root.is_absolute():
        root = Path(ctx.workspace) / root
    if not root.exists():
        raise ToolError(f"worktree base_dir does not exist: {root}", "needs_escalation")
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--is-inside-work-tree"],
            cwd=str(root),
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_S,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ToolError(f"cannot verify git repository at {root}: {exc}", "needs_escalation")
    if proc.returncode != 0 or proc.stdout.strip() != "true":
        raise ToolError(f"not a git repository: {root}", "needs_escalation")
    return root.resolve()


def _check_name(name) -> str:
    if not isinstance(name, str) or not _NAME_RE.match(name):
        raise ToolError(
            "name must match [A-Za-z0-9_-]{1,64}", "needs_alternative"
        )
    return name


def _worktree_list(ctx: ToolContext, args: dict) -> str:
    root = _repo_root(ctx)
    out = _git(["worktree", "list", "--porcelain"], str(root))
    worktrees: list[dict] = []
    current: dict = {}
    for line in out.splitlines():
        line = line.strip()
        if not line:
            if current:
                worktrees.append(current)
                current = {}
            continue
        key, _, value = line.partition(" ")
        if key == "worktree":
            current = {"path": value, "head": "", "branch": ""}
        elif key == "head" and current:
            current["head"] = value
        elif key == "branch" and current:
            current["branch"] = value
    if current:
        worktrees.append(current)
    return json.dumps(
        {"repo": str(root), "count": len(worktrees), "worktrees": worktrees},
        ensure_ascii=False,
    )


def _worktree_create(ctx: ToolContext, args: dict) -> str:
    root = _repo_root(ctx)
    name = _check_name(args.get("name"))
    target = root / name
    if target.exists():
        raise ToolError(f"worktree path already exists: {target}", "needs_alternative")
    # prefer a new branch <name>; if the branch exists, check it out instead
    branches = _git(["branch", "--list", name], str(root)).strip()
    if branches:
        _git(["worktree", "add", str(target), name], str(root))
        branch = name
    else:
        _git(["worktree", "add", "-b", name, str(target)], str(root))
        branch = name
    return json.dumps(
        {"ok": True, "path": str(target), "branch": branch, "repo": str(root)},
        ensure_ascii=False,
    )


def _worktree_remove(ctx: ToolContext, args: dict) -> str:
    root = _repo_root(ctx)
    name = _check_name(args.get("name"))
    target = root / name
    if not target.exists():
        raise ToolError(f"worktree not found: {target}", "needs_alternative")
    _git(["worktree", "remove", str(target)], str(root))
    return json.dumps(
        {"ok": True, "path": str(target), "repo": str(root)}, ensure_ascii=False
    )


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="worktree_list",
            description="List git worktrees of the configured repository (worktree.base_dir).",
            parameters={"type": "object", "properties": {}, "required": []},
            run=_worktree_list,
        ),
        Tool(
            name="worktree_create",
            description=(
                "Create a git worktree at <base_dir>/<name> with branch <name>."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "worktree/branch name"},
                },
                "required": ["name"],
            },
            run=_worktree_create,
        ),
        Tool(
            name="worktree_remove",
            description="Remove the git worktree at <base_dir>/<name>.",
            parameters={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "worktree name"},
                },
                "required": ["name"],
            },
            run=_worktree_remove,
        ),
    ]
