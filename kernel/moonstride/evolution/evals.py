"""Evaluation harness — real, runnable eval infrastructure (before self-evolution).

Loads ``evals/*.json`` cases shaped::

    {"id": "e1", "prompt": "...", "expect_contains": ["...", "..."]}

runs each prompt through a provider and scores a case as passed when every
expected substring appears in the model response.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from moonstride.llm.base import ChatMessage, Provider


@dataclass
class EvalCase:
    id: str
    prompt: str
    expect_contains: list[str] = field(default_factory=list)


@dataclass
class EvalResult:
    id: str
    passed: bool
    matched: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    response: str = ""


def load_evals(eval_dir: str | Path) -> list[EvalCase]:
    """Load every ``*.json`` case under *eval_dir* (sorted by file name)."""
    directory = Path(eval_dir)
    cases: list[EvalCase] = []
    if not directory.exists():
        return cases
    for path in sorted(directory.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(data, dict) or not data.get("id"):
            continue
        expects = data.get("expect_contains") or []
        if not isinstance(expects, list):
            expects = []
        cases.append(
            EvalCase(
                id=str(data["id"]),
                prompt=str(data.get("prompt") or ""),
                expect_contains=[str(e) for e in expects],
            )
        )
    return cases


def run_case(provider: Provider, case: EvalCase) -> EvalResult:
    turn = provider.chat([ChatMessage("user", case.prompt)])
    response = turn.content or ""
    lowered = response.lower()
    matched = [e for e in case.expect_contains if e.lower() in lowered]
    missing = [e for e in case.expect_contains if e.lower() not in lowered]
    return EvalResult(
        id=case.id,
        passed=not missing,
        matched=matched,
        missing=missing,
        response=response,
    )


def run_evals(provider: Provider, eval_dir: str | Path) -> dict:
    """Run all cases; returns ``{score, passed, total, results}``."""
    cases = load_evals(eval_dir)
    results = [run_case(provider, case) for case in cases]
    passed = sum(1 for r in results if r.passed)
    total = len(results)
    return {
        "score": (passed / total) if total else 0.0,
        "passed": passed,
        "total": total,
        "results": [
            {
                "id": r.id,
                "passed": r.passed,
                "matched": r.matched,
                "missing": r.missing,
                "response": r.response[:500],
            }
            for r in results
        ],
    }
