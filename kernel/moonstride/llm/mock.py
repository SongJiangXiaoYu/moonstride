"""Deterministic mock provider for tests and demos.

Script: the first chat() call (no tool results in the conversation yet)
returns a ``read_file`` tool call on ``notes.md``; the second call returns the
final answer. Fully deterministic, no network, no dependencies.
"""

from __future__ import annotations

from typing import Callable, Optional

from moonstride.llm.base import (
    AssistantTurn,
    ChatMessage,
    Provider,
    ToolCall,
    estimate_tokens,
)

MOCK_FINAL_ANSWER = (
    "这是 Mock Provider 的最终回答：我已通过 read_file 工具读取了 notes.md，"
    "并确认其中的发布日期为 6 月 1 日（launch date is June 1）。"
)


class MockProvider(Provider):
    id = "mock"
    label = "Mock (deterministic)"
    model = "mock-1"

    def chat(
        self,
        messages: list[ChatMessage],
        tools: Optional[list[dict]] = None,
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> AssistantTurn:
        has_tool_result = any(m.role == "tool" for m in messages)
        prompt_text = "\n".join(m.content or "" for m in messages)
        input_tokens = estimate_tokens(prompt_text)

        if not has_tool_result:
            call = ToolCall(id="call-mock-0001", name="read_file", arguments={"path": "notes.md"})
            return AssistantTurn(
                content="",
                tool_calls=[call],
                usage={"input_tokens": input_tokens, "output_tokens": 8},
            )

        if on_delta is not None:
            # stream in two chunks to exercise the delta path
            on_delta(MOCK_FINAL_ANSWER[: len(MOCK_FINAL_ANSWER) // 2])
            on_delta(MOCK_FINAL_ANSWER[len(MOCK_FINAL_ANSWER) // 2 :])
        return AssistantTurn(
            content=MOCK_FINAL_ANSWER,
            tool_calls=[],
            usage={
                "input_tokens": input_tokens,
                "output_tokens": estimate_tokens(MOCK_FINAL_ANSWER),
            },
        )
