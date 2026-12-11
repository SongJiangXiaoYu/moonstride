"""code_review tool: real git diff + config checklist -> LLM review report.

Collects the working-tree diff against HEAD (unstaged ``git diff`` plus staged
``git diff --cached``), pairs it with ``config.code_review.checklist`` and asks
the current provider for a review report. When no real model is configured
(provider missing or the deterministic mock), it honestly degrades to a
diff-statistics report instead of pretending to review.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from moonstride.tools.base import Tool, ToolContext, ToolError

GIT_TIMEOUT_S = 30
MAX_DIFF_CHARS = 8000
MAX_REPORT_CHARS = 8000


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


def _repo_dir(ctx: ToolContext, path) -> Path:
    from moonstride.tools.fs_tools import resolve_in_workspace

    target = resolve_in_workspace(ctx.workspace, path if isinstance(path, str) else ".")
    if not target.exists() or not target.is_dir():
        raise ToolError(f"not a directory: {path}", "needs_alternative")
    probe = subprocess.run(
        ["git", "rev-parse", "--is-inside-work-tree"],
        cwd=str(target),
        capture_output=True,
        text=True,
        timeout=GIT_TIMEOUT_S,
    )
    if probe.returncode != 0 or probe.stdout.strip() != "true":
        raise ToolError(f"not a git repository: {target}", "needs_escalation")
    return target


def diff_stats(diff: str) -> dict:
    files: dict[str, dict] = {}
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            files.setdefault(line[6:], {"insertions": 0, "deletions": 0})
        elif line.startswith("+") and not line.startswith("+++"):
            current = _last_file(files)
            if current is not None:
                current["insertions"] += 1
        elif line.startswith("-") and not line.startswith("---"):
            current = _last_file(files)
            if current is not None:
                current["deletions"] += 1
    return {
        "files_changed": len(files),
        "insertions": sum(f["insertions"] for f in files.values()),
        "deletions": sum(f["deletions"] for f in files.values()),
        "diff_chars": len(diff),
        "files": files,
    }


def _last_file(files: dict) -> dict | None:
    if not files:
        return None
    return files[list(files)[-1]]


def _collect_diff(repo: Path) -> str:
    unstaged = _git(["diff"], str(repo))
    staged = _git(["diff", "--cached"], str(repo))
    parts = []
    if staged.strip():
        parts.append("# 已暂存 (git diff --cached)\n" + staged)
    if unstaged.strip():
        parts.append("# 未暂存 (git diff)\n" + unstaged)
    return "\n".join(parts).strip()


def _has_real_model(ctx: ToolContext) -> bool:
    provider = getattr(ctx, "provider", None)
    if provider is None:
        return False
    return getattr(provider, "id", "") != "mock"


def _code_review(ctx: ToolContext, args: dict) -> str:
    repo = _repo_dir(ctx, args.get("path"))
    diff = _collect_diff(repo)
    stats = diff_stats(diff)
    checklist = "（未配置审查清单）"
    if ctx.config is not None:
        checklist = str(
            ctx.config.get("code_review", "checklist", default="") or checklist
        )

    if not diff.strip():
        return json.dumps(
            {"ok": True, "review": "（工作区与 HEAD 一致，没有需要审查的改动）", "stats": stats},
            ensure_ascii=False,
        )

    if not _has_real_model(ctx):
        # honest degradation: no model configured -> diff statistics only
        return json.dumps(
            {
                "ok": True,
                "review": "未配置模型，降级为 diff 统计（不生成审查意见）",
                "stats": stats,
            },
            ensure_ascii=False,
        )

    from moonstride.llm.base import ChatMessage

    provider = ctx.provider
    system = (
        "你是严格的代码审查专家。按给定 checklist 逐项审查 diff，"
        "输出问题清单（文件:行号 + 问题 + 建议），没有问题也要明确说明。"
    )
    user = (
        f"## 审查清单\n{checklist}\n\n"
        f"## 变更 diff（{stats['files_changed']} 文件, "
        f"+{stats['insertions']}/-{stats['deletions']}）\n"
        f"{diff[:MAX_DIFF_CHARS]}"
    )
    try:
        turn = provider.chat(
            [ChatMessage("system", system), ChatMessage("user", user)], None
        )
    except Exception as exc:  # noqa: BLE001 - surface honestly, keep stats
        raise ToolError(f"review model call failed: {exc}", "retryable")
    report = (turn.content or "").strip()[:MAX_REPORT_CHARS]
    return json.dumps(
        {"ok": True, "review": report or "（模型未返回内容）", "stats": stats},
        ensure_ascii=False,
    )


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="code_review",
            description=(
                "Review the git working-tree diff (unstaged + staged vs HEAD) "
                "against config.code_review.checklist; returns an LLM review "
                "report plus diff statistics."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "repository directory, default workspace root",
                    },
                },
                "required": [],
            },
            run=_code_review,
        )
    ]
