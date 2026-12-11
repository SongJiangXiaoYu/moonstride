"""Heuristic gate deciding whether a piece of text is worth remembering.

Rules (first match wins):
1. explicit instruction ("记住" / "remember ...") -> remember
2. stable-fact patterns (identity, preferences, rules) -> remember
3. length > 20 characters -> remember
4. otherwise -> forget

Deduplicates by normalized content hash so the same fact is not stored twice
within one kernel process.
"""

from __future__ import annotations

import re

from moonstride.memory.store import content_hash

_REMEMBER_RE = re.compile(
    r"(记住|記住|牢记|别忘了|請記住|please\s+remember|remember\s+that|remember\s*:|make\s+sure\s+to\s+remember)",
    re.IGNORECASE,
)

_FACT_RES = [
    re.compile(r"(我的?名字?是|我叫|my name is|i am called)", re.IGNORECASE),
    re.compile(r"(我住在|我来自|i live in|i'?m from|based in)", re.IGNORECASE),
    re.compile(r"(我喜欢|我不喜欢|i (really )?(like|love|hate|prefer)|my favorite)", re.IGNORECASE),
    re.compile(r"(总是|一直|永远|always|never|从不)", re.IGNORECASE),
    re.compile(r"(规则|约定|规范|rule|convention|standard|must always|should always)", re.IGNORECASE),
    re.compile(r"\b(is a|is the|works at|works for|负责|是)\b", re.IGNORECASE),
]

# Secrets must never enter the memory store: assignments ("token=...") and
# known secret shapes (sk-..., Bearer ..., AKIA..., PEM blocks).
_SENSITIVE_RES = [
    re.compile(
        r"(?:password|passwd|pwd|secret|token|api[_\-\s]?key|access[_\-\s]?key"
        r"|private[_\-\s]?key|credential|口令|密码|密钥|令牌)"
        r"\s*[:=：]\s*\S+",
        re.IGNORECASE,
    ),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"\bghp_[A-Za-z0-9]{20,}"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._\-]{20,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
]


def is_sensitive(text: str) -> bool:
    """True when *text* looks like it carries a secret (never store those)."""
    if not text:
        return False
    return any(rx.search(text) for rx in _SENSITIVE_RES)


def strip_sensitive(text: str) -> str:
    """Remove secret-bearing lines before cross-session text is injected.

    Used by the roundtable/group shared-context blocks: every line is checked
    against the sensitive regexes and replaced with a redaction marker.
    """
    if not text:
        return ""
    out = []
    for line in str(text).splitlines():
        out.append("[已过滤敏感内容]" if is_sensitive(line) else line)
    return "\n".join(out)


_seen_hashes: set[str] = set()


def reset_seen() -> None:
    """Clear the in-process dedupe cache (tests)."""
    _seen_hashes.clear()


def worth_remembering(text: str, source: str = "conversation") -> bool:
    if not text or not text.strip():
        return False
    digest = content_hash(text)
    if digest in _seen_hashes:
        return False

    keep = False
    if _REMEMBER_RE.search(text):
        keep = True
    elif any(rx.search(text) for rx in _FACT_RES):
        keep = True
    elif len(text.strip()) > 20:
        keep = True

    if keep:
        _seen_hashes.add(digest)
    return keep
