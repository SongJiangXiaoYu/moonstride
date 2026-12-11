"""skills/install_from_git、skills/save、skills/delete、mcp/test 的真实实现验证。"""

import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from moonstride.config import Config
from moonstride.rpc import Kernel, RpcError

FAKE_MCP_SERVER = r'''
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        msg = json.loads(line)
    except ValueError:
        continue
    rid = msg.get("id")
    if rid is None:
        continue
    method = msg.get("method")
    if method == "initialize":
        result = {"protocolVersion": "2024-11-05", "capabilities": {},
                  "serverInfo": {"name": "fake", "version": "0"}}
    elif method == "tools/list":
        result = {"tools": [{"name": "echo", "description": "echo tool",
                             "inputSchema": {"type": "object", "properties": {}}}]}
    else:
        result = {}
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": rid, "result": result}) + "\n")
    sys.stdout.flush()
'''

SKILL_MD = """---
name: 部署检查清单
description: 部署前逐项检查服务健康与配置
triggers: 部署, 上线, 发布检查
---

# 部署检查清单

## 步骤
1. 检查服务健康
2. 核对配置
"""


def git(args, cwd):
    proc = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60
    )
    assert proc.returncode == 0, proc.stderr
    return proc.stdout


class SkillsRpcBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = Config(base_dir=self.tmp.name)
        self.kernel = Kernel(self.config, stdout=io.StringIO())
        self.addCleanup(self.kernel.memory.close)

    def make_source_repo(self, with_skill_md: bool = True) -> str:
        repo = Path(self.tmp.name) / "skill-source"
        repo.mkdir()
        git(["init"], str(repo))
        git(["config", "user.email", "t@example.com"], str(repo))
        git(["config", "user.name", "tester"], str(repo))
        if with_skill_md:
            (repo / "SKILL.md").write_text(SKILL_MD, encoding="utf-8")
        (repo / "README.md").write_text("src\n", encoding="utf-8")
        git(["add", "."], str(repo))
        git(["commit", "-m", "init"], str(repo))
        return str(repo)


class TestSkillsInstallFromGit(SkillsRpcBase):
    def test_install_from_local_git_repo(self):
        repo = self.make_source_repo()
        result = self.kernel.handle("skills/install_from_git", {"url": repo})
        self.assertEqual(set(result.keys()), {"skill"})
        item = result["skill"]
        self.assertEqual(item["name"], "部署检查清单")
        self.assertEqual(item["source"], "user")
        self.assertTrue(item["enabled"])

        got = self.kernel.handle("skills/get", {"id": item["id"]})
        self.assertIn("部署前逐项检查", got["body"])  # SKILL.md 内容即 body
        self.assertIn("部署", got["keywords"])
        entry = self.config.skills_dir / item["id"]
        self.assertTrue((entry / "SKILL.md").exists())
        self.assertTrue((entry / "skill.json").exists())

        listing = self.kernel.handle("skills/list", {})
        self.assertEqual([s["id"] for s in listing["skills"]], [item["id"]])

    def test_install_errors(self):
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/install_from_git", {"url": ""})
        self.assertEqual(cm.exception.code, -32602)

        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "skills/install_from_git",
                {"url": str(Path(self.tmp.name) / "does-not-exist")},
            )
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("clone failed", cm.exception.message)

        repo = self.make_source_repo()
        self.kernel.handle("skills/install_from_git", {"url": repo})
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/install_from_git", {"url": repo})
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("already installed", cm.exception.message)

    def test_install_requires_skill_md(self):
        repo = self.make_source_repo(with_skill_md=False)
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/install_from_git", {"url": repo})
        self.assertEqual(cm.exception.code, -32602)
        self.assertIn("SKILL.md", cm.exception.message)
        self.assertEqual(self.kernel.handle("skills/list", {}), {"skills": []})


class TestSkillsSaveDelete(SkillsRpcBase):
    def test_save_creates_and_updates(self):
        created = self.kernel.handle(
            "skills/save",
            {
                "name": "周报模板",
                "description": "生成周报",
                "keywords": ["周报", "汇报"],
                "body": "# 周报模板\n\n## 步骤\n1. 汇总进展",
            },
        )
        self.assertEqual(set(created.keys()), {"skill"})
        item = created["skill"]
        self.assertEqual(item["source"], "user")
        self.assertTrue(item["enabled"])

        got = self.kernel.handle("skills/get", {"id": item["id"]})
        self.assertEqual(got["body"], "# 周报模板\n\n## 步骤\n1. 汇总进展")
        self.assertEqual(got["keywords"], ["周报", "汇报"])

        updated = self.kernel.handle(
            "skills/save",
            {
                "id": item["id"],
                "name": "周报模板 v2",
                "description": "生成周报（更新）",
                "keywords": ["周报"],
                "body": "# 周报模板 v2",
            },
        )
        self.assertEqual(updated["skill"]["name"], "周报模板 v2")
        got = self.kernel.handle("skills/get", {"id": item["id"]})
        self.assertEqual(got["body"], "# 周报模板 v2")
        self.assertTrue(
            any("saved by user" in h["event"] for h in got["history"])
        )
        # 文件真实落盘
        entry = self.config.skills_dir / item["id"]
        self.assertEqual(
            (entry / "SKILL.md").read_text(encoding="utf-8"), "# 周报模板 v2"
        )

    def test_save_validation_and_not_found(self):
        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/save", {"name": "", "body": "x"})
        self.assertEqual(cm.exception.code, -32602)

        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/save", {"name": "x", "body": "x", "keywords": "bad"})
        self.assertEqual(cm.exception.code, -32602)

        with self.assertRaises(RpcError) as cm:
            self.kernel.handle(
                "skills/save", {"id": "sk-none", "name": "x", "body": "y"}
            )
        self.assertEqual(cm.exception.code, -32020)
        self.assertEqual(cm.exception.message, "skill not found")

    def test_delete_removes_files_and_reports_not_found(self):
        created = self.kernel.handle(
            "skills/save", {"name": "临时技能", "body": "# 临时"}
        )
        sid = created["skill"]["id"]
        self.assertTrue((self.config.skills_dir / sid).exists())
        result = self.kernel.handle("skills/delete", {"id": sid})
        self.assertEqual(result, {"ok": True})
        self.assertFalse((self.config.skills_dir / sid).exists())

        with self.assertRaises(RpcError) as cm:
            self.kernel.handle("skills/delete", {"id": sid})
        self.assertEqual(cm.exception.code, -32020)


class TestMcpTestRpc(SkillsRpcBase):
    def setUp(self):
        super().setUp()
        self.server_script = Path(self.tmp.name) / "fake_mcp_server.py"
        self.server_script.write_text(FAKE_MCP_SERVER, encoding="utf-8")

    def test_mcp_test_connects_and_lists_tools(self):
        self.kernel.handle(
            "config/set",
            {
                "patch": {
                    "mcp": {
                        "servers": [
                            {
                                "id": "echo",
                                "command": sys.executable,
                                "args": [str(self.server_script)],
                                "enabled": True,
                            }
                        ]
                    }
                }
            },
        )
        result = self.kernel.handle("mcp/test", {"id": "echo"})
        self.assertIs(result["ok"], True)
        self.assertEqual(result["tools"][0]["name"], "echo")
        self.assertEqual(
            set(result.keys()), {"ok", "tools"}
        )

    def test_mcp_test_reports_unknown_and_broken_servers(self):
        result = self.kernel.handle("mcp/test", {"id": "nope"})
        self.assertIs(result["ok"], False)
        self.assertEqual(result["tools"], [])
        self.assertIn("not found", result["error"])
        self.assertEqual(set(result.keys()), {"ok", "tools", "error"})

        self.kernel.handle(
            "config/set",
            {
                "patch": {
                    "mcp": {
                        "servers": [
                            {
                                "id": "broken",
                                "command": "definitely-not-a-command-xyz",
                                "args": [],
                                "enabled": True,
                            }
                        ]
                    }
                }
            },
        )
        result = self.kernel.handle("mcp/test", {"id": "broken"})
        self.assertIs(result["ok"], False)
        self.assertTrue(result["error"])  # 如实报错，不假装成功


if __name__ == "__main__":
    unittest.main()
