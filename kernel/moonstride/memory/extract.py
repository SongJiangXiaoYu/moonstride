"""Turn-end memory extraction: facts, events and step patterns.

Called by the agent loop's reflect phase. Everything here is heuristic and
stdlib-only:

- fact sentences (identity / preference / rule / "X 是 Y" shapes) -> semantic
- the turn gist (user + assistant) -> episodic
- successful tool step sequences -> procedural
- importance: user emphasis > reused facts > plain facts (0.1 .. 1.0)
"""

from __future__ import annotations

import re

from moonstride.memory.filter import is_sensitive

_SENTENCE_SPLIT_RE = re.compile(r"[。！？!?；;\n]+")

_EMPHASIS_RE = re.compile(
    r"(记住|記住|牢记|别忘了|注意|重点|必须|一定|总是|永远|强调"
    r"|remember|important|always|must|never forget)", re.IGNORECASE
)

_FACT_RES = [
    re.compile(r"(我的?名字?是|我叫|my name is|i am called)", re.IGNORECASE),
    re.compile(r"(我住在|我来自|i live in|i'?m from|based in)", re.IGNORECASE),
    re.compile(r"(我喜欢|我不喜欢|我的?最爱|i (really )?(like|love|hate|prefer)|my favorite)", re.IGNORECASE),
    re.compile(r"(总是|一直|永远|always|never|从不)", re.IGNORECASE),
    re.compile(r"(规则|约定|规范|rule|convention|standard|must always|should always)", re.IGNORECASE),
    re.compile(r"(代号|昵称|名字|姓名|生日|地址|邮箱|电话|偏好|习惯)", re.IGNORECASE),
    re.compile(r"(是|为|係|is a|is the|works at|works for|负责)", re.IGNORECASE),
    re.compile(r"\d{2,4}\s*年|\d{1,2}\s*月|\d{1,2}\s*日|\d+:\d+|June|July|Monday", re.IGNORECASE),
]

_HAS_NUMBER_RE = re.compile(r"\d")


def split_sentences(text: str) -> list[str]:
    out = []
    for piece in _SENTENCE_SPLIT_RE.split(text or ""):
        piece = piece.strip()
        if len(piece) >= 4:
            out.append(piece)
    return out


def looks_factual(sentence: str) -> bool:
    if not sentence or is_sensitive(sentence):
        return False
    return any(rx.search(sentence) for rx in _FACT_RES)


def extract_facts(text: str) -> list[str]:
    """Fact-shaped sentences from *text* (secrets filtered out)."""
    seen: set[str] = set()
    facts: list[str] = []
    for sentence in split_sentences(text):
        if not looks_factual(sentence):
            continue
        key = sentence.lower()
        if key in seen:
            continue
        seen.add(key)
        facts.append(sentence[:300])
    return facts


def score_importance(
    sentence: str,
    user_text: str = "",
    reused: bool = False,
) -> float:
    """Heuristic importance in [0.1, 1.0].

    High when the user emphasized the point ("记住"/"重点"/...), when the same
    fact was reused elsewhere in the session, or when it carries concrete
    numbers/dates. Hand-written memories (memory/put) bypass this and get 1.0.
    """
    score = 0.5
    if _EMPHASIS_RE.search(user_text or ""):
        score += 0.2
    if _EMPHASIS_RE.search(sentence or ""):
        score += 0.1
    if reused:
        score += 0.2
    if _HAS_NUMBER_RE.search(sentence or ""):
        score += 0.1
    return max(0.1, min(score, 1.0))


def step_pattern(tool_sequence: list[str], task: str = "") -> str:
    """Human-readable procedural pattern: 'tool1 -> tool2 -> ... (任务: ...)'."""
    chain = " -> ".join(tool_sequence)
    line = f"步骤模式：{chain}"
    if task:
        line += f"（任务：{task[:120]}）"
    return line
