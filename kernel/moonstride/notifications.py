"""Notification webhooks (config.notifications.webhook_url).

On ``turn_end`` / ``error`` / ``approval_request`` the kernel POSTs
``{"kind", "session_id", "text"}`` as JSON to the configured URL (urllib,
5s timeout). Delivery runs in a background thread so it never blocks the
turn; failures surface as a ``status`` event instead of being swallowed.
"""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request

WEBHOOK_TIMEOUT_S = 5.0


class WebhookNotifier:
    def __init__(self, config, emit=None):
        self.config = config
        self.emit = emit  # optional event sink for failure status events

    def url(self) -> str:
        if self.config is None:
            return ""
        return str(self.config.get("notifications", "webhook_url", default="") or "").strip()

    def notify(self, kind: str, session_id: str, text: str) -> bool:
        """Fire-and-forget one notification; True when delivery was started."""
        url = self.url()
        if not url:
            return False
        payload = {
            "kind": str(kind),
            "session_id": str(session_id or ""),
            "text": str(text or "")[:2000],
        }
        threading.Thread(
            target=self._post, args=(url, payload), daemon=True, name="webhook"
        ).start()
        return True

    def notify_sync(self, kind: str, session_id: str, text: str) -> bool:
        """Synchronous delivery (used by tests and the background worker)."""
        url = self.url()
        if not url:
            return False
        payload = {
            "kind": str(kind),
            "session_id": str(session_id or ""),
            "text": str(text or "")[:2000],
        }
        return self._post(url, payload)

    def _post(self, url: str, payload: dict) -> bool:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json", "User-Agent": "Moonstride/0.1"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=WEBHOOK_TIMEOUT_S):
                return True
        except Exception as exc:  # noqa: BLE001 - never block, report honestly
            if self.emit is not None:
                try:
                    self.emit("status", {"text": f"webhook 通知失败：{exc}"[:200]})
                except Exception:  # noqa: BLE001
                    pass
            return False
