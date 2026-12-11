"""CJK-friendly relevance scoring: character n-grams + set overlap (stdlib only).

No external tokenizer (jieba & friends are forbidden): English-ish text is
tokenized into words, CJK text into character bigrams plus single characters.
A query like "官网" fuzzy-matches "官方网站" through the shared characters even
though the bigrams differ — the behaviour the recall and skill-matching layers
need for Chinese input.
"""

from __future__ import annotations

import math
import re

_ASCII_WORD_RE = re.compile(r"[a-z0-9_]{2,}")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")

# Single CJK characters that carry no retrieval signal.
_CJK_STOP_CHARS = set(
    "的了和是在有我你他她它们这那个就都被也都还会能可与以于对为之"
    "把给让向从到很更最只不没别请要想需应该想要么呢吗吧啊哦呀"
)
_ASCII_STOP = {
    "the", "and", "for", "with", "that", "this", "have", "from", "are",
    "was", "not", "but", "you", "all", "can", "had", "her", "one", "our",
    "out", "day", "get", "has", "him", "his", "how", "man", "new", "now",
    "old", "see", "two", "way", "who", "did", "its", "let", "put", "say",
    "she", "too", "use", "was", "will", "would", "there", "their", "what",
    "when", "make", "like", "just", "over", "also", "into", "than", "then",
}


def text_tokens(text: str) -> set[str]:
    """Token set: ASCII words (len >= 2) + CJK bigrams + informative CJK chars."""
    lowered = (text or "").lower()
    tokens: set[str] = set()
    for word in _ASCII_WORD_RE.findall(lowered):
        if word not in _ASCII_STOP:
            tokens.add(word)
    for run in _CJK_RUN_RE.findall(text or ""):
        if len(run) == 1:
            if run not in _CJK_STOP_CHARS:
                tokens.add(run)
            continue
        for i in range(len(run) - 1):
            tokens.add(run[i : i + 2])
        for ch in run:
            if ch not in _CJK_STOP_CHARS:
                tokens.add(ch)
    return tokens


def overlap_score(a: set[str], b: set[str]) -> float:
    """Symmetric set overlap in [0, 1]: |a∩b| / sqrt(|a|*|b|)."""
    if not a or not b:
        return 0.0
    return len(a & b) / math.sqrt(len(a) * len(b))


def coverage_score(needles: set[str], haystack: set[str]) -> float:
    """Fraction of *needles* present in *haystack* (asymmetric recall signal)."""
    if not needles:
        return 0.0
    return len(needles & haystack) / len(needles)


def match_score(keywords: list[str] | set[str], text: str) -> float:
    """Blend of keyword coverage and n-gram overlap, both in [0, 1]."""
    kw_tokens = text_tokens(" ".join(keywords) if isinstance(keywords, (list, tuple, set)) else str(keywords))
    text_tok = text_tokens(text)
    if not kw_tokens or not text_tok:
        return 0.0
    return 0.5 * coverage_score(kw_tokens, text_tok) + 0.5 * overlap_score(kw_tokens, text_tok)


def shared_tokens(keywords: list[str], text: str) -> list[str]:
    """Tokens a task shares with a skill's keywords (for "命中" display)."""
    kw_tokens = text_tokens(" ".join(keywords))
    text_tok = text_tokens(text)
    shared = sorted(kw_tokens & text_tok, key=len, reverse=True)
    return shared[:8]
