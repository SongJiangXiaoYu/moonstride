"""Provider base types: messages, tool calls, turns, streaming events."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Callable, Optional


def estimate_tokens(text: str) -> int:
    """Cheap stdlib token estimate (~4 chars per token)."""
    if not text:
        return 0
    return max(1, round(len(text) / 4))


@dataclass
class ToolCall:
    """A single function/tool call requested by the assistant."""

    id: str
    name: str
    arguments: dict = field(default_factory=dict)


@dataclass
class ChatMessage:
    """One chat message. For role='tool', tool_call_id + name are set."""

    role: str
    content: str = ""
    name: Optional[str] = None
    tool_call_id: Optional[str] = None
    tool_calls: Optional[list[ToolCall]] = None


@dataclass
class StreamEvent:
    """A streaming event surfaced while the provider is generating."""

    type: str  # 'delta' | 'tool_call' | 'usage' | 'done' | 'error'
    data: dict = field(default_factory=dict)


@dataclass
class AssistantTurn:
    """Result of one provider.chat() call."""

    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: dict = field(default_factory=lambda: {"input_tokens": 0, "output_tokens": 0})
    raw: Any = None


class ProviderError(Exception):
    """Raised when a provider request fails after retries."""


class Provider(ABC):
    """Abstract chat provider.

    ``chat(messages, tools, on_delta)`` runs one model turn. ``on_delta`` is an
    optional callable receiving streamed text chunks. The returned
    :class:`AssistantTurn` carries the full content and any tool calls.
    """

    id: str = "provider"
    label: str = "Provider"
    model: str = ""

    @abstractmethod
    def chat(
        self,
        messages: list[ChatMessage],
        tools: Optional[list[dict]] = None,
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> AssistantTurn:
        raise NotImplementedError
