# Moonstride 架构设计 v0.1

> 自记忆、自进化 AI Harness —— 月牙桥边
> 契约先行：内核与 UI 唯一接口见 `rpc-protocol.md`。

## 技术决策

| 决策 | 结论 | 理由 |
|---|---|---|
| 内核语言 | Python（stdlib-only，零第三方依赖） | AI/数据生态、迭代速度；零依赖避免供应链与安装问题 |
| UI 语言 | TypeScript + Ink（React 式终端渲染） | 流畅美观、组件化动画、对标 Claude Code/MiniMax Code 体验 |
| 进程模型 | 双进程：UI spawn 内核，NDJSON/JSON-RPC over stdio | 解耦——未来桌面端/IDE 插件复用内核 |
| 存储 | SQLite（含 FTS5）+ JSONL（trace/audit） | 单文件、免部署、可审计 |
| 模型接入 | 插件式 Provider 抽象，BYOK | 国内外全厂商，OpenAI 兼容协议打底 |

## 分层映射（对齐《Moonstride技术全面分析》第 5 节）

| 文档层 | 本仓库实现 | v0.1 状态 |
|---|---|---|
| 接入层 | `ui/`（终端；桌面端/IDE 后续复用 RPC） | ✅ Ink TUI |
| 编排层 | `kernel/moonstride/loop.py`（Agent Loop、计划、熔断） | ✅ |
| 能力层 | `kernel/moonstride/tools/`、`llm/registry.py`、`skills/` | ✅ 工具+模型；技能库可用 |
| 记忆层 | `kernel/moonstride/memory/`（四类记忆、检索、过滤、整理） | ✅ 关键词混合检索（向量检索留接口） |
| 进化层 | `kernel/moonstride/evolution/`（评估/反思/改写/门禁接口） | 🔶 M3 接口 + 评测用例运行器 |
| 安全层 | `kernel/moonstride/security/`（权限、审批、审计） | ✅ 框架内生 |
| 存储层 | `~/.moonstride/`（memory.db、traces/、audit/、skills/） | ✅ |

## 仓库布局

```
Moonstride/
├── docs/            架构与协议（rpc-protocol.md 是唯一接口契约）
├── kernel/          Python 内核（moonstride 包 + tests/）
├── ui/              TypeScript Ink 终端 UI
└── evals/           评测用例（评估基建先于自进化——顺序铁律）
```

## 顺序铁律（开发路线）

内核 → 记忆 → 评估 → 技能 → 自进化。v0.1 覆盖「内核 + 记忆 + 评估骨架」，
自进化引擎（M3）只放接口，绝不跳步上自动改写。

## 安全原则（不可妥协）

1. 所有对外动作（文件/网络/命令）必经 `security/permissions.py` 分类：allow / prompt / deny。
2. prompt 级动作走 `approval_request` 事件，人工批准前不执行；超时 300s 视为拒绝。
3. 全量审计：每次工具调用、审批决定、记忆写入均落 JSONL 审计日志。
4. 进化只允许改技能与提示词层（M3 落地时强制执行，内核代码变更走人类研发流程）。
