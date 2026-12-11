"""OpenAI-compatible chat.completions provider over stdlib urllib.

Streams SSE (``stream=true``) and accumulates content deltas plus function/tool
call deltas. Works with OpenAI, DeepSeek, Qwen-DashScope, Zhipu, Moonshot,
MiniMax, SiliconFlow and any custom OpenAI-compatible gateway.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from typing import Callable, Optional

from moonstride.llm.base import (
    AssistantTurn,
    ChatMessage,
    Provider,
    ProviderError,
    ToolCall,
    estimate_tokens,
)


def _serialize_message(msg: ChatMessage) -> dict:
    if msg.role == "assistant":
        out: dict = {"role": "assistant", "content": msg.content or ""}
        if msg.tool_calls:
            out["tool_calls"] = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.name,
                        "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                    },
                }
                for tc in msg.tool_calls
            ]
        return out
    if msg.role == "tool":
        return {
            "role": "tool",
            "tool_call_id": msg.tool_call_id or "",
            "content": msg.content or "",
        }
    return {"role": msg.role, "content": msg.content or ""}


class OpenAICompatProvider(Provider):
    label = "OpenAI compatible"

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = 60.0,
        max_retries: int = 2,
        reasoning_effort: str = "",
        context_window: int = 0,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.timeout = timeout
        self.max_retries = max_retries
        # 思考强度（如 step-5 的 low/medium/high/xhigh/max），原样传给 API
        self.reasoning_effort = reasoning_effort
        # 上下文窗口（tokens）：>0 时按预算裁剪历史
        self.context_window = int(context_window or 0)

    # ------------------------------------------------------------------
    def _fit_messages(self, messages: list[ChatMessage]) -> list[ChatMessage]:
        """按 context_window 预算裁剪对话历史（真裁剪，非装饰）：
        system 消息始终保留，超预算时从最旧的非 system 消息开始丢弃。"""
        if self.context_window <= 0:
            return messages
        reserve = 32_768  # 给输出/思考过程留的余量
        budget = max(self.context_window - reserve, 8_192)
        system = [m for m in messages if getattr(m, "role", "") == "system"]
        rest = [m for m in messages if getattr(m, "role", "") != "system"]

        def total(ms: list[ChatMessage]) -> int:
            return sum(estimate_tokens(m.content or "") for m in ms)

        while rest and total(system) + total(rest) > budget:
            rest.pop(0)
        return system + rest

    # ------------------------------------------------------------------
    def chat(
        self,
        messages: list[ChatMessage],
        tools: Optional[list[dict]] = None,
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> AssistantTurn:
        body: dict = {
            "model": self.model,
            "messages": [_serialize_message(m) for m in self._fit_messages(messages)],
            "stream": True,
        }
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
        if tools:
            body["tools"] = tools

        url = self.base_url + "/chat/completions"
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        last_error: Exception | None = None

        for attempt in range(self.max_retries + 1):
            request = urllib.request.Request(
                url,
                data=data,
                method="POST",
                headers={
                    "Content-Type": "application/json",
                    "Accept": "text/event-stream",
                    "Authorization": f"Bearer {self.api_key}",
                },
            )
            try:
                return self._stream_once(request, on_delta, messages)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_error = exc
                if attempt < self.max_retries:
                    time.sleep(0.5 * (attempt + 1))
        raise ProviderError(f"request failed after {self.max_retries + 1} attempts: {last_error}")

    # ------------------------------------------------------------------
    def _stream_once(self, request, on_delta, messages: list[ChatMessage]) -> AssistantTurn:
        content_parts: list[str] = []
        reason_parts: list[str] = []
        tool_slots: dict[int, dict] = {}
        usage: dict | None = None

        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            for raw_line in response:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or not line.startswith("data:"):
                    continue
                payload = line[5:].strip()
                if payload == "[DONE]":
                    break
                try:
                    chunk = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                if isinstance(chunk.get("usage"), dict):
                    usage = chunk["usage"]
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    piece = delta.get("content")
                    if piece:
                        content_parts.append(piece)
                        if on_delta is not None:
                            on_delta(piece)
                    # 思考模型（step-5 等）流出 reasoning_content：仅作空回复兜底，不进正文
                    reason_piece = delta.get("reasoning_content") or delta.get("reasoning")
                    if reason_piece:
                        reason_parts.append(reason_piece)
                    for tc in delta.get("tool_calls") or []:
                        index = tc.get("index", 0)
                        slot = tool_slots.setdefault(
                            index, {"id": "", "name": "", "arguments": ""}
                        )
                        if tc.get("id"):
                            slot["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            slot["name"] = fn["name"]
                        if fn.get("arguments"):
                            slot["arguments"] += fn["arguments"]

        content = "".join(content_parts)
        if not content:
            # 思考模型可能只产出 reasoning 就到限：兜底回思考内容，绝不给用户空白回复
            content = "".join(reason_parts)
        tool_calls: list[ToolCall] = []
        for index in sorted(tool_slots):
            slot = tool_slots[index]
            if not slot["name"]:
                continue
            try:
                arguments = json.loads(slot["arguments"]) if slot["arguments"] else {}
            except json.JSONDecodeError:
                arguments = {"_raw_arguments": slot["arguments"]}
            if not isinstance(arguments, dict):
                arguments = {"_raw_arguments": arguments}
            tool_calls.append(
                ToolCall(
                    id=slot["id"] or f"call-{index}",
                    name=slot["name"],
                    arguments=arguments,
                )
            )

        input_tokens = 0
        output_tokens = 0
        if isinstance(usage, dict):
            input_tokens = int(usage.get("prompt_tokens") or 0)
            output_tokens = int(usage.get("completion_tokens") or 0)
        if not input_tokens:
            input_tokens = estimate_tokens("\n".join((m.content or "") for m in messages))
        if not output_tokens:
            output_tokens = estimate_tokens(content) + sum(
                estimate_tokens(json.dumps(tc.arguments)) for tc in tool_calls
            )

        return AssistantTurn(
            content=content,
            tool_calls=tool_calls,
            usage={"input_tokens": input_tokens, "output_tokens": output_tokens},
            raw=usage,
        )
