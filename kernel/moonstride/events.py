"""Multi-sink event bus for kernel events (JSON-RPC notifications).

The stdio transport stays the first sink; network subscribers (SSE) attach
one ``queue.Queue`` each. Publishing never blocks on slow subscribers: every
subscriber drains its own queue from its own writer thread, so the stdio
per-line write-lock guarantee is untouched and a stalled SSE client can never
stall a prompt.
"""

from __future__ import annotations

import queue
import threading
from dataclasses import dataclass, field


@dataclass
class Subscription:
    """One event consumer (e.g. one SSE connection)."""

    session_id: str | None = None
    queue: queue.Queue = field(default_factory=queue.Queue)
    _stop: threading.Event = field(default_factory=threading.Event)

    def stop(self) -> None:
        """Signal the consumer to exit and wake it if it is blocked."""
        self._stop.set()
        try:
            self.queue.put_nowait(None)  # sentinel: wake a blocked get()
        except queue.Full:  # pragma: no cover - unbounded queues never full
            pass

    @property
    def stopped(self) -> bool:
        return self._stop.is_set()


class EventHub:
    """Fan-out hub: publish() each notification to every subscriber.

    A subscription may filter on ``params.session_id``; when a filter is set,
    notifications without that exact session_id (including ``status``/``error``
    events, which carry no session_id) are not delivered.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: list[Subscription] = []

    def subscribe(self, session_id: str | None = None) -> Subscription:
        sub = Subscription(session_id=session_id)
        with self._lock:
            self._subs.append(sub)
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        with self._lock:
            if sub in self._subs:
                self._subs.remove(sub)
        sub.stop()

    def publish(self, notification: dict) -> None:
        params = notification.get("params")
        sid = params.get("session_id") if isinstance(params, dict) else None
        with self._lock:
            subs = list(self._subs)
        for sub in subs:
            if sub.stopped:
                continue
            if sub.session_id is not None and sid != sub.session_id:
                continue
            sub.queue.put(notification)

    def close_all(self) -> None:
        with self._lock:
            subs = list(self._subs)
            self._subs.clear()
        for sub in subs:
            sub.stop()

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subs)
