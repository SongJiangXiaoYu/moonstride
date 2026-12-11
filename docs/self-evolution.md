# Moonstride 自进化机制（self-evolution）

> 本文只写**已实现并验证过**的行为。改内核前先读这里，改完回来更新。
> 验证入口：`python scripts/demo-self-evolution.py`（12 项全 PASS 退出码 0），
> 以及 `kernel/tests/` 下的集成测试（见文末「验证方法」）。

内核的三大机制都是**真实影响每次对话**的持久机制，不是展示层装饰：

| 机制 | 影响点 | 持久化 |
|---|---|---|
| 真·自记忆 | 每次 `session/prompt` 的 system prompt 注入「相关记忆」块 | `memory.db`（sqlite） |
| 真·自进化 | 每次 `session/prompt` 注入命中的「可用技能」；技能自动提炼/晋升/退役 | `skills/<id>/`（json+md）、`evolution.jsonl` |
| 真·自处理 | 每轮 plan→execute→reflect；失败重试、换方法指令、避坑提示 | `traces/*.jsonl`、`stats.json`、`memory.db` |

配置目录（默认 `~/.moonstride`，`MOONSTRIDE_CONFIG_DIR` 可覆盖）：

```
memory.db        四层记忆（sqlite + FTS5）
skills/<id>/     skill.json（元数据）+ SKILL.md（步骤正文）
groups.json      圆桌小组（有序成员列表 = 发言顺序）
evolution.jsonl  进化事件流（append-only）
stats.json       turn 统计（成功率/重试/成本 + 最近 100 轮）
traces/          每会话执行轨迹
```

---

## 1. 真·自记忆

### 四层结构（`moonstride/memory/store.py`）

| 层 | 写入时机 | 来源 |
|---|---|---|
| working | 会话即时上下文（session 消息） | 对话 |
| episodic | 每轮结束写入「用户/助手」对话摘要 | `loop._reflect` |
| semantic | 事实性结论（"X 是 Y"、日期、偏好、规则等句式） | `loop._reflect` 自动抽取 + `memory/put` 手写 |
| procedural | 成功步骤序列（`read_file -> write_file` 模式） | `loop._reflect` 对成功任务段提炼 |

每条记忆带 `confidence`、`importance`（0~1）与 `source`。importance 启发式
（`moonstride/memory/extract.py: score_importance`）：

- 基线 0.5；用户强调（"记住/重点/必须/always…"）+0.2；句内强调 +0.1；
- 被复用（同一事实在会话中重现）+0.2；含数字/日期 +0.1；
- **`memory/put` 手写记忆固定 importance=1.0（最高权重）**。

### 召回注入（每次 prompt 前，真实改变模型输入）

`moonstride/memory/retrieval.py: recall()`：

1. 候选 = 关键词检索（FTS5 trigram / LIKE 兜底）∪ 全表扫描；
2. 打分 = `0.6·关键词覆盖率 + 0.4·n-gram 集合重叠`（字符 bigram + 单字 +
   ASCII 词，纯 stdlib，中文友好，如"官网"能配到"官方网站"），
   再乘 confidence、importance、时间衰减（exp(-age/30)）、访问加成、层权重；
3. 截断：**top-k ≤ 8 条**，单条 ≤ 300 字，合计 ≤ 2000 字（token 预算）；
4. 以「`【相关记忆】`」块拼进 system prompt 首部（`loop._build_prompt`）。

### 巩固（episodic 超阈值 -> semantic 摘要）

`moonstride/memory/consolidate.py`：episodic 条目超过 **50** 条时，按 n-gram
相似度聚类（≥0.18 同主题），每组合并出一条 semantic「主题摘要」——
importance 提升（组内最高 +0.2）、`metadata.source_ids` 标注来源、原条目标记
`merged`；同时向进化日志记一条 `memory_consolidated` 事件。每次 reflect 自动触发。

### 敏感信息不入库

`moonstride/memory/filter.py: is_sensitive()` 用正则识别 token/key/密码赋值、
`sk-…`/`ghp_…`/`AKIA…`/PEM 私钥等形态；`MemoryStore.put` 直接拒绝
（`ValueError: sensitive content rejected`），loop 侧跳过并写 trace。

## 2. 真·自进化

### 技能模型（`moonstride/skills/store.py`）

```
{id, name, description, keywords, body(SKILL.md), enabled, uses,
 success_count, source: 'user'|'extracted', created_at, history:[{at,event}]}
```

### 提案 → 评估 → 晋升（门禁）

1. **自动提炼**：一个任务段（子任务，或单任务的整轮）成功完成且
   **≥2 次工具调用、0 失败** → 启发式提取步骤模式（`skills/extractor.py`）→
   生成技能提案：`source=extracted`、`enabled=false`（观察区），`uses=1`；
2. **合并强化**：相似任务（关键词/n-gram 重叠分 ≥0.2）再次成功完成 →
   合并进已有技能，`uses += 1`（不重复建技能）；
3. **晋升门禁**：`uses ≥ 3 且 success_rate ≥ 0.8` → `enabled=true`，
   记 `skill_promoted` 事件；不满足则留在观察区继续计数。
4. **退役**：技能被实际用于**连续 3 次失败 turn** → 自动 `enabled=false`，
   记 `skill_retired` 事件。`skills/set_enabled` 可手动覆盖（用户决定优先）。

### 自动选用（真实注入 prompt）

每轮开始（`loop._build_prompt`）对**已启用**技能按关键词/n-gram 打分匹配当前
输入，命中则把「`【可用技能】`：名称（命中：词）+ 步骤」拼进 system prompt，
并发出 `skill_applied {skill_id, skill_name, turn_id}`（`turn_start` 之后）；
turn 成功则 `success_count += 1`。**非命中任务不会注入**（有测试断言）。

### 行为自调 + turn 统计

- 每轮写入 `stats.json`：状态、是否达成、token、成本、工具重试数、工具错误签名
  （聚合出 turn 成功率 / 平均重试 / 累计成本）。
- **连续 2 个未达成的 turn 因同类工具错误（同 tool + 同 kind）失败** →
  自动写入 semantic「避坑提示」（importance 0.9，去重不刷屏），
  并记 `behavior_tuned` 事件——下一轮召回注入会让模型看到这条教训。

### 进化事件流（`evolution/list`）

`evolution.jsonl`（append-only）记录五类事件：
`skill_promoted | skill_retired | skill_applied | memory_consolidated | behavior_tuned`，
每条含 `{id, kind, summary, evidence, created_at}`，UI 直接展示。

## 3. 真·自处理

`moonstride/loop.py` 三段式（每轮）：

1. **plan**：输入含多件事（顿号/分号/多行列举）→ 拆成子任务；
   发 `plan_update {turn_id, steps}`；单任务给「理解/执行/总结」三步清单；
2. **execute**：逐个子任务执行各自的工具循环——**全部勾销才 turn_end**
   （每个子任务都会执行，失败的步骤在最终 plan_update 里标 ✗）；
   - `ToolError.kind == "retryable"` → 自动重试一次；
   - **同一工具连续 2 次失败** → prompt 注入「【内核提示】…换一种方法…」指令
     （模型下一次思考即可见，有测试断言 provider 入参）；
3. **reflect**：是否达成 → 经验入库（episodic/semantic/procedural）、
   技能提炼与晋升/退役、巩固检查、stats、行为自调；最后发
   带 ✓/✗ 标记的 `plan_update`，然后才 `turn_end`。

---

## 4. 圆桌互通（groups / roundtable）

> RPC 签名见 `docs/rpc-protocol.md`（groups/*）。
> 验证脚本：`python scripts/demo-roundtable.py`（7 项检查，全 PASS 退出码 0）。

小组 = **2-6 个会话**的有序列表（`session_ids` 顺序即发言顺序），持久化在
`<config>/groups.json`，创建/更新时校验每个 session_id 真实存在。两种互通：

1. **圆桌（groups/roundtable）**：一条任务下发，按成员顺序**串行**执行 turn
   （后台线程，响应即回 `{accepted: true, turn_ids}`，事件照常流式）。每个成员的
   prompt = 任务 + `【圆桌讨论记录】`（此前成员本轮最新发言**全文级注入**，
   预算 2000 字符截断）+ 成员自身记忆召回照旧——后发言者真实看到前面的人说了
   什么，这是对话间数据互通的核心证据（有测试断言第 2 成员的 provider 入参）。
   `turn_start`/`turn_end` 事件带 `group_id`（additive），UI 可渲染共享讨论记录。
2. **常规互通**：组员的普通 `session/prompt` 注入 `【圆桌小组·共享上下文】` 块
   （组内其他会话最近一次助手输出，≤2 条、预算 1200 字符截断）——不跑圆桌也互相有感知。

两种注入都逐行过 `memory/filter` 敏感正则（`strip_sensitive`），敏感行替换为
`[已过滤敏感内容]`，与记忆入库同一套过滤。

---

## 验证方法（机器可查）

### 一键演示

```
cd <repo>
python scripts/demo-self-evolution.py   # 自进化三大机制，12 项
python scripts/demo-roundtable.py       # 圆桌小组互通，7 项
```

两个脚本逐条打印 PASS/FAIL 与证据（记忆召回片段、技能 uses/success_rate、
讨论记录互通片段、共享上下文块、边界错误码等），全过退出码 0。

### 单元 + 集成测试

```
cd kernel
python -m unittest discover -s tests
```

关键集成测试（`kernel/tests/`）：

| 需求 | 测试 |
|---|---|
| a) 第 1 轮事实进入第 2 轮 provider prompt（断言 provider 入参） | `test_self_memory.TestRecallInjection.test_turn1_fact_appears_in_turn2_provider_prompt`（跨会话，只有召回能携带） |
| b) 两轮相似多步任务生成技能文件 + 第 3 轮 prompt 注入技能 | `test_skills_evolution.TestAutoSelectionIntegration.test_two_rounds_learn_skill_and_third_round_uses_it` |
| c) evolution/list 有真实事件 | `test_skills_evolution.TestRpcContract.test_evolution_has_real_events_after_turns` |
| 圆桌 2 成员串行：第 2 成员 provider 入参含第 1 成员输出 | `test_groups_roundtable.TestRoundtableInterop.test_two_member_roundtable_shares_discussion_serially` |
| 常规会话组内共享上下文注入 | `test_groups_roundtable.TestSharedContext.test_regular_prompt_injects_group_shared_context` |
| groups CRUD + 契约逐字段 / 边界（空组、单人、超 6、-32021、未知会话） | `test_groups_roundtable.TestGroupsCrudContract` / `TestRoundtableBoundaries` |

其余：n-gram 中文模糊匹配、敏感信息拦截、巩固聚合（source_ids/importance）、
晋升门禁（uses≥3 且成功率≥80%）、连续 3 次失败退役、plan_update 勾销、
retryable 重试、换方法指令、行为自调去重、stats 聚合、RPC 契约字段逐字核验。

### RPC 契约

见 `docs/rpc-protocol.md`（`skills/list`、`skills/get`、`skills/set_enabled`、
`evolution/list`、`skill_applied`、`plan_update` 均以此为准）。
