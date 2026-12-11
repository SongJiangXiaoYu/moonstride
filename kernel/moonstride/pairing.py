"""Pairing codes and bearer tokens for the network gateway.

- Pairing code: 6 numeric digits, 600s TTL, single use, regenerable.
- Bearer token: ``secrets.token_hex(32)``, persisted in ``config.json`` under
  ``gateway.token`` so it survives kernel restarts; the pairing code is only
  ever exchanged for that token.
- ``MOONSTRIDE_PAIRING_CODE`` overrides the generated code (tests/demos); the
  code generation function itself is directly callable from tests.
"""

from __future__ import annotations

import os
import secrets
import threading
import time
from typing import Callable

PAIRING_CODE_TTL_S = 600.0
PAIRING_CODE_ENV = "MOONSTRIDE_PAIRING_CODE"


def generate_pairing_code() -> str:
    """Return a fresh 6-digit zero-padded numeric pairing code."""
    return f"{secrets.randbelow(1_000_000):06d}"


def generate_token() -> str:
    """Return a fresh 32-byte hex bearer token."""
    return secrets.token_hex(32)


class PairingError(Exception):
    """Pairing failure; ``status`` is the HTTP status the gateway should use."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class PairingManager:
    """Issues pairing codes and owns the persistent bearer token."""

    def __init__(self, config, clock: Callable[[], float] = time.monotonic):
        self.config = config
        self._clock = clock
        self._lock = threading.Lock()
        self._code: str | None = None
        self._created: float = 0.0
        self._used: bool = False
        self._env_used: bool = False

    # ---------------- token ----------------
    def token(self) -> str:
        """Return the persistent bearer token, generating it on first use."""
        with self._lock:
            existing = self.config.get("gateway", "token") or ""
            if isinstance(existing, str) and existing:
                return existing
            token = generate_token()
            gateway = dict(self.config.get("gateway") or {})
            gateway["token"] = token
            self.config.set_patch({"gateway": gateway})
            return token

    # ---------------- codes ----------------
    @staticmethod
    def _env_code() -> str:
        return (os.environ.get(PAIRING_CODE_ENV) or "").strip()

    def current_code(self) -> str:
        """Return the active code, generating/regenerating it as needed."""
        with self._lock:
            env = self._env_code()
            if env:
                return env
            now = self._clock()
            if (
                self._code is None
                or self._used
                or (now - self._created) > PAIRING_CODE_TTL_S
            ):
                self._issue_locked()
            return self._code

    def regenerate(self) -> str:
        """Force a fresh code (previous code becomes invalid)."""
        with self._lock:
            self._issue_locked()
            return self._code

    def _issue_locked(self) -> None:
        self._code = generate_pairing_code()
        self._created = self._clock()
        self._used = False

    def redeem(self, code) -> str:
        """Validate *code* (single use, 600s TTL) and return the bearer token."""
        if not isinstance(code, str) or not code.strip():
            raise PairingError("code is required", 400)
        code = code.strip()
        with self._lock:
            env = self._env_code()
            if env:
                expected = env
                expired = False
                already_used = self._env_used
            else:
                if self._code is None:
                    raise PairingError("no active pairing code", 400)
                expected = self._code
                expired = (self._clock() - self._created) > PAIRING_CODE_TTL_S
                already_used = self._used
            if code != expected:
                raise PairingError("invalid pairing code", 400)
            if expired:
                raise PairingError("pairing code expired", 410)
            if already_used:
                raise PairingError("pairing code already used", 409)
            if env:
                self._env_used = True
            else:
                self._used = True
        return self.token()
