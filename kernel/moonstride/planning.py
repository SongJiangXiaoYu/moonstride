"""Plan phase: subtask splitting and step lists (plan -> execute -> reflect).

Inputs that carry several jobs at once (顿号 / 分号 / newline enumerations) are
split into subtasks; the loop executes each subtask segment before the turn
may end ("全部勾销才 turn_end"). Single-job inputs get a three-step plan
(理解 / 执行 / 总结).
"""

from __future__ import annotations

import re

_SPLIT_RE = re.compile(r"[、；;]\s*|\n+")
_MIN_SEGMENT_CHARS = 2
_MAX_STEPS = 6
_STEP_CHARS = 48


def split_subtasks(text: str) -> list[str]:
    """Split multi-job input into subtasks; single-job input -> ``[text]``."""
    raw = (text or "").strip()
    if not raw:
        return [""]
    parts = [p.strip() for p in _SPLIT_RE.split(raw) if p.strip()]
    parts = [p for p in parts if len(p) >= _MIN_SEGMENT_CHARS]
    if len(parts) >= 2:
        return parts[:_MAX_STEPS]
    return [raw]


def _clip(text: str) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= _STEP_CHARS else text[: _STEP_CHARS - 1] + "…"


def plan_steps(subtasks: list[str], user_text: str = "") -> list[str]:
    """Short, human-readable step list for the ``plan_update`` event."""
    if len(subtasks) >= 2:
        return [f"{i + 1}. {_clip(s)}" for i, s in enumerate(subtasks)]
    task = _clip(subtasks[0] if subtasks else user_text)
    return [
        f"1. 理解目标：{task}",
        "2. 执行任务并用工具核对结果",
        "3. 总结并回答",
    ]


def mark_steps(steps: list[str], done: bool, per_step: list[bool] | None = None) -> list[str]:
    """Return the step list with ✓ / ✗ prefixes (for the final plan_update)."""
    out = []
    for i, step in enumerate(steps):
        ok = done if per_step is None else bool(per_step[i])
        prefix = "✓ " if ok else "✗ "
        out.append(prefix + re.sub(r"^\d+\.\s*", "", step))
    return out
