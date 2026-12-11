#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Moonstride 自进化机制验证脚本（可独立运行）。

    python scripts/demo-self-evolution.py

不联网、不装依赖（纯 stdlib），使用临时配置目录与确定性脚本 Provider，
逐项验证「真·自记忆 / 真·自进化 / 真·自处理」三大机制真实生效，并输出
人类可读的验证报告。全部通过时退出码为 0，任一失败退出码为 1。

验证项（对应 docs/self-evolution.md 的「验证方法」）：
  1  记忆写入 + 召回注入（断言 provider 收到的 prompt）
  2  敏感信息不入库
  3  技能自动提炼（技能文件落盘）
  4  相似任务合并强化 + 晋升门禁（uses>=3 且成功率>=80%）
  5  技能自动选用（第 3 轮 prompt 注入技能 + skill_applied 事件）
  6  计划-执行-反思（plan_update 子任务清单 + 全部勾销）
  7  工具连续失败强制换方法（prompt 注入「换方法」指令）
  8  行为自调（同类错误 2 轮 -> 避坑提示 semantic 记忆 + behavior_tuned）
  9  记忆巩固（episodic 超阈值 -> semantic 摘要 + memory_consolidated）
 10  进化事件流（evolution/list 真实可查）
 11  RPC 契约（skills/list、skills/get、skills/set_enabled、evolution/list）
 12  turn 统计（stats.json 成功率/重试/成本）
"""

from __future__ import annotations

import io
import sys
import tempfile
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "kernel"))

from moonstride.config import Config  # noqa: E402
from moonstride.evolution.log import EvolutionLog  # noqa: E402
from moonstride.evolution.stats import StatsTracker  # noqa: E402
from moonstride.llm.base import AssistantTurn, Provider, ToolCall  # noqa: E402
from moonstride.loop import AgentLoop, SessionStore  # noqa: E402
from moonstride.memory import consolidate as memory_consolidate  # noqa: E402
from moonstride.memory.store import MemoryStore  # noqa: E402
from moonstride.rpc import Kernel  # noqa: E402
from moonstride.security.audit import AuditLog  # noqa: E402
from moonstride.security.permissions import Policy  # noqa: E402
from moonstride.skills.store import SkillsStore  # noqa: E402
from moonstride.tools.registry import ToolsRegistry  # noqa: E402

TASK_A = "读取 notes.md 并总结要点、把总结要点写入 summary.md"
TASK_B = "读取 notes.md 并总结要点、把总结要点写入 report.md"
TASK_C = "读取 notes.md 并总结要点"


class ScriptedProvider(Provider):
    """确定性 Provider：按脚本返回工具调用/最终回答，并记录全部入参。"""

    id = "demo-scripted"

    def __init__(self, turns, default=None):
        self.turns = list(turns)
        self.default = default if default is not None else AssistantTurn(content="完毕。")
        self.seen = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return self.default
        return self.turns.pop(0)


def multi_step_turns(target: str):
    """一轮「多步任务」：2 个子任务 x (2 次工具调用 + 总结)。"""
    return [
        AssistantTurn(
            content="",
            tool_calls=[
                ToolCall("d1", "read_file", {"path": "notes.md"}),
                ToolCall("d2", "list_dir", {"path": "."}),
            ],
        ),
        AssistantTurn(content="要点：发布日期为 6 月 1 日。"),
        AssistantTurn(
            content="",
            tool_calls=[
                ToolCall("d3", "write_file", {"path": target, "content": "要点已写入"}),
                ToolCall("d4", "read_file", {"path": target}),
            ],
        ),
        AssistantTurn(content=f"已写入 {target}。"),
    ]


class FailingProvider(Provider):
    id = "demo-failing"

    def __init__(self):
        self.seen = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        return AssistantTurn(
            content="",
            tool_calls=[ToolCall("f1", "read_file", {"path": "missing-file.txt"})],
        )


# ----------------------------------------------------------------------
RESULTS = []


def check(name: str, fn) -> None:
    try:
        evidence = fn()
        RESULTS.append((name, True, evidence or ""))
    except AssertionError as exc:
        RESULTS.append((name, False, f"断言失败: {exc}"))
    except Exception:  # noqa: BLE001
        RESULTS.append((name, False, traceback.format_exc(limit=2).strip()))


class Demo:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="moonstride-demo-")
        self.config = Config(base_dir=self.tmp.name)
        (self.config.workspace_dir / "notes.md").write_text(
            "Project Moonstride notes: the launch date is June 1.", encoding="utf-8"
        )
        self.memory = MemoryStore(self.config.memory_db_path)
        self.sessions = SessionStore(self.config.sessions_dir)
        self.tools = ToolsRegistry(self.config, self.memory)
        self.policy = Policy(self.config)
        self.audit = AuditLog(self.config.audit_dir)
        self.skills = SkillsStore(self.config.skills_dir)
        self.evolution = EvolutionLog(self.config.base_dir / "evolution.jsonl")
        self.stats = StatsTracker(self.config.base_dir / "stats.json")
        self.events = []

    def emit(self, kind, data=None):
        self.events.append((kind, dict(data or {})))

    def loop(self, provider, wait_approval=None):
        return AgentLoop(
            config=self.config,
            memory=self.memory,
            sessions=self.sessions,
            tools=self.tools,
            policy=self.policy,
            audit=self.audit,
            wait_approval=wait_approval,
            provider=provider,
            skills=self.skills,
            evolution=self.evolution,
            stats=self.stats,
        )

    def turn(self, provider, text):
        session = self.sessions.create()
        return self.loop(provider).run(session["session_id"], text, self.emit)

    def close(self):
        self.memory.close()
        self.tmp.cleanup()


def snippet(text: str, key: str, width: int = 90) -> str:
    idx = text.find(key)
    if idx < 0:
        return text[:width]
    start = max(0, idx - 20)
    return text[start : start + width].replace("\n", " ⏎ ")


def main() -> int:
    demo = Demo()
    provider_mem = ScriptedProvider(
        [
            AssistantTurn(content="好的，我记住了：你的代号是北斗七星。"),
            AssistantTurn(content="你的代号是北斗七星。"),
        ]
    )

    # ---- 1. 记忆写入 + 召回注入 ---------------------------------------
    def check_memory_recall():
        demo.turn(provider_mem, "请记住：我的代号是北斗七星。")
        rows = [r for r in demo.memory.all_rows() if "北斗七星" in r["content"]]
        assert rows, "第 1 轮没有写入事实"
        assert any(r["type"] == "semantic" for r in rows), "事实未进入 semantic 层"
        demo.turn(provider_mem, "我的代号是什么？")
        prompt = provider_mem.seen[-1][0].content
        assert "【相关记忆】" in prompt, "第 2 轮 prompt 没有相关记忆块"
        block = prompt.split("【相关记忆】", 1)[1]
        assert "北斗七星" in block, "召回块里没有第 1 轮的事实"
        return f"semantic 条目 {len(rows)} 条；第 2 轮 prompt 片段: …{snippet(block, '北斗七星')}…"

    # ---- 2. 敏感信息不入库 -------------------------------------------
    def check_secret_filter():
        secret = "".join(["api_key", "=sk-", "live-abc1234567890"])
        demo.turn(
            ScriptedProvider([AssistantTurn(content="已记录 " + secret)]),
            "请记住：" + secret,
        )
        leaked = [r for r in demo.memory.all_rows() if secret in r["content"]]
        assert not leaked, "敏感信息进入了记忆库"
        return "含 token 形态的输入未出现在任何记忆条目中"

    # ---- 3/4/5. 技能：提炼 -> 合并晋升 -> 自动选用 ---------------------
    provider_skill = ScriptedProvider(
        multi_step_turns("summary.md")
        + multi_step_turns("report.md")
        + [AssistantTurn(content="要点已整理。")]
    )

    def check_skill_extract():
        demo.turn(provider_skill, TASK_A)
        items = demo.skills.list()
        assert items, "第 1 轮没有提炼出技能"
        sid = items[0]["id"]
        path = demo.config.skills_dir / sid / "skill.json"
        assert path.exists(), "技能文件未落盘"
        skill = demo.skills.load(sid)
        assert skill["source"] == "extracted" and not skill["enabled"]
        return f"技能 {sid}（source=extracted，观察中）: {path}"

    def check_skill_promote():
        demo.turn(provider_skill, TASK_B)
        items = demo.skills.list()
        assert len(items) == 1, f"相似任务没有合并强化: {items}"
        skill = demo.skills.load(items[0]["id"])
        assert skill["uses"] >= 3, f"uses={skill['uses']} 未达晋升门槛"
        assert skill["enabled"], "晋升门禁未放行（uses>=3 且成功率>=80%）"
        kinds = [e["kind"] for e in demo.evolution.list()]
        assert "skill_promoted" in kinds, "evolution/list 缺少 skill_promoted"
        return (
            f"uses={skill['uses']}, success_rate={demo.skills.success_rate(skill):.2f}, "
            f"enabled={skill['enabled']}（uses>=3 且成功率>=80% 自动晋升）"
        )

    def check_skill_apply():
        result = demo.turn(provider_skill, TASK_C)
        prompt = provider_skill.seen[-1][0].content
        name = demo.skills.list()[0]["name"]
        assert "【可用技能】" in prompt, "第 3 轮 prompt 未注入技能"
        assert name in prompt, "注入的技能名不匹配"
        applied = [d for k, d in demo.events if k == "skill_applied"]
        assert applied, "缺少 skill_applied 事件"
        assert applied[-1]["turn_id"] == result.turn_id
        return (
            f"技能「{name}」已注入第 3 轮 prompt；skill_applied(skill_id="
            f"{applied[-1]['skill_id']}, turn_id={result.turn_id})"
        )

    # ---- 6. 计划-执行-反思 -------------------------------------------
    def check_plan_reflect():
        provider = ScriptedProvider(multi_step_turns("summary2.md"))
        before = len(demo.events)
        result = demo.turn(provider, TASK_A)
        turn_events = demo.events[before:]
        kinds = [k for k, _ in turn_events]
        plans = [d for k, d in turn_events if k == "plan_update"]
        assert kinds[0] == "turn_start" and kinds[1] == "plan_update", f"顺序错误: {kinds[:3]}"
        assert plans[0]["turn_id"] == result.turn_id
        assert len(plans[0]["steps"]) == 2, f"子任务拆分错误: {plans[0]['steps']}"
        assert all(s.startswith("✓ ") for s in plans[-1]["steps"]), f"未全部勾销: {plans[-1]}"
        assert kinds[-1] == "turn_end"
        tool_calls = [d for k, d in turn_events if k == "tool_call_start"]
        assert len(tool_calls) >= 4, "子任务未逐个执行"
        return f"plan_update: {plans[0]['steps']} -> {plans[-1]['steps']}（{len(tool_calls)} 次工具调用后 turn_end）"

    # ---- 7. 连续失败强制换方法 ----------------------------------------
    def check_switch_method():
        provider = FailingProvider()
        demo.config.set_patch({"budget": {"max_turns": 3, "max_cost_usd": 1.0}})
        demo.turn(provider, "读取 missing-file.txt 的内容")
        assert len(provider.seen) >= 3, "预算设置后应执行 3 次思考"
        texts = [m.content for m in provider.seen[2]]
        assert any("【内核提示】" in t and "换一种方法" in t for t in texts), "未注入换方法指令"
        early = [m.content for m in provider.seen[1]]
        assert not any("【内核提示】" in t for t in early), "换方法指令注入过早"
        return "同一工具第 2 次失败后，第 3 次思考的 prompt 含「换一种方法」指令"

    # ---- 8. 行为自调 ---------------------------------------------------
    def check_behavior_tuning():
        for _ in range(3):
            demo.turn(FailingProvider(), "读取 missing-file.txt 的内容")
        pitfalls = [
            r
            for r in demo.memory.all_rows()
            if r["type"] == "semantic" and "避坑提示" in r["content"]
        ]
        assert pitfalls, "没有写入避坑提示"
        assert "read_file" in pitfalls[0]["content"]
        kinds = [e["kind"] for e in demo.evolution.list()]
        assert "behavior_tuned" in kinds, "evolution/list 缺少 behavior_tuned"
        return f"semantic 避坑提示（importance={pitfalls[0]['importance']:.1f}）: {pitfalls[0]['content'][:60]}…"

    # ---- 9. 记忆巩固 ---------------------------------------------------
    def check_consolidation():
        for i in range(30):
            demo.memory.put("episodic", f"每周一上午十点开量子计算例会讨论进度 {i}", summary=f"量子例会 {i}")
            if i < 26:
                demo.memory.put("episodic", f"发布流程要求先跑测试再打标签 第 {i} 次", summary=f"发布流程 {i}")
        demo.turn(ScriptedProvider([AssistantTurn(content="好的，已完成。")]), "帮我确认 notes.md 的内容")
        semantic = [
            r for r in demo.memory.all_rows()
            if r["type"] == "semantic" and "主题摘要" in r["content"]
        ]
        assert semantic, "episodic 超阈值后没有生成 semantic 摘要"
        kinds = [e["kind"] for e in demo.evolution.list()]
        assert "memory_consolidated" in kinds, "evolution/list 缺少 memory_consolidated"
        src = semantic[0]["metadata"].get("source_ids") or []
        return f"{len(src)} 条 episodic 聚合为 semantic 摘要 #{semantic[0]['id']}（importance={semantic[0]['importance']:.2f}）"

    # ---- 10. 进化事件流 ------------------------------------------------
    def check_evolution_log():
        events = demo.evolution.list(limit=50)
        kinds = sorted({e["kind"] for e in events})
        assert events, "evolution/list 为空"
        expected = {"skill_promoted", "skill_applied", "memory_consolidated", "behavior_tuned"}
        assert expected.issubset(set(kinds)), f"缺少事件类型: {expected - set(kinds)}"
        return f"共 {len(events)} 条事件，类型: {', '.join(kinds)}"

    # ---- 11. RPC 契约 --------------------------------------------------
    def check_rpc_contract():
        kernel = Kernel(demo.config, stdout=io.StringIO())
        listing = kernel.handle("skills/list", {})
        item_keys = {
            "id", "name", "description", "enabled", "source", "uses",
            "success_rate", "created_at",
        }
        assert listing["skills"], "skills/list 为空"
        assert set(listing["skills"][0].keys()) == item_keys, "skills/list 项字段不符"
        sid = listing["skills"][0]["id"]
        got = kernel.handle("skills/get", {"id": sid})
        assert set(got.keys()) == {
            "id", "name", "description", "body", "keywords", "enabled",
            "uses", "success_rate", "source", "history",
        }, "skills/get 字段不符"
        assert set(got["history"][0].keys()) == {"at", "event"}
        toggled = kernel.handle("skills/set_enabled", {"id": sid, "enabled": True})
        assert toggled["ok"] is True and toggled["skill"]["enabled"] is True
        try:
            kernel.handle("skills/get", {"id": "sk-none"})
            raise AssertionError("未知技能应报 -32020")
        except Exception as exc:  # noqa: BLE001
            assert getattr(exc, "code", None) == -32020, f"错误码不对: {exc}"
        evo = kernel.handle("evolution/list", {"limit": 50})
        for e in evo["events"]:
            assert set(e.keys()) == {"id", "kind", "summary", "evidence", "created_at"}
        kernel.memory.close()
        return "skills/list、skills/get(-32020)、skills/set_enabled、evolution/list 全部符合契约"

    # ---- 12. turn 统计 -------------------------------------------------
    def check_stats():
        agg = demo.stats.aggregate()
        assert agg.get("turns", 0) >= 5, f"统计轮数异常: {agg}"
        assert "success_rate" in agg and "avg_tool_retries" in agg and "total_cost_usd" in agg
        return (
            f"turns={agg['turns']}, success_rate={agg['success_rate']:.2f}, "
            f"avg_tool_retries={agg['avg_tool_retries']:.2f}, total_cost_usd={agg['total_cost_usd']}"
        )

    check("1 真·自记忆：事实写入 -> 下一轮 prompt 召回注入", check_memory_recall)
    check("2 真·自记忆：敏感信息不入库", check_secret_filter)
    check("3 真·自进化：成功多步任务自动提炼技能（观察区）", check_skill_extract)
    check("4 真·自进化：相似任务合并强化 + 晋升门禁放行", check_skill_promote)
    check("5 真·自进化：技能自动选用注入 prompt（skill_applied）", check_skill_apply)
    check("6 真·自处理：计划-执行-反思，全部勾销才 turn_end", check_plan_reflect)
    check("7 真·自处理：工具连续失败强制换方法", check_switch_method)
    check("8 真·自处理：行为自调写入避坑提示（behavior_tuned）", check_behavior_tuning)
    check("9 真·自记忆：episodic 超阈值合并出 semantic 摘要", check_consolidation)
    check("10 真·自进化：evolution/list 事件流真实可查", check_evolution_log)
    check("11 RPC 契约：skills/* 与 evolution/list 签名核验", check_rpc_contract)
    check("12 turn 统计：成功率/重试/成本入 stats", check_stats)

    demo.close()

    # ---- 报告 ----------------------------------------------------------
    width = 72
    print("=" * width)
    print(" Moonstride 自进化机制验证报告")
    print("=" * width)
    passed = 0
    for i, (name, ok, evidence) in enumerate(RESULTS, 1):
        status = "PASS" if ok else "FAIL"
        passed += 1 if ok else 0
        dots = "." * max(2, width - len(name) - len(status) - 4)
        print(f"[{i:2d}] {name} {dots} {status}")
        if evidence:
            print(f"      证据: {evidence}")
    print("-" * width)
    print(f" 共 {len(RESULTS)} 项，通过 {passed} 项，失败 {len(RESULTS) - passed} 项。")
    print(f" 详细机制与复现步骤见 docs/self-evolution.md")
    print("=" * width)
    return 0 if passed == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(main())
