"""M3 evolution interfaces (self-improvement) — stubs only in v0.1.

Evaluation infrastructure lives in :mod:`moonstride.evolution.evals` and must
stay ahead of any self-evolution work: nothing may patch itself without a
regression gate that runs real evals.
"""

from __future__ import annotations

from abc import ABC, abstractmethod


class Evaluator(ABC):
    """Scores a candidate kernel behaviour against a suite of eval cases.

    ``evaluate(candidate)`` must return a dict with at least
    ``{"score": float, "failures": [str, ...]}``.
    """

    @abstractmethod
    def evaluate(self, candidate) -> dict:
        raise NotImplementedError("M3 interface — not implemented in v0.1")


class Reflector(ABC):
    """Analyses failures and proposes concrete improvement hypotheses.

    ``reflect(evaluation)`` must return a list of hypothesis dicts with keys
    ``{"target", "diagnosis", "proposed_change"}``.
    """

    @abstractmethod
    def reflect(self, evaluation: dict) -> list[dict]:
        raise NotImplementedError("M3 interface — not implemented in v0.1")


class Patcher(ABC):
    """Applies an approved hypothesis to prompt/skill/config material.

    ``patch(hypothesis)`` must return a change description dict with keys
    ``{"changed_files", "summary"}`` and must never modify code at runtime.
    """

    @abstractmethod
    def patch(self, hypothesis: dict) -> dict:
        raise NotImplementedError("M3 interface — not implemented in v0.1")


class RegressionGate(ABC):
    """Blocks promotion of any patch that regresses the eval suite.

    ``check(before, after)`` must return ``{"passed": bool, "regressions": [...]}``.
    """

    @abstractmethod
    def check(self, before: dict, after: dict) -> dict:
        raise NotImplementedError("M3 interface — not implemented in v0.1")
