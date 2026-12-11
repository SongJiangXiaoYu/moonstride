"""Kernel configuration.

Config directory layout (default ``~/.moonstride``; override with the
``MOONSTRIDE_CONFIG_DIR`` environment variable, mainly for tests)::

    config.json    persisted configuration (model, permissions, budget)
    memory.db      sqlite memory store
    traces/        per-session JSONL traces
    audit/         audit-YYYYMMDD.jsonl security audit logs
    skills/        skill packs (skills/<id>/skill.json + SKILL.md)
    workspace/     sandbox root for file tools
    sessions/      session histories
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

DEFAULT_CONFIG = {
    "model": {"provider": "mock", "id": "mock-1"},
    "budget": {"max_turns": 25, "max_cost_usd": 1.0},
    "permissions": {},
    # 真实性开关与个性化（UI 设置页经 config/set 写入）：
    #   mode       'coding'（编程开发）| 'daily'（日常生活）→ 影响 system prompt 措辞
    #   user_name  用户称呼 → 注入 system prompt
    #   demo_mode  用户显式选择演示模式后为 true（否则 mock 模型被视为未配置）
    "mode": "coding",
    "user_name": "",
    "demo_mode": False,
    # BYOK：providers.<id> = {api_key, base_url?, model?}，llm/registry 读取路径
    "providers": {},
    # MiniMax Code 设置项 1:1（UI 设置页经 config/set 浅合并写入，字段名固定）：
    #   tools        {<tool_name>: bool} 工具总开关（关闭即不进 LLM 工具清单，
    #                调用被拒 -32010 tool disabled；run_command 为 run_shell 别名）
    #   voice        仅 UI 层生效（浏览器语音识别/朗读），内核原样存取
    #   browser      web_fetch 开关/超时/UA
    #   mcp          MCP stdio 服务器，工具桥接为 mcp__<id>__<name>
    #   hooks        生命周期钩子（shell 命令行）
    #   code_review  代码审查工具开关与审查清单
    #   worktree     git 工作树工具基准目录（git 仓库根）
    #   agents       圆桌上限（2-6）与组内共享上下文开关
    "tools": {
        "read_file": True,
        "write_file": True,
        "patch": True,
        "list_dir": True,
        "search_files": True,
        "run_shell": True,
        "memory_put": True,
        "memory_search": True,
        "screenshot": True,
        "type": True,
        "click": True,
        "web_fetch": True,
        "worktree_list": True,
        "worktree_create": True,
        "worktree_remove": True,
        "code_review": True,
    },
    "voice": {"input_enabled": True, "tts_enabled": False, "rate": 1.0},
    "browser": {
        "tool_enabled": True,
        "timeout_s": 30,
        "user_agent": "Moonstride/0.1 (kernel web_fetch)",
    },
    "mcp": {"servers": []},
    "hooks": {"on_turn_start": [], "on_turn_end": [], "on_tool_call": []},
    "code_review": {
        "enabled": True,
        "checklist": (
            "1. 正确性：逻辑错误、边界条件、错误处理是否完整\n"
            "2. 安全：注入、越权、敏感信息泄露风险\n"
            "3. 可维护性：命名、重复、过度复杂\n"
            "4. 测试：关键路径是否有测试覆盖"
        ),
    },
    "worktree": {"base_dir": ""},
    "agents": {"roundtable_max": 6, "share_memory": True, "coordinator": False},
    # —— 第二批设置（MiniMax Code 1:1）：
    #   general.tray/autostart/keep_awake/early_access 仅 UI/Rust 层生效，内核原样存取；
    #   general.ptc=程序化工具调用（一次响应多个 tool_calls 并发执行）；
    #   general.indexing=workspace 加速索引（search 工具优先走 index.json 缓存）
    "general": {
        "tray": True,
        "autostart": False,
        "keep_awake": False,
        "early_access": False,
        "ptc": False,
        "indexing": True,
    },
    #   notifications.desktop/subtask_progress 仅 UI 层；webhook_url 内核生效
    "notifications": {"desktop": True, "subtask_progress": True, "webhook_url": ""},
    #   advisor: 顾问模型每 interval_steps 个工具步骤审阅一次并注入建议
    "advisor": {"enabled": False, "model": "", "interval_steps": 5},
    #   failover: 主模型连续失败 2 次切换备用账号续跑
    "failover": {"enabled": False, "backup_provider": "", "backup_model": ""},
    #   ask_user_policy.mode: block（审批阻塞）| skip（跳过审批，只放行只读）| auto（按风险自动）
    "ask_user_policy": {"mode": "block"},
    #   followup_mode: queue（任务运行中排队）| steer（注入当前任务上下文）
    "followup_mode": "queue",
    #   memory_model: 记忆抽取所用模型 id（空 = 主模型）
    "memory_model": "",
    #   shell: run_command/run_shell 执行所用 shell
    "shell": "cmd",
    #   auto_cleanup: 留档/缓存/截图保留策略
    "auto_cleanup": {"backups_days": 30, "cache_days": 7, "screenshots_max_mb": 100},
    #   shortcuts/ssh_hosts 仅存取不报错（UI 层）
    "shortcuts": {},
    "ssh_hosts": [],
    "gateway": {
        "enabled": False,
        "port": 47820,
        "token": "",
        "cors_origins": [
            "http://localhost:5173",
            "http://localhost:3000",
            "http://localhost:4173",
            "http://127.0.0.1:5173",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:4173",
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
        ],
    },
}

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")


def safe_id(value: str) -> str:
    """Return *value* if it is a safe file-name identifier, else raise ValueError."""
    if not isinstance(value, str) or not _SAFE_ID_RE.match(value):
        raise ValueError(f"unsafe identifier: {value!r}")
    return value


class Config:
    def __init__(self, base_dir: str | os.PathLike | None = None):
        if base_dir is not None:
            base = Path(base_dir)
        else:
            env = os.environ.get("MOONSTRIDE_CONFIG_DIR")
            base = Path(env) if env else (Path.home() / ".moonstride")
        self.base_dir = base
        self.config_path = base / "config.json"
        self.memory_db_path = base / "memory.db"
        self.traces_dir = base / "traces"
        self.audit_dir = base / "audit"
        self.skills_dir = base / "skills"
        self.workspace_dir = base / "workspace"
        self.sessions_dir = base / "sessions"
        self.data: dict = json.loads(json.dumps(DEFAULT_CONFIG))
        self._ensure_dirs()
        self._load()

    # ------------------------------------------------------------------
    def _ensure_dirs(self) -> None:
        self.base_dir.mkdir(parents=True, exist_ok=True)
        for d in (
            self.traces_dir,
            self.audit_dir,
            self.skills_dir,
            self.workspace_dir,
            self.sessions_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)

    def _load(self) -> None:
        if self.config_path.exists():
            try:
                loaded = json.loads(self.config_path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                loaded = None
            if isinstance(loaded, dict):
                self._deep_merge(self.data, loaded)
        self.save()

    @staticmethod
    def _deep_merge(base: dict, patch: dict) -> None:
        for key, value in patch.items():
            if isinstance(value, dict) and isinstance(base.get(key), dict):
                Config._deep_merge(base[key], value)
            else:
                base[key] = value

    # ------------------------------------------------------------------
    def save(self) -> None:
        self.config_path.write_text(
            json.dumps(self.data, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def get(self, *keys: str, default=None):
        cur = self.data
        for key in keys:
            if not isinstance(cur, dict) or key not in cur:
                return default
            cur = cur[key]
        return cur

    def set_patch(self, patch: dict) -> dict:
        """Shallow-merge *patch* into the config (per RPC contract) and persist."""
        if not isinstance(patch, dict):
            raise ValueError("patch must be an object")
        # gateway.token 是内核重启间唯一的鉴权凭证：补丁里的 gateway 段必须
        # 合并而非整体替换，且任何补丁都不得抹掉已颁发的 token（实测踩坑：
        # token 被抹 → 内核再生成 → 界面手里旧 token 全线 401 → 配置读不到）。
        gw = patch.get("gateway")
        if isinstance(gw, dict):
            merged = dict(self.data.get("gateway") or {})
            merged.update(gw)
            if self.data.get("gateway", {}).get("token"):
                merged["token"] = self.data["gateway"]["token"]
            patch = {**patch, "gateway": merged}
        self.data.update(patch)
        self.save()
        return self.data
