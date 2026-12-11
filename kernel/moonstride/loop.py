"""Agent loop: plan -> execute -> reflect, with real self-memory/self-evolution.

``AgentLoop.run(session_id, user_text, emit)`` executes one user turn end to
end:

- **plan** — the input is split into subtasks (顿号/分号/newline enumerations)
  and a short step list is published as a ``plan_update`` event;
- **execute** — every subtask runs its own bounded tool-use loop. Before the
  first call the system prompt is assembled from the role, a ``相关记忆``
  recall block (top-k <= 8, token-budget truncated) and any matched enabled
  skills (``skill_applied`` events, emitted right after ``turn_start``).
  Retryable tool errors are retried once; the same tool failing twice forces
  a "换方法" prompt hint. All subtasks must be attempted before the turn may
  end ("全部勾销才 turn_end");
- **reflect** — the turn is graded and distilled into persistent stores:
  episodic gist, semantic facts, procedural step patterns (importance
  heuristics), skill extraction / merging / promotion / retirement, behaviour
  tuning and memory consolidation. A final ``plan_update`` marks every step
  ✓/✗ before ``turn_end``.
"""

from __future__ import annotations

import datetime as dt
import json
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

from moonstride import planning
from moonstride.cleanup import AutoCleanup
from moonstride.config import safe_id
from moonstride.evolution.log import EvolutionLog
from moonstride.evolution.stats import StatsTracker
from moonstride.hooks import HookRunner, format_tool_note
from moonstride.llm import registry as llm_registry
from moonstride.llm.base import ChatMessage, ToolCall, estimate_tokens
from moonstride.notifications import WebhookNotifier
from moonstride.memory import consolidate as memory_consolidate
from moonstride.memory import extract as memory_extract
from moonstride.memory import retrieval as memory_retrieval
from moonstride.memory.filter import worth_remembering
from moonstride.skills import extractor as skill_extractor
from moonstride.tools.base import TOOL_DISABLED
from moonstride.trace import Trace

ROLE_PROMPT = (
    "你是 Moonstride，一个运行在用户本机上的严谨 AI 助手内核。\n"
    "行为准则：\n"
    "1. 回答简洁、直接，优先使用工具获取真实数据，不要臆造。\n"
    "2. 工具失败时按结果中的错误类别行动：[tool_error:retryable] 可重试，"
    "[tool_error:needs_alternative] 换一种方法，[tool_error:needs_escalation] 上报用户。\n"
    "3. 不确定的信息要明确说明不确定。\n"
    "4. 【相关记忆】块中的内容来自长期记忆，与当前问题相关时优先采信并复用。"
)

# 模式模板（config.mode，UI 设置→偏好→通用 写入）：各一小段，只改措辞风格。
MODE_CODING_PROMPT = (
    "当前模式：编程开发（coding）。保持技术细节完整：给出具体文件路径、命令与参数，"
    "优先使用工具验证后再下结论，输出可直接执行的代码与配置，术语按工程标准表述。"
)
MODE_DAILY_PROMPT = (
    "当前模式：日常生活（daily）。用简洁、生活化的语言沟通：少用术语与内部实现细节，"
    "把技术信息翻译成通俗表达，回答轻量、友好、步骤清晰。"
)

APPROVAL_TIMEOUT_S = 300.0
TOOL_RESULT_MAX_CHARS = 8000
SKILL_MERGE_MIN_SCORE = 0.2
SWITCH_METHOD_HINT = (
    "【内核提示】工具 {tool} 已连续失败 2 次，请立即换一种方法或换一个工具，"
    "不要重复同样的调用。"
)


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


# ----------------------------------------------------------------------
class SessionStore:
    """Session metadata + message history, one JSON file per session."""

    def __init__(self, sessions_dir: str | Path):
        self.dir = Path(sessions_dir)
        self.dir.mkdir(parents=True, exist_ok=True)

    def _path(self, session_id: str) -> Path:
        return self.dir / f"{safe_id(session_id)}.json"

    def create(self, title: str = "") -> dict:
        session_id = "s-" + uuid.uuid4().hex[:12]
        data = {
            "session_id": session_id,
            "title": str(title or ""),
            "created_at": _now(),
            "messages": [],
        }
        self._path(session_id).write_text(
            json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8"
        )
        return data

    def exists(self, session_id: str) -> bool:
        try:
            return self._path(session_id).exists()
        except ValueError:
            return False

    def load(self, session_id: str) -> dict | None:
        try:
            path = self._path(session_id)
        except ValueError:
            return None
        if not path.exists():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def save(self, data: dict) -> None:
        self._path(data["session_id"]).write_text(
            json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8"
        )

    def append(self, session_id: str, role: str, content: str, **extra) -> None:
        data = self.load(session_id)
        if data is None:
            raise ValueError(f"unknown session: {session_id}")
        entry = {"role": role, "content": content or "", "ts": _now()}
        entry.update(extra)
        data["messages"].append(entry)
        self.save(data)

    def list(self) -> list[dict]:
        out = []
        for path in sorted(self.dir.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            out.append(
                {
                    "session_id": data.get("session_id"),
                    "title": data.get("title") or "",
                    "created_at": data.get("created_at") or "",
                    "message_count": len(data.get("messages") or []),
                }
            )
        out.sort(key=lambda s: s["created_at"], reverse=True)
        return out

    def history(self, session_id: str, limit: int | None = None) -> list[dict]:
        data = self.load(session_id)
        if data is None:
            return []
        messages = [
            {"role": m.get("role"), "content": m.get("content") or "", "ts": m.get("ts") or ""}
            for m in data.get("messages") or []
        ]
        if limit and limit > 0:
            messages = messages[-limit:]
        return messages


# ----------------------------------------------------------------------
@dataclass
class TurnResult:
    status: str  # 'done' | 'interrupted' | 'error'
    turn_id: str
    usage: dict = field(
        default_factory=lambda: {"input_tokens": 0, "output_tokens": 0}
    )
    cost_usd: float = 0.0
    final_text: str = ""


class AgentLoop:
    def __init__(
        self,
        config,
        memory,
        sessions: SessionStore,
        tools,
        policy,
        audit,
        wait_approval: Optional[Callable[[str], bool]] = None,
        interrupt_check: Optional[Callable[[str], bool]] = None,
        provider=None,
        skills=None,
        evolution: Optional[EvolutionLog] = None,
        stats: Optional[StatsTracker] = None,
        groups=None,
        advisor_provider=None,
        memory_provider=None,
        backup_provider=None,
    ):
        self.config = config
        self.memory = memory
        self.sessions = sessions
        self.tools = tools
        self.policy = policy
        self.audit = audit
        self.wait_approval = wait_approval
        self.interrupt_check = interrupt_check
        self.provider = provider or llm_registry.get_provider(config)
        from moonstride.skills.store import SkillsStore

        self._skills = skills if skills is not None else SkillsStore(config.skills_dir)
        self.evolution = evolution or EvolutionLog(config.base_dir / "evolution.jsonl")
        self.stats = stats or StatsTracker(config.base_dir / "stats.json")
        self.groups = groups  # GroupsStore | None: 圆桌小组共享上下文
        self.hooks = HookRunner(config, config.workspace_dir)
        self.cleanup = AutoCleanup(config, memory, config.workspace_dir)
        self.advisor_provider = advisor_provider  # 顾问模型（可注入测试替身）
        self.memory_provider = memory_provider  # 记忆抽取模型（可注入测试替身）
        self.backup_provider = backup_provider  # failover 备用模型（可注入测试替身）
        self.notifier = WebhookNotifier(config)

    # ------------------------------------------------------------------
    def _interrupted(self, session_id: str) -> bool:
        if self.interrupt_check is None:
            return False
        try:
            return bool(self.interrupt_check(session_id))
        except Exception:
            return False

    # ---------------- prompt assembly (recall + skill auto-selection) ----
    def _build_prompt(
        self,
        user_text: str,
        turn_id: str,
        emit: Callable,
        trace: Trace,
        session_id: str = "",
        include_group_context: bool = True,
    ) -> tuple[str, list[dict], list[dict]]:
        parts = [ROLE_PROMPT]

        # 模式与称呼（config.mode / config.user_name，UI 设置页写入；仅措辞风格，不改协议）
        mode = self.config.get("mode", default="coding") or "coding"
        user_name = str(self.config.get("user_name", default="") or "").strip()
        parts.append(MODE_DAILY_PROMPT if mode == "daily" else MODE_CODING_PROMPT)
        if user_name:
            parts.append(f"用户称呼：{user_name}。在合适时用这个称呼与用户交流。")

        # recall injection: top-k <= 8, token budget truncated
        memories = memory_retrieval.recall(
            self.memory,
            user_text,
            limit=memory_retrieval.RECALL_LIMIT,
            budget_chars=memory_retrieval.RECALL_BUDGET_CHARS,
        )
        if memories:
            lines = [
                f"- [{m['type']}] ({float(m.get('confidence') or 0):.2f}) "
                f"{m['summary'] or m['content'][:200]}"
                for m in memories
            ]
            parts.append("【相关记忆】\n" + "\n".join(lines))

        # roundtable group shared context (组内其他会话最近输出)
        share_memory = True
        if self.config is not None:
            share_memory = bool(self.config.get("agents", "share_memory", default=True))
        if include_group_context and share_memory and self.groups is not None and session_id:
            from moonstride.groups import format_shared_block

            shared = self.groups.shared_context(session_id)
            block = format_shared_block(shared)
            if block:
                parts.append(block)
                trace.log(
                    "group_shared_context",
                    {"session_id": session_id, "entries": len(shared)},
                )

        # skill auto-selection: enabled skills matched by keywords/n-grams
        applied: list[dict] = []
        hits = self._skills.match(user_text, enabled_only=True)
        if hits:
            blocks = []
            for hit in hits:
                skill = hit["skill"]
                applied.append({"skill_id": skill["id"], "name": skill["name"]})
                hit_words = "/".join(hit["hits"][:4]) or "语义匹配"
                blocks.append(
                    f"### 可用技能：{skill['name']}（命中：{hit_words}）\n"
                    f"步骤：\n{(skill.get('body') or '')[:1500]}"
                )
                emit(
                    "skill_applied",
                    {
                        "skill_id": skill["id"],
                        "skill_name": skill["name"],
                        "turn_id": turn_id,
                    },
                )
                trace.log(
                    "skill_applied",
                    {"skill_id": skill["id"], "turn_id": turn_id, "hits": hit["hits"]},
                )
                self.evolution.record(
                    "skill_applied",
                    f"技能「{skill['name']}」注入本轮提示",
                    evidence=f"turn_id={turn_id}, 命中: {'/'.join(hit['hits'][:6])}",
                )
            parts.append("【可用技能】\n" + "\n\n".join(blocks))
        return "\n\n".join(parts), memories, applied

    def _history_chat_messages(self, session_id: str) -> list[ChatMessage]:
        data = self.sessions.load(session_id) or {}
        out: list[ChatMessage] = []
        for m in data.get("messages") or []:
            role = m.get("role")
            if role == "assistant" and m.get("tool_calls"):
                calls = [
                    ToolCall(
                        id=c.get("id", ""),
                        name=c.get("name", ""),
                        arguments=c.get("arguments") or {},
                    )
                    for c in m["tool_calls"]
                ]
                out.append(
                    ChatMessage("assistant", m.get("content") or "", tool_calls=calls)
                )
            elif role == "tool":
                out.append(
                    ChatMessage(
                        "tool",
                        m.get("content") or "",
                        name=m.get("name"),
                        tool_call_id=m.get("tool_call_id"),
                    )
                )
            else:
                out.append(ChatMessage(role or "user", m.get("content") or ""))
        return out

    # ------------------------------------------------------------------
    def _cost_for(self, usage: dict, trace: Trace) -> float:
        model_id = self.config.get("model", "id", default="") or ""
        price = llm_registry.PRICES.get(model_id)
        if price is None:
            trace.log(
                "pricing",
                {"model": model_id, "note": "unknown model pricing, cost recorded as 0"},
            )
            return 0.0
        in_price, out_price = price
        return (
            int(usage.get("input_tokens") or 0) * in_price
            + int(usage.get("output_tokens") or 0) * out_price
        )

    # ------------------------------------------------------------------
    # settings-driven behaviour: ask_user_policy / failover / advisor / ptc
    def _ask_mode(self) -> str:
        raw = self.config.get("ask_user_policy", default=None)
        if isinstance(raw, dict):
            mode = str(raw.get("mode") or "block")
        elif isinstance(raw, str):
            mode = raw
        else:
            mode = "block"
        return mode if mode in ("block", "skip", "auto") else "block"

    def _resolve_backup(self, state: dict):
        if state.get("switched"):
            return None
        if not bool(self.config.get("failover", "enabled", default=False)):
            return None
        if self.backup_provider is not None:
            return self.backup_provider
        model = str(self.config.get("failover", "backup_model", default="") or "")
        provider_id = str(self.config.get("failover", "backup_provider", default="") or "")
        return llm_registry.get_model_provider(self.config, model, provider_id or None)

    def _chat(self, messages, tool_schemas, on_delta, state: dict, emit, trace: Trace):
        """provider.chat with failover: 2 consecutive failures switch backup."""
        while True:
            provider = state["provider"]
            try:
                turn = provider.chat(messages, tool_schemas, on_delta=on_delta)
                state["failures"] = 0
                return turn
            except Exception as exc:  # noqa: BLE001
                state["failures"] = int(state.get("failures") or 0) + 1
                trace.log(
                    "provider_error",
                    {
                        "provider": getattr(provider, "id", "?"),
                        "failures": state["failures"],
                        "message": str(exc)[:300],
                    },
                )
                if state["failures"] < 2:
                    continue  # 同一模型连续失败 2 次才切换
                backup = self._resolve_backup(state)
                if backup is not None:
                    state["provider"] = backup
                    state["failures"] = 0
                    state["switched"] = True
                    label = getattr(backup, "id", "backup")
                    emit(
                        "status",
                        {"text": f"主模型连续失败 2 次，已切换备用模型（{label}）继续"},
                    )
                    trace.log("failover", {"switched_to": label})
                    continue
                if (
                    bool(self.config.get("failover", "enabled", default=False))
                    and not state.get("switched")
                ):
                    emit("status", {"text": "备用模型未配置，无法切换"})
                raise

    def _maybe_advise(self, messages, state: dict, emit, trace: Trace) -> None:
        """advisor: every interval_steps tool steps, review + inject advice."""
        if not bool(self.config.get("advisor", "enabled", default=False)):
            return
        try:
            interval = max(
                1, int(self.config.get("advisor", "interval_steps", default=5) or 5)
            )
        except (TypeError, ValueError):
            interval = 5
        if not state.get("tool_steps") or state.get("tool_steps", 0) % interval:
            return
        provider = self.advisor_provider
        if provider is None:
            model = str(self.config.get("advisor", "model", default="") or "")
            if model:
                provider = llm_registry.get_model_provider(self.config, model)
        if provider is None:
            if not state.get("advisor_skip_noted"):
                state["advisor_skip_noted"] = True
                emit("status", {"text": "顾问模型未配置，跳过顾问审阅"})
            return
        recent = list(state.get("recent") or [])[-3:]
        prompt = "请审阅主模型最近的工作产出，给出简短改进建议：\n" + "\n---\n".join(recent)
        try:
            turn = provider.chat(
                [
                    ChatMessage("system", "你是资深顾问，只输出 2-3 句具体建议。"),
                    ChatMessage("user", prompt[:4000]),
                ],
                None,
            )
        except Exception as exc:  # noqa: BLE001
            emit("status", {"text": f"顾问审阅失败：{exc}"[:200]})
            return
        advice = (turn.content or "").strip()
        if advice:
            messages.append(ChatMessage("user", f"顾问建议：{advice[:800]}"))
            emit("status", {"text": "顾问建议已注入"})
            trace.log(
                "advisor", {"steps": state.get("tool_steps"), "advice": advice[:300]}
            )

    def _execute_parallel(self, calls, session_id, emit, trace, counters, turn_id):
        """PTC: run independent tool calls concurrently, merge by call order."""
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=len(calls)) as pool:
            futures = [
                pool.submit(
                    self._execute_tool, call, session_id, emit, trace, counters, turn_id
                )
                for call in calls
            ]
            results = [f.result() for f in futures]
        return list(zip(calls, results))

    def _execute_tool(
        self,
        call,
        session_id: str,
        emit,
        trace: Trace,
        counters: dict | None = None,
        turn_id: str | None = None,
    ) -> tuple[str, bool]:
        call_id = "call-" + uuid.uuid4().hex[:10]
        args_preview = json.dumps(call.arguments, ensure_ascii=False)[:300]
        emit(
            "tool_call_start",
            {"call_id": call_id, "tool": call.name, "args_preview": args_preview},
        )
        trace.log(
            "tool_call_start",
            {"call_id": call_id, "tool": call.name, "args": call.arguments},
        )
        started = time.monotonic()

        # lifecycle hook: on_tool_call runs before the tool; its stdout is
        # annotated onto the tool result below (【钩子附注】)
        hook_records: list[dict] = []
        try:
            hook_records = self.hooks.run(
                "on_tool_call",
                {
                    "MOONSTRIDE_SESSION_ID": session_id,
                    "MOONSTRIDE_TURN_ID": turn_id or "",
                    "MOONSTRIDE_TOOL": call.name,
                    "MOONSTRIDE_TOOL_ARGS": json.dumps(
                        call.arguments, ensure_ascii=False
                    ),
                },
            )
            for record in hook_records:
                if not record.get("ok"):
                    emit(
                        "status",
                        {
                            "text": (
                                f"钩子执行失败：{record.get('command')}（"
                                f"{record.get('error') or 'exit code'}）"
                            )[:200]
                        },
                    )
        except Exception as exc:  # noqa: BLE001 - hooks never block the turn
            emit("status", {"text": f"钩子执行失败：{exc}"[:200]})

        tool = self.tools.get(call.name)
        decision = self.policy.classify(call.name, call.arguments)

        if self.tools.is_disabled(call.name):
            ok = False
            result = f"[tool_error:tool_disabled] tool disabled (code {TOOL_DISABLED})"
            if counters is not None:
                counters.setdefault("errors", []).append((call.name, "tool_disabled"))
            self.audit.record(
                "tool_disabled",
                {"session_id": session_id, "tool": call.name, "args": args_preview},
            )
        elif tool is None:
            ok = False
            result = f"[tool_error:needs_alternative] unknown tool: {call.name}"
            if counters is not None:
                counters.setdefault("errors", []).append((call.name, "needs_alternative"))
        elif decision == "deny":
            ok = False
            result = f"[denied] policy denied tool {call.name}"
            self.audit.record(
                "tool_denied",
                {"session_id": session_id, "tool": call.name, "args": args_preview},
            )
        else:
            needs_approval = decision == "prompt" or bool(tool.requires_approval)
            approved = True
            skip_note = ""
            if needs_approval:
                mode = self._ask_mode()
                read_only = bool(getattr(tool, "read_only", False))
                if mode == "skip" and not read_only:
                    # 安全优先：skip 只放行只读类，写入/执行类自动拒绝
                    approved = False
                    skip_note = f"已跳过审批，未执行（ask_user_policy=skip，{call.name} 需要审批）"
                elif read_only and mode in ("skip", "auto"):
                    approved = True  # 只读放行，不阻塞
                else:
                    reason = (
                        "run_shell 会执行任意命令，需要人工确认"
                        if call.name == "run_shell"
                        else "该操作需要人工审批"
                    )
                    emit(
                        "approval_request",
                        {
                            "call_id": call_id,
                            "tool": call.name,
                            "args_preview": args_preview,
                            "reason": reason,
                        },
                    )
                    self.notifier.notify(
                        "approval_request", session_id, f"{call.name}: {reason}"
                    )
                    trace.log(
                        "approval_request",
                        {"call_id": call_id, "tool": call.name, "reason": reason},
                    )
                    if self.wait_approval is not None:
                        approved = bool(self.wait_approval(call_id))
                    else:
                        approved = False
                    self.audit.record(
                        "approval",
                        {
                            "session_id": session_id,
                            "call_id": call_id,
                            "tool": call.name,
                            "approved": approved,
                        },
                    )
            if approved:
                attempts = 0
                while True:
                    attempts += 1
                    try:
                        result = str(
                            tool.run(
                                self.tools.context(provider=self.provider),
                                call.arguments,
                            )
                        )
                        ok = True
                        break
                    except Exception as exc:  # ToolError and unexpected failures
                        kind = getattr(exc, "kind", "needs_escalation")
                        if kind == "retryable" and attempts <= 2:
                            # retryable failures get exactly one retry
                            if counters is not None:
                                counters["retries"] = int(counters.get("retries") or 0) + 1
                            trace.log(
                                "tool_retry",
                                {"call_id": call_id, "tool": call.name, "attempt": attempts},
                            )
                            continue
                        ok = False
                        result = f"[tool_error:{kind}] {exc}"
                        if counters is not None:
                            counters.setdefault("errors", []).append((call.name, kind))
                        self.audit.record(
                            "tool_error",
                            {
                                "session_id": session_id,
                                "tool": call.name,
                                "kind": kind,
                                "message": str(exc)[:500],
                            },
                        )
                        break
            else:
                ok = False
                result = skip_note or "[denied] 用户拒绝或审批超时（300s 视为拒绝）"

        result = result[:TOOL_RESULT_MAX_CHARS]
        note = format_tool_note(hook_records)
        if note:
            result += note  # 钩子 stdout 作为工具结果附注注入上下文
        duration_ms = int((time.monotonic() - started) * 1000)
        emit(
            "tool_call_end",
            {
                "call_id": call_id,
                "ok": ok,
                "result_preview": result[:300],
                "duration_ms": duration_ms,
            },
        )
        self.audit.record(
            "tool_call",
            {
                "session_id": session_id,
                "call_id": call_id,
                "tool": call.name,
                "ok": ok,
                "decision": decision,
                "duration_ms": duration_ms,
            },
        )
        trace.log(
            "tool_call_end",
            {
                "call_id": call_id,
                "tool": call.name,
                "ok": ok,
                "duration_ms": duration_ms,
                "result": result[:1000],
            },
        )
        return result, ok

    def _extract_facts_via_model(self, user_text, final_text, emit, trace) -> list[str] | None:
        """LLM-assisted memory extraction via config.memory_model.

        Enabled when ``memory_model`` is set (its model) or when a real main
        model is configured (default = main model). Returns the extracted
        facts, or None to fall back to heuristic extraction — never fakes a
        model call it could not make.
        """
        model = str(self.config.get("memory_model", default="") or "")
        main_provider = str(self.config.get("model", "provider", default="mock") or "mock")
        if not model and main_provider == "mock":
            return None
        provider = self.memory_provider
        if provider is None:
            provider = (
                llm_registry.get_model_provider(self.config, model)
                if model
                else self.provider
            )
        if provider is None:
            return None
        prompt = (
            "从下面的对话中抽取值得长期记住的事实性记忆，每行一条，最多 5 条；"
            "没有值得记住的事实就输出 NONE。\n\n"
            f"用户：{(user_text or '')[:800]}\n助手：{(final_text or '')[:1200]}"
        )
        try:
            turn = provider.chat(
                [
                    ChatMessage("system", "你是记忆整理助手，只输出事实条目。"),
                    ChatMessage("user", prompt),
                ],
                None,
            )
        except Exception as exc:  # noqa: BLE001
            trace.log("memory_model_error", {"message": str(exc)[:200]})
            return None
        content = (turn.content or "").strip()
        if not content or content.upper().startswith("NONE"):
            return []
        facts = []
        for line in content.splitlines():
            line = line.strip().lstrip("-•* ").strip()
            if len(line) >= 4 and line.upper() != "NONE":
                facts.append(line[:300])
        return facts[:5]

    # ------------------------------------------------------------------
    def _run_turn_hooks(self, kind: str, env: dict, emit: Callable, trace: Trace) -> None:
        """Run lifecycle hooks; failures surface as status events, never block."""
        try:
            records = self.hooks.run(kind, env)
        except Exception as exc:  # noqa: BLE001
            emit("status", {"text": f"钩子执行失败：{exc}"[:200]})
            return
        for record in records:
            if record.get("ok"):
                trace.log("hook", {"kind": kind, "command": record.get("command"), "ok": True})
            else:
                emit(
                    "status",
                    {
                        "text": (
                            f"钩子执行失败：{record.get('command')}（"
                            f"{record.get('error') or 'exit code'}）"
                        )[:200]
                    },
                )
                trace.log(
                    "hook",
                    {
                        "kind": kind,
                        "command": record.get("command"),
                        "ok": False,
                        "error": record.get("error"),
                    },
                )

    # ------------------------------------------------------------------
    # reflect helpers
    def _safe_put(
        self,
        mem_type: str,
        content: str,
        *,
        summary: str | None = None,
        source: str | None = None,
        confidence: float = 1.0,
        importance: float | None = None,
        metadata: dict | None = None,
        emit: Callable | None = None,
        trace: Trace | None = None,
    ) -> int | None:
        """Write one memory; sensitive content is rejected by the store."""
        try:
            mem_id = self.memory.put(
                mem_type,
                content,
                summary=summary,
                source=source,
                confidence=confidence,
                importance=importance,
                metadata=metadata,
            )
        except ValueError as exc:
            if trace is not None:
                trace.log("memory_skipped", {"reason": str(exc)[:200]})
            return None
        if emit is not None:
            emit(
                "memory_written",
                {"id": mem_id, "type": mem_type, "summary": (summary or content)[:120]},
            )
        self.audit.record(
            "memory_write", {"id": mem_id, "type": mem_type, "source": source or ""}
        )
        return mem_id

    def _tune_behavior(self, turn_id: str, emit, trace: Trace) -> None:
        """Consecutive same-class tool errors -> 避坑提示 semantic memory."""
        signature = self.stats.repeated_failure_signature(2)
        if not signature:
            return
        tool, kind = signature
        content = (
            f"避坑提示：工具 {tool} 连续多轮因「{kind}」错误失败，"
            f"后续应换一种方法或先修正参数再调用，不要重复同样的调用。"
        )
        existing = memory_retrieval.search(
            self.memory, f"避坑提示 {tool}", type="semantic", limit=5
        )
        for item in existing:
            body = item.get("content") or ""
            if "避坑提示" in body and tool in body:
                return  # already tuned for this tool
        self._safe_put(
            "semantic",
            content,
            summary=f"避坑提示：{tool}",
            source="behavior_tuned",
            confidence=0.8,
            importance=0.9,
            emit=emit,
            trace=trace,
        )
        entry = self.evolution.record(
            "behavior_tuned",
            f"写入避坑提示：{tool}",
            evidence=f"近 2 轮同类工具错误: tool={tool}, kind={kind}",
        )
        trace.log("behavior_tuned", entry)

    def _extract_skills(
        self,
        subtasks: list[str],
        segment_tools: list[list[tuple[str, bool]]],
        segment_ok: list[bool],
        applied_ids: set[str],
        trace: Trace,
    ) -> None:
        """Successful multi-step segments -> skill proposal / merge / promote."""
        for seg, calls, ok in zip(subtasks, segment_tools, segment_ok):
            if not ok or len(calls) < 2 or not all(success for _, success in calls):
                continue
            tool_names = [name for name, _ in calls]
            draft = skill_extractor.propose(seg, tool_names)
            if not draft:
                continue
            matches = self._skills.match(
                seg, enabled_only=False, min_score=SKILL_MERGE_MIN_SCORE, limit=1
            )
            if matches and matches[0]["skill"]["id"] not in applied_ids:
                skill = matches[0]["skill"]
                self._skills.reinforce(
                    skill["id"], f"merged similar task: {seg[:80]}"
                )
                skill_id = skill["id"]
                trace.log("skill_reinforced", {"skill_id": skill_id, "task": seg[:200]})
            else:
                created = self._skills.create(
                    name=draft["name"],
                    description=draft["description"],
                    keywords=draft["keywords"],
                    body=draft["body"],
                    source="extracted",
                    enabled=False,
                    uses=1,
                    success_count=1,
                    first_event=f"extracted from task: {seg[:80]}",
                )
                skill_id = created["id"]
                trace.log("skill_extracted", {"skill_id": skill_id, "task": seg[:200]})
            if self._skills.check_promotion(skill_id):
                item = self._skills.load(skill_id) or {}
                entry = self.evolution.record(
                    "skill_promoted",
                    f"技能「{item.get('name', skill_id)}」自动晋升启用",
                    evidence=(
                        f"uses={item.get('uses')}, "
                        f"success_rate={self._skills.success_rate(item):.2f}"
                    ),
                )
                trace.log("skill_promoted", entry)

    def _reflect(
        self,
        *,
        turn_id: str,
        session_id: str,
        user_text: str,
        final_text: str,
        achieved: bool,
        status: str,
        subtasks: list[str],
        steps: list[str],
        segment_tools: list[list[tuple[str, bool]]],
        segment_ok: list[bool],
        applied: list[dict],
        usage: dict,
        cost_usd: float,
        counters: dict,
        emit: Callable,
        trace: Trace,
    ) -> None:
        # 1) episodic: the turn gist (existing memory_written semantics)
        gist = (
            f"用户: {(user_text or '').strip()[:400]}\n"
            f"助手: {(final_text or '').strip()[:400]}"
        )
        if worth_remembering(gist, source="conversation"):
            summary = gist.replace("\n", " / ")[:120]
            self._safe_put(
                "episodic",
                gist,
                summary=summary,
                source="conversation",
                confidence=0.6,
                importance=memory_extract.score_importance(gist, user_text),
                emit=emit,
                trace=trace,
            )

        # 2) semantic: factual conclusions (memory_model LLM path or heuristics)
        llm_facts = self._extract_facts_via_model(user_text, final_text, emit, trace)
        if llm_facts is not None:
            for fact in llm_facts:
                self._safe_put(
                    "semantic",
                    fact,
                    summary=fact[:120],
                    source=f"turn:{turn_id}",
                    confidence=0.8,
                    importance=memory_extract.score_importance(fact, user_text),
                    emit=emit,
                    trace=trace,
                )
        else:
            for prefix, text in (("用户", user_text), ("助手", final_text)):
                for fact in memory_extract.extract_facts(text or ""):
                    reused = gist.lower().count(fact[:20].lower()) > 1
                    self._safe_put(
                        "semantic",
                        f"{prefix}表述：{fact}",
                        summary=fact[:120],
                        source=f"turn:{turn_id}",
                        confidence=0.7,
                        importance=memory_extract.score_importance(
                            fact, user_text, reused=reused
                        ),
                        emit=emit,
                        trace=trace,
                    )

        # 3) procedural: successful step patterns
        for seg, calls, ok in zip(subtasks, segment_tools, segment_ok):
            if not ok or len(calls) < 2 or not all(s for _, s in calls):
                continue
            pattern = memory_extract.step_pattern([n for n, _ in calls], seg)
            self._safe_put(
                "procedural",
                pattern,
                summary=f"步骤模式：{' → '.join(n for n, _ in calls)}",
                source=f"turn:{turn_id}",
                confidence=0.7,
                importance=0.6,
                emit=emit,
                trace=trace,
            )

        # 4) skills: application accounting, extraction, promotion gate
        applied_ids: set[str] = set()
        for entry in applied:
            applied_ids.add(entry["skill_id"])
            result = self._skills.record_use(
                entry["skill_id"],
                achieved,
                event=f"applied in {turn_id}: {'success' if achieved else 'failure'}",
            )
            if result and result["retired"]:
                log_entry = self.evolution.record(
                    "skill_retired",
                    f"技能「{entry['name']}」连续失败 3 次自动降级停用",
                    evidence=f"turn_id={turn_id}, consecutive_failures=3",
                )
                trace.log("skill_retired", log_entry)
        self._extract_skills(subtasks, segment_tools, segment_ok, applied_ids, trace)

        # 5) consolidation: episodic overflow -> semantic topic summaries
        if self.memory.count(type="episodic") > memory_consolidate.EPISODIC_MERGE_THRESHOLD:
            stats = memory_consolidate.consolidate(self.memory)
            for event in stats.get("events") or []:
                log_entry = self.evolution.record(
                    event["kind"], event["summary"], event.get("evidence", "")
                )
                trace.log("memory_consolidated", log_entry)

        # 6) stats + behaviour tuning
        tool_errors = [tuple(e) for e in counters.get("errors") or []]
        self.stats.record_turn(
            turn_id,
            status,
            achieved=achieved,
            usage=usage,
            cost_usd=cost_usd,
            tool_retries=int(counters.get("retries") or 0),
            tool_errors=tool_errors,
        )
        self._tune_behavior(turn_id, emit, trace)

    # ------------------------------------------------------------------
    def run(
        self,
        session_id: str,
        user_text: str,
        emit: Callable,
        turn_id: str | None = None,
        task_text: str | None = None,
        group_context: bool = True,
        steer_inbox: list | None = None,
    ) -> TurnResult:
        """Run one turn.

        ``user_text`` is the literal prompt sent to the provider (roundtable
        turns prepend a 【圆桌讨论记录】 block to it); ``task_text`` is the
        underlying task used for planning / recall / skill matching /
        extraction (defaults to ``user_text``). ``group_context`` toggles the
        【圆桌小组·共享上下文】 block (off for roundtable turns, which carry
        the discussion block instead).
        """
        safe_id(session_id)
        task = (task_text if task_text is not None else user_text) or ""
        turn_id = turn_id or ("turn-" + uuid.uuid4().hex[:12])
        trace = Trace(self.config.traces_dir, session_id)
        usage = {"input_tokens": 0, "output_tokens": 0}
        cost_usd = 0.0
        started = time.monotonic()
        status = "done"
        final_text = ""

        self.notifier.emit = emit  # webhook failures surface as status events
        emit("turn_start", {"turn_id": turn_id})
        trace.log("turn_start", {"turn_id": turn_id, "user_text": user_text[:500]})
        self._run_turn_hooks(
            "on_turn_start",
            {"MOONSTRIDE_SESSION_ID": session_id, "MOONSTRIDE_TURN_ID": turn_id},
            emit,
            trace,
        )

        # ---- plan phase -------------------------------------------------
        subtasks = planning.split_subtasks(task)
        steps = planning.plan_steps(subtasks, task)
        emit("plan_update", {"turn_id": turn_id, "steps": steps})
        trace.log("plan_update", {"turn_id": turn_id, "steps": steps})

        self.sessions.append(session_id, "user", user_text)

        counters: dict = {"retries": 0, "errors": []}
        segment_tools: list[list[tuple[str, bool]]] = []
        segment_ok: list[bool] = []
        applied: list[dict] = []
        memories: list[dict] = []

        try:
            # ---- prompt assembly: recall + skill auto-selection ----------
            emit("status", {"text": "检索记忆…"})
            system_prompt, memories, applied = self._build_prompt(
                task,
                turn_id,
                emit,
                trace,
                session_id=session_id,
                include_group_context=group_context,
            )
            trace.log(
                "memory_retrieval",
                {
                    "hits": [m["id"] for m in memories],
                    "skills": [a["skill_id"] for a in applied],
                },
            )
            emit("status", {"text": "思考中…"})

            messages = [ChatMessage("system", system_prompt)]
            messages += self._history_chat_messages(session_id)

            max_turns = int(self.config.get("budget", "max_turns", default=25) or 25)
            max_cost = float(self.config.get("budget", "max_cost_usd", default=1.0) or 0.0)
            tool_schemas = self.tools.schemas()
            multi = len(subtasks) > 1
            segment_finals: list[str] = []
            consec_failures: dict[str, int] = {}
            chat_state = {
                "provider": self.provider,
                "failures": 0,
                "switched": False,
                "tool_steps": 0,
                "recent": [],
            }

            # ---- execute phase: one segment per subtask -----------------
            for seg_index, seg in enumerate(subtasks):
                if multi:
                    messages.append(
                        ChatMessage(
                            "user", f"【子任务 {seg_index + 1}/{len(subtasks)}】{seg}"
                        )
                    )
                seg_final = ""
                seg_calls: list[tuple[str, bool]] = []
                for _step in range(max(1, max_turns)):
                    if self._interrupted(session_id):
                        status = "interrupted"
                        break

                    # followup_mode=steer: mid-turn user input joins the context
                    if steer_inbox:
                        while steer_inbox:
                            extra = steer_inbox.pop(0)
                            messages.append(
                                ChatMessage("user", f"用户中途补充：{extra}")
                            )
                            trace.log("steered", {"text": str(extra)[:200]})

                    emit("status", {"text": "思考中…"})
                    turn = self._chat(
                        messages,
                        tool_schemas,
                        lambda d: emit("assistant_delta", {"text": d}),
                        chat_state,
                        emit,
                        trace,
                    )
                    usage["input_tokens"] += int(turn.usage.get("input_tokens") or 0)
                    usage["output_tokens"] += int(turn.usage.get("output_tokens") or 0)
                    cost_usd += self._cost_for(turn.usage, trace)
                    trace.log(
                        "llm_turn",
                        {
                            "step": _step,
                            "segment": seg_index,
                            "tool_calls": [t.name for t in turn.tool_calls],
                            "usage": turn.usage,
                        },
                    )

                    if turn.tool_calls:
                        self.sessions.append(
                            session_id,
                            "assistant",
                            turn.content or "",
                            tool_calls=[
                                {
                                    "id": t.id,
                                    "name": t.name,
                                    "arguments": t.arguments,
                                }
                                for t in turn.tool_calls
                            ],
                        )
                        messages.append(
                            ChatMessage(
                                "assistant", turn.content or "", tool_calls=turn.tool_calls
                            )
                        )
                        ptc = bool(self.config.get("general", "ptc", default=False))
                        if ptc and len(turn.tool_calls) > 1:
                            # PTC: 并发执行，结果按 call 顺序归并
                            executed = self._execute_parallel(
                                turn.tool_calls,
                                session_id,
                                emit,
                                trace,
                                counters,
                                turn_id,
                            )
                        else:
                            executed = []
                            for call in turn.tool_calls:
                                if self._interrupted(session_id):
                                    status = "interrupted"
                                    break
                                executed.append(
                                    (
                                        call,
                                        self._execute_tool(
                                            call,
                                            session_id,
                                            emit,
                                            trace,
                                            counters,
                                            turn_id=turn_id,
                                        ),
                                    )
                                )
                        # bookkeeping in call order regardless of finish order
                        for call, (result, ok) in executed:
                            seg_calls.append((call.name, ok))
                            if ok:
                                consec_failures[call.name] = 0
                            else:
                                consec_failures[call.name] = (
                                    consec_failures.get(call.name, 0) + 1
                                )
                            messages.append(
                                ChatMessage(
                                    "tool",
                                    result,
                                    name=call.name,
                                    tool_call_id=call.id,
                                )
                            )
                            self.sessions.append(
                                session_id,
                                "tool",
                                result,
                                name=call.name,
                                tool_call_id=call.id,
                            )
                            chat_state["recent"].append(
                                f"{call.name} -> {result[:400]}"
                            )
                            if consec_failures.get(call.name, 0) == 2:
                                # same tool failed twice in a row: force a switch
                                hint = SWITCH_METHOD_HINT.format(tool=call.name)
                                messages.append(ChatMessage("user", hint))
                                trace.log(
                                    "switch_method_hint",
                                    {"tool": call.name, "turn_id": turn_id},
                                )
                        if executed:
                            chat_state["tool_steps"] += len(executed)
                            self._maybe_advise(messages, chat_state, emit, trace)
                        if status == "interrupted":
                            break
                    else:
                        seg_final = turn.content or ""
                        messages.append(ChatMessage("assistant", seg_final))
                        break

                    if max_cost > 0 and cost_usd > max_cost:
                        trace.log(
                            "budget",
                            {"note": "cost budget exceeded", "cost_usd": cost_usd},
                        )
                        status = "done"
                        break

                segment_finals.append(seg_final)
                segment_tools.append(seg_calls)
                segment_ok.append(bool(seg_final.strip()))
                if status == "interrupted" or (
                    max_cost > 0 and cost_usd > max_cost
                ):
                    break

            # every subtask must be accounted for before turn_end
            while len(segment_ok) < len(subtasks):
                segment_tools.append([])
                segment_ok.append(False)
                segment_finals.append("")

            final_text = "\n\n".join(t for t in segment_finals if t.strip())
            if not final_text and status == "done":
                final_text = "（已达到最大轮数或预算上限，未生成最终回答。）"
            if final_text:
                emit("assistant_message", {"text": final_text})
                self.sessions.append(session_id, "assistant", final_text)

        except Exception as exc:
            status = "error"
            trace.log("error", {"message": str(exc)[:500]})
            emit("error", {"message": str(exc)[:500], "code": "loop_error"})
            self.notifier.notify("error", session_id, str(exc)[:500])
            while len(segment_ok) < len(subtasks):
                segment_tools.append([])
                segment_ok.append(False)

        achieved = status == "done" and any(segment_ok)

        # ---- reflect phase ---------------------------------------------
        try:
            emit("status", {"text": "整理记忆…"})
            self._reflect(
                turn_id=turn_id,
                session_id=session_id,
                user_text=task,
                final_text=final_text,
                achieved=achieved,
                status=status,
                subtasks=subtasks,
                steps=steps,
                segment_tools=segment_tools,
                segment_ok=segment_ok,
                applied=applied,
                usage=usage,
                cost_usd=cost_usd,
                counters=counters,
                emit=emit,
                trace=trace,
            )
        except Exception as exc:
            trace.log("error", {"message": f"reflect failed: {exc}"[:500]})

        # final plan_update: every step marked ✓/✗ before turn_end
        if len(subtasks) > 1:
            done_marks = list(segment_ok)
        else:
            done_marks = [True, achieved, achieved][: len(steps)] or [achieved]
        final_steps = planning.mark_steps(steps, achieved, per_step=done_marks)
        emit("plan_update", {"turn_id": turn_id, "steps": final_steps})
        trace.log("plan_update", {"turn_id": turn_id, "steps": final_steps, "final": True})

        duration_ms = int((time.monotonic() - started) * 1000)
        self._run_turn_hooks(
            "on_turn_end",
            {"MOONSTRIDE_SESSION_ID": session_id, "MOONSTRIDE_TURN_ID": turn_id},
            emit,
            trace,
        )
        emit(
            "turn_end",
            {
                "turn_id": turn_id,
                "status": status,
                "usage": {
                    "input_tokens": usage["input_tokens"],
                    "output_tokens": usage["output_tokens"],
                },
                "cost_usd": round(cost_usd, 6),
                "duration_ms": duration_ms,
            },
        )
        trace.log(
            "turn_end",
            {"turn_id": turn_id, "status": status, "usage": usage, "cost_usd": cost_usd},
        )
        # notifications.webhook_url: turn_end delivery (background, non-blocking)
        self.notifier.notify("turn_end", session_id, f"turn {turn_id} {status}")
        # auto_cleanup: at most once per day after turn_end
        try:
            self.cleanup.maybe_run()
        except Exception as exc:  # noqa: BLE001 - cleanup never breaks the turn
            trace.log("cleanup_error", {"message": str(exc)[:200]})
        return TurnResult(
            status=status,
            turn_id=turn_id,
            usage=usage,
            cost_usd=round(cost_usd, 6),
            final_text=final_text,
        )
