"""Filesystem tools, confined to the workspace directory.

Any path that resolves outside the workspace is refused (ToolError), no matter
what the caller passes — including absolute paths and ``..`` escapes.
"""

from __future__ import annotations

import re
from pathlib import Path

from moonstride.tools.base import Tool, ToolContext, ToolError

MAX_READ_CHARS = 20000
MAX_ENTRIES = 200
MAX_MATCHES = 50


def resolve_in_workspace(workspace: Path, path: str) -> Path:
    ws = Path(workspace).resolve()
    p = Path(path or "").expanduser()
    if not p.is_absolute():
        p = ws / p
    try:
        resolved = p.resolve()
    except OSError as exc:
        raise ToolError(f"cannot resolve path {path!r}: {exc}", "needs_alternative")
    if not resolved.is_relative_to(ws):
        raise ToolError(f"path escapes workspace: {path}", "needs_escalation")
    return resolved


# ----------------------------------------------------------------------
def _read_file(ctx: ToolContext, args: dict) -> str:
    path = args.get("path")
    if not isinstance(path, str) or not path:
        raise ToolError("path is required", "needs_alternative")
    target = resolve_in_workspace(ctx.workspace, path)
    if not target.exists():
        raise ToolError(f"file not found: {path}", "needs_alternative")
    if not target.is_file():
        raise ToolError(f"not a file: {path}", "needs_alternative")
    try:
        text = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        raise ToolError(f"read failed: {exc}", "retryable")
    offset = int(args.get("offset") or 1)
    limit = int(args.get("limit") or 0)
    lines = text.splitlines()
    if offset > 1 or limit > 0:
        end = (offset - 1 + limit) if limit > 0 else len(lines)
        lines = lines[max(0, offset - 1) : end]
        text = "\n".join(lines)
    return text[:MAX_READ_CHARS]


def _write_file(ctx: ToolContext, args: dict) -> str:
    path = args.get("path")
    content = args.get("content")
    if not isinstance(path, str) or not path:
        raise ToolError("path is required", "needs_alternative")
    if not isinstance(content, str):
        raise ToolError("content must be a string", "needs_alternative")
    target = resolve_in_workspace(ctx.workspace, path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    except OSError as exc:
        raise ToolError(f"write failed: {exc}", "retryable")
    rel = target.relative_to(Path(ctx.workspace).resolve())
    return f"wrote {len(content)} chars to {rel.as_posix()}"


def _list_dir(ctx: ToolContext, args: dict) -> str:
    path = args.get("path") or "."
    target = resolve_in_workspace(ctx.workspace, path)
    if not target.exists():
        raise ToolError(f"directory not found: {path}", "needs_alternative")
    if not target.is_dir():
        raise ToolError(f"not a directory: {path}", "needs_alternative")
    entries = []
    try:
        children = sorted(target.iterdir(), key=lambda p: (p.is_file(), p.name))
    except OSError as exc:
        raise ToolError(f"list failed: {exc}", "retryable")
    for child in children[:MAX_ENTRIES]:
        marker = "d" if child.is_dir() else "f"
        size = child.stat().st_size if child.is_file() else 0
        entries.append(f"{marker} {child.name} ({size} bytes)")
    return "\n".join(entries) if entries else "(empty directory)"


def _search_files(ctx: ToolContext, args: dict) -> str:
    pattern = args.get("pattern")
    if not isinstance(pattern, str) or not pattern:
        raise ToolError("pattern is required", "needs_alternative")
    try:
        rx = re.compile(pattern)
    except re.error as exc:
        raise ToolError(f"invalid regex: {exc}", "needs_alternative")
    root = resolve_in_workspace(ctx.workspace, args.get("path") or ".")
    glob = args.get("glob")
    matches: list[str] = []
    for file in sorted(root.rglob(glob) if glob else root.rglob("*")):
        if not file.is_file():
            continue
        try:
            text = file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            if rx.search(line):
                rel = file.relative_to(Path(ctx.workspace).resolve())
                matches.append(f"{rel.as_posix()}:{lineno}: {line.strip()[:200]}")
                if len(matches) >= MAX_MATCHES:
                    return "\n".join(matches) + "\n(truncated)"
    return "\n".join(matches) if matches else "(no matches)"


def _patch_file(ctx: ToolContext, args: dict) -> str:
    path = args.get("path")
    old = args.get("old_string")
    new = args.get("new_string")
    replace_all = bool(args.get("replace_all"))
    if not isinstance(path, str) or not path:
        raise ToolError("path is required", "needs_alternative")
    if not isinstance(old, str) or not old:
        raise ToolError("old_string is required", "needs_alternative")
    if not isinstance(new, str):
        raise ToolError("new_string must be a string", "needs_alternative")
    target = resolve_in_workspace(ctx.workspace, path)
    if not target.exists() or not target.is_file():
        raise ToolError(f"file not found: {path}", "needs_alternative")
    try:
        text = target.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        raise ToolError(f"read failed: {exc}", "retryable")
    count = text.count(old)
    if count == 0:
        raise ToolError("old_string not found in file", "needs_alternative")
    if count > 1 and not replace_all:
        raise ToolError(
            f"old_string is not unique ({count} matches); pass replace_all=true",
            "needs_alternative",
        )
    updated = text.replace(old, new) if replace_all else text.replace(old, new, 1)
    try:
        target.write_text(updated, encoding="utf-8")
    except OSError as exc:
        raise ToolError(f"write failed: {exc}", "retryable")
    rel = target.relative_to(Path(ctx.workspace).resolve())
    replaced = count if replace_all else 1
    return f"patched {rel.as_posix()}: replaced {replaced} occurrence(s)"


# ----------------------------------------------------------------------
def build_tools() -> list[Tool]:
    return [
        Tool(
            name="read_file",
            description="Read a UTF-8 text file inside the workspace.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "path relative to workspace"},
                    "offset": {"type": "integer", "description": "1-based start line"},
                    "limit": {"type": "integer", "description": "max lines to read"},
                },
                "required": ["path"],
            },
            run=_read_file,
        ),
        Tool(
            name="write_file",
            description="Write a UTF-8 text file inside the workspace (creates parents).",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "path relative to workspace"},
                    "content": {"type": "string", "description": "full file content"},
                },
                "required": ["path", "content"],
            },
            run=_write_file,
        ),
        Tool(
            name="list_dir",
            description="List entries of a directory inside the workspace.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "directory path, default '.'"},
                },
                "required": [],
            },
            run=_list_dir,
        ),
        Tool(
            name="search_files",
            description="Regex-search file contents under a workspace directory.",
            parameters={
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "python regex"},
                    "path": {"type": "string", "description": "directory to search, default '.'"},
                    "glob": {"type": "string", "description": "filename glob filter, e.g. '*.py'"},
                },
                "required": ["pattern"],
            },
            run=_search_files,
        ),
        Tool(
            name="patch",
            description=(
                "Find-and-replace an exact string inside a workspace file. "
                "old_string must be unique unless replace_all is set."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "file path relative to workspace"},
                    "old_string": {"type": "string", "description": "exact text to find"},
                    "new_string": {"type": "string", "description": "replacement text"},
                    "replace_all": {"type": "boolean", "description": "replace every occurrence"},
                },
                "required": ["path", "old_string", "new_string"],
            },
            run=_patch_file,
        ),
    ]
