"""Settings schema: config round-trip and the agents.* behaviours.

Every MiniMax Code settings field must round-trip through config/set +
config/get untouched (voice is UI-only and must not break the kernel), and
the two kernel behaviours must be real:
- agents.roundtable_max replaces the fixed group-size cap (validation synced)
- agents.share_memory=false switches off the group shared-context injection
"""

import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.llm.base import AssistantTurn, ChatMessage, Provider
from moonstride.rpc import Kernel, RpcError

GROUP_ITEM_KEYS = {"id", "name", "session_ids", "created_at"}


class RecordingProvider(Provider):
    id = "recording"

    def __init__(self, turns):
        self.turns = list(turns)
        self.seen: list[list[ChatMessage]] = []

    def chat(self, messages, tools=None, on_delta=None):
        self.seen.append(list(messages))
        if not self.turns:
            return AssistantTurn(content="（脚本已耗尽）")
        return self.turns.pop(0)


class SettingsTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        self.kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(self.kernel.memory.close)
        self.events: list[dict] = []
        self.kernel.send_event = lambda params: self.events.append(dict(params))

    def new_session(self, title: str = "") -> str:
        return self.kernel.handle("session/new", {"title": title})["session_id"]

    def set_provider(self, turns) -> RecordingProvider:
        provider = RecordingProvider(turns)
        self.kernel.loop_provider = provider
        return provider


class TestConfigRoundTrip(SettingsTestBase):
    def test_all_settings_fields_round_trip(self):
        patch = {
            "tools": {"read_file": False, "web_fetch": True, "run_command": False},
            "voice": {"input_enabled": False, "tts_enabled": True, "rate": 1.5},
            "browser": {
                "tool_enabled": False,
                "timeout_s": 12,
                "user_agent": "MyUA/1.0",
            },
            "mcp": {
                "servers": [
                    {
                        "id": "srv",
                        "name": "Srv",
                        "command": "python",
                        "args": ["x.py"],
                        "enabled": False,
                    }
                ]
            },
            "hooks": {"on_turn_start": ["echo a"], "on_turn_end": [], "on_tool_call": []},
            "code_review": {"enabled": False, "checklist": "只看安全"},
            "worktree": {"base_dir": "C:/work/repo"},
            "agents": {"roundtable_max": 3, "share_memory": False},
        }
        result = self.kernel.handle("config/set", {"patch": patch})
        config = result["config"]
        for key, value in patch.items():
            self.assertEqual(config[key], value, key)
        # config/get is consistent
        got = self.kernel.handle("config/get", {})["config"]
        for key, value in patch.items():
            self.assertEqual(got[key], value, key)
        # voice is UI-only: a normal turn still runs fine with odd values
        provider = self.set_provider([AssistantTurn(content="好。")])
        session = self.new_session()
        result = self.kernel.handle("session/prompt", {"session_id": session, "text": "你好"})
        self.assertEqual(result["status"], "done")
        self.assertTrue(provider.seen)

    def test_defaults_present_for_every_field(self):
        config = self.kernel.handle("config/get", {})["config"]
        for key in (
            "tools",
            "voice",
            "browser",
            "mcp",
            "hooks",
            "code_review",
            "worktree",
            "agents",
        ):
            self.assertIn(key, config, key)
        self.assertIn("input_enabled", config["voice"])
        self.assertIn("tts_enabled", config["voice"])
        self.assertIn("rate", config["voice"])
        self.assertIn("tool_enabled", config["browser"])
        self.assertIn("timeout_s", config["browser"])
        self.assertIn("user_agent", config["browser"])
        self.assertIn("servers", config["mcp"])
        for kind in ("on_turn_start", "on_turn_end", "on_tool_call"):
            self.assertIn(kind, config["hooks"])
        self.assertIn("checklist", config["code_review"])
        self.assertIn("base_dir", config["worktree"])
        self.assertEqual(config["agents"]["roundtable_max"], 6)
        self.assertTrue(config["agents"]["share_memory"])


class TestRoundtableMax(SettingsTestBase):
    def test_roundtable_max_replaces_fixed_cap(self):
        sessions = [self.new_session() for _ in range(3)]
        self.kernel.handle(
            "groups/create", {"name": "三人组", "session_ids": sessions}
        )  # default cap 6: fine

        self.kernel.handle("config/set", {"patch": {"agents": {"roundtable_max": 2}}})
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "groups/create", {"name": "超限组", "session_ids": sessions}
            )
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("2", cm.exception.message)

        # two members still work under the cap of 2
        group = self.kernel.handle(
            "groups/create", {"name": "两人组", "session_ids": sessions[:2]}
        )["group"]
        self.assertEqual(set(group.keys()), GROUP_ITEM_KEYS)

    def test_roundtable_max_clamped_to_2_6(self):
        sessions = [self.new_session() for _ in range(7)]
        self.kernel.handle("config/set", {"patch": {"agents": {"roundtable_max": 99}}})
        with self.assertRaises(RpcError):  # still capped at 6
            self.kernel.handle(
                "groups/create", {"name": "超员", "session_ids": sessions}
            )
        self.assertEqual(self.kernel.groups.max_members(), 6)


class TestShareMemory(SettingsTestBase):
    def test_share_memory_false_disables_shared_context(self):
        s1, s2 = self.new_session("甲"), self.new_session("乙")
        self.kernel.handle(
            "groups/create", {"name": "组", "session_ids": [s1, s2]}
        )
        provider = self.set_provider(
            [
                AssistantTurn(content="甲的观点：先做数据清洗。"),
                AssistantTurn(content="乙收到。"),
            ]
        )
        self.kernel.handle("session/prompt", {"session_id": s1, "text": "分析数据"})
        self.kernel.handle("session/prompt", {"session_id": s2, "text": "写周报"})
        self.assertIn(
            "【圆桌小组·共享上下文】", provider.seen[1][0].content
        )  # on by default

        # switch it off via config/set
        self.kernel.handle("config/set", {"patch": {"agents": {"share_memory": False}}})
        provider2 = self.set_provider(
            [
                AssistantTurn(content="甲再补充。"),
                AssistantTurn(content="乙再收到。"),
            ]
        )
        self.kernel.handle("session/prompt", {"session_id": s1, "text": "再分析"})
        self.kernel.handle("session/prompt", {"session_id": s2, "text": "再写"})
        self.assertNotIn(
            "【圆桌小组·共享上下文】", provider2.seen[1][0].content
        )
        self.assertNotIn("甲的观点", provider2.seen[1][0].content)

    def test_roundtable_discussion_unaffected_by_share_memory(self):
        s1, s2 = self.new_session("甲"), self.new_session("乙")
        group = self.kernel.handle(
            "groups/create", {"name": "组", "session_ids": [s1, s2]}
        )["group"]
        self.kernel.handle("config/set", {"patch": {"agents": {"share_memory": False}}})
        provider = self.set_provider(
            [AssistantTurn(content="甲发言。"), AssistantTurn(content="乙发言。")]
        )
        self.kernel.run_roundtable(group["id"], "讨论：方向")
        second = "\n".join(m.content for m in provider.seen[1])
        self.assertIn("【圆桌讨论记录】", second)  # 圆桌互通照旧
        self.assertIn("甲发言。", second)


if __name__ == "__main__":
    unittest.main()
