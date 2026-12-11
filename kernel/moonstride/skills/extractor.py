"""Heuristic skill extraction from successful multi-step task segments.

When a task segment completes with >= 2 tool calls and zero failures, its
step pattern is reusable knowledge. This module turns one such segment into a
skill proposal draft (name / description / keywords / body) that
:class:`moonstride.loop.AgentLoop` either creates (source='extracted',
enabled=false -> observation area) or merges into an existing similar skill.
"""

from __future__ import annotations

from moonstride.memory.scoring import text_tokens

MIN_TOOL_CALLS = 2

_ASCII_STOP = {
    "the", "and", "for", "with", "that", "this", "from", "read", "write",
    "file", "files", "into", "then", "please", "help", "summarize", "summary",
}

_RELEVANT_ASCII_LEN = 3


def task_keywords(task: str, limit: int = 12) -> list[str]:
    """Extractive keywords: ASCII words + CJK bigrams, informative first."""
    text = task or ""
    lowered = text.lower()
    words: list[str] = []
    for token in text_tokens(text):
        if token in _ASCII_STOP:
            continue
        if token.isascii():
            if len(token) >= _RELEVANT_ASCII_LEN:
                words.append(token)
        elif len(token) == 2:
            words.append(token)
    # keep order of appearance for readability, longest first for matching
    seen: set[str] = set()
    ordered: list[str] = []
    for token in sorted(words, key=len, reverse=True):
        if token in seen:
            continue
        seen.add(token)
        ordered.append(token)
    return ordered[:limit]


def make_name(task: str) -> str:
    compact = " ".join((task or "").split())
    for sep in ("、", "；", ";", "，", ",", "\n"):
        compact = compact.split(sep)[0]
    compact = compact.strip(" .。:：!！?？")
    return (compact or "自动提炼技能")[:24]


def build_body(task: str, tool_sequence: list[str]) -> str:
    steps = "\n".join(
        f"{i + 1}. 使用 {name} 完成对应操作" for i, name in enumerate(tool_sequence)
    )
    return (
        f"# {make_name(task)}\n\n"
        f"## 什么时候用\n"
        f"任务与「{task[:120]}」相似时使用。\n\n"
        f"## 步骤\n{steps}\n\n"
        f"## 输出要求\n"
        f"- 每步先调用工具取真实数据，再下结论；工具报错按错误类别处理。\n\n"
        f"## 来源\n"
        f"- 从成功任务自动提炼（source=extracted），观察期满后自动晋升。\n"
    )


def propose(task: str, tool_sequence: list[str]) -> dict | None:
    """Draft a skill from one successful segment, or None when too thin."""
    tool_sequence = [str(t) for t in tool_sequence if str(t).strip()]
    if len(tool_sequence) < MIN_TOOL_CALLS or not (task or "").strip():
        return None
    keywords = task_keywords(task)
    if not keywords:
        return None
    return {
        "name": make_name(task),
        "description": f"从成功任务自动提炼的步骤模式：{task[:120]}",
        "keywords": keywords,
        "body": build_body(task, tool_sequence),
        "tool_sequence": tool_sequence,
    }
