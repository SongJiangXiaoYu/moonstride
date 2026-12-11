# Moonstride RPC Protocol v0.1

唯一接口契约：内核（Python）与 UI（TypeScript/Ink）之间只通过本协议通信。
任何一侧可以整体重写，只要遵守本协议。

## 传输层

- UI 启动内核进程：`python -m moonstride`（工作目录 `kernel/`，或已安装 `moonstride` 包）
- **stdin / stdout：NDJSON（每行一个 JSON 对象），JSON-RPC 2.0**
- **stderr：仅日志**，UI 可显示为调试信息，不参与协议
- 请求：`{"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{...}}`
- 响应：`{"jsonrpc":"2.0","id":1,"result":{...}}` 或 `{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"..."}}`
- 事件（内核→UI 通知，无 id）：`{"jsonrpc":"2.0","method":"event","params":{...}}`

## 并发与顺序保证

- 内核必须能并发处理请求（`session/prompt` 长时间阻塞期间，`session/interrupt`、`approval/respond` 必须能被处理）：实现上用请求处理线程 + 全局写锁保证 stdout 每行原子。
- 同一 session 的事件严格按发生顺序推送。
- `session/prompt` 的响应在该轮全部事件之后才发出。
- 所有字符串字段如超长，内核截断到 **2000 字符**（字段名加 `_preview` 后缀的按 300 字符）。

## 方法（UI → 内核）

### app/health
参数：`{}`
返回：`{ok: bool, kernel_version: str, providers: [{id, label, configured: bool}], tools: [{name, description, requires_approval: bool}], memory: {count: int}, models: [{provider, id, label}]}`

### config/get
返回：`{config: {...}}`（含 model:{provider,id}, permissions:{...}, budget:{max_turns,max_cost_usd}）

### config/set
参数：`{patch: {...}}`（浅合并）返回：`{config: {...}}`

#### 设置字段（与 MiniMax Code 设置页 1:1，字段名固定）

| 字段 | 形状 | 真实行为 |
|---|---|---|
| `tools` | `{<tool_name>: bool}` | 工具总开关：关闭的工具不进 LLM 工具清单（app/health 仍列出），调用被拒 `-32010 tool disabled`。`run_command` 是 `run_shell` 的别名写法，`edit_file` 是 `patch` 的别名 |
| `voice` | `{input_enabled: bool, tts_enabled: bool, rate: number}` | 仅 UI 层生效（浏览器语音识别/朗读），内核原样存取 |
| `browser` | `{tool_enabled: bool, timeout_s: number, user_agent: str}` | 控制 `web_fetch`：总开关、urllib 超时、User-Agent |
| `mcp` | `{servers: [{id, name, command, args: [string], enabled: bool}]}` | MCP stdio 客户端：每个 enabled server 的工具桥接为 `mcp__<id>__<name>` 注入工具清单 |
| `hooks` | `{on_turn_start: [string], on_turn_end: [string], on_tool_call: [string]}` | 生命周期钩子（shell 命令，10s 超时）；`on_tool_call` 的 stdout 作为 `【钩子附注】` 注入工具结果 |
| `code_review` | `{enabled: bool, checklist: str}` | `code_review` 工具开关与审查清单 |
| `worktree` | `{base_dir: str}` | git 工作树工具基准目录（git 仓库根，空 = workspace） |
| `agents` | `{roundtable_max: number(2-6), share_memory: bool, coordinator: bool}` | 圆桌小组人数上限（替换固定 2-6 上限）；`share_memory=false` 关闭组内共享上下文注入；`coordinator=true` 圆桌执行前先跑协调 turn，成员 prompt 带「你的分工：…」 |

#### 设置字段（第二批，字段名固定）

| 字段 | 形状 | 真实行为 |
|---|---|---|
| `general` | `{tray, autostart, keep_awake, early_access: bool, ptc: bool, indexing: bool}` | tray/autostart/keep_awake/early_access 仅 UI/Rust 层，内核原样存取；`ptc`=程序化工具调用（一次响应多个 tool_calls 线程池并发、结果按 call 顺序归并；关=串行）；`indexing`=workspace 倒排索引缓存（`cache/index.json`，按文件 mtime 失效，`search` 工具优先走索引；关=实时扫描） |
| `notifications` | `{desktop, subtask_progress: bool, webhook_url: str}` | desktop/subtask_progress 仅 UI 层；`webhook_url` 在 turn_end/error/approval_request 时 POST JSON `{kind, session_id, text}`（urllib，5s 超时，后台线程不阻塞，失败发 status 事件） |
| `advisor` | `{enabled: bool, model: str, interval_steps: int}` | 每 interval_steps 个工具步骤后把最近产出交 `advisor.model` 审阅，建议以「顾问建议：…」注入上下文；模型未配置时跳过并发 status 说明 |
| `failover` | `{enabled: bool, backup_provider: str, backup_model: str}` | 主模型**连续失败 2 次**自动切换备用账号续跑（status 事件记录），备用也全失败才报错 |
| `ask_user_policy` | `{mode: 'block'\|'skip'\|'auto'}` | block=审批阻塞等待；skip=不阻塞，写入/执行类自动拒绝并在结果注明「已跳过审批，未执行」（只读类放行）；auto=只读放行、写入阻塞审批 |
| `followup_mode` | `'queue'\|'steer'` | 任务运行中的追问：queue=排队等本 turn 结束后另起 turn；steer=注入当前任务上下文（「用户中途补充：…」）并返回当前 turn 结果 |
| `memory_model` | `string` | 记忆抽取所用模型 id（空 = 主模型；mock 主模型下走纯启发式抽取） |
| `shell` | `'cmd'\|'powershell'\|'git-bash'` | run_command/run_shell 的执行 shell（`cmd /c` / `powershell -NoProfile -Command` / `bash -lc`） |
| `auto_cleanup` | `{backups_days, cache_days, screenshots_max_mb}` | 启动时+每日 turn_end 后清理：episodic 记忆/trace/审计按 `backups_days` 天清理，cache/临时文件按 `cache_days` 天清理，cache/截图目录按 `screenshots_max_mb` 上限删最旧 |
| `shortcuts` / `ssh_hosts` | 任意 | 仅存取不报错（UI 层） |

### 工具（app/health 的 tools 清单，含新增真实工具）

| 工具 | 参数 | 行为 |
|---|---|---|
| `web_fetch` | `{url}` | urllib 拉取 http/https（HTTPS 证书校验默认开启）→ 去 HTML 标签取正文 → 敏感行过滤 → 截断 4000 字符；受 `browser.timeout_s` / `browser.user_agent` 控制 |
| `worktree_list` | `{}` | `git worktree list --porcelain` → 结构化 `{repo, count, worktrees:[{path, head, branch}]}` |
| `worktree_create` | `{name}` | `git worktree add <base_dir>/<name> -b <name>`（分支已存在则直接挂出），输出 `{ok, path, branch}` |
| `worktree_remove` | `{name}` | `git worktree remove <base_dir>/<name>` |
| `code_review` | `{path?}` | 取 git diff（未暂存+已暂存，HEAD 为基）+ `code_review.checklist` 交当前模型出审查报告；未配模型时降级为 diff 统计 |
| `patch` | `{path, old_string, new_string, replace_all?}` | 工作区内精确串替换（非唯一匹配需 replace_all） |

工具调用被拒时的错误：`code=-32010, message='tool disabled'`（工具结果字符串为
`[tool_error:tool_disabled] tool disabled (code -32010)`）。

### session/new
参数：`{title?: str}` 返回：`{session_id: str}`

### session/list
返回：`{sessions: [{session_id, title, created_at, message_count}]}`

### session/prompt
参数：`{session_id: str, text: str}`
返回（执行完毕后）：`{status: "done"|"interrupted"|"error", turn_id: str, usage: {input_tokens, output_tokens}, cost_usd: float}`
执行期间持续推送事件（见下）。
会话属于某「圆桌小组」时，system prompt 会注入 `【圆桌小组·共享上下文】` 块（组内其他会话最近一次助手输出，≤2 条，token 预算截断、敏感信息过滤）。

### session/interrupt
参数：`{session_id: str}` 返回：`{ok: bool}`

### session/history
参数：`{session_id: str, limit?: int}` 返回：`{messages: [{role: "user"|"assistant"|"tool", content: str, ts: str}]}`

### memory/put
参数：`{type: "working"|"episodic"|"semantic"|"procedural", content: str, summary?: str, source?: str, confidence?: float}`
返回：`{id: int}`

### memory/search
参数：`{query: str, type?: str, limit?: int}` 返回：`{items: [{id, type, content, summary, source, confidence, created_at, score}]}`

### memory/list
参数：`{type?: str, limit?: int, offset?: int}` 返回：`{items: [...同上], total: int}`

### memory/forget
参数：`{id: int}` 返回：`{ok: bool}`

### skills/list
返回：`{skills: [{id, name, description, enabled: bool, source: "user"|"extracted", uses: int, success_rate: float, created_at: str}]}`

### skills/get
参数：`{id: str}`
返回：`{id, name, description, body, keywords: [str], enabled: bool, uses: int, success_rate: float, source, history: [{at, event}]}`
错误：`-32020 skill not found`（id 不存在）

### skills/set_enabled
参数：`{id: str, enabled: bool}` 返回：`{ok: true, skill: <同 skills/list 项>}`
错误：`-32020 skill not found`（id 不存在）

### skills/install_from_git
参数：`{url: str}` 返回：`{skill: <同 skills/list 项>}`
真实 `git clone --depth 1 <url> skills/<id>/`（id 源自仓库名，`sk-<slug>`），读取仓内
`SKILL.md`（YAML 头或首标题/首段）注册为 user 技能并启用；`SKILL.md` 正文即 body。
错误：`-32602`（url 缺失/非法、clone 失败、仓库无 SKILL.md、重复安装）

### skills/save
参数：`{id?: str, name: str, description?: string, keywords?: string[], body: string}` 返回：`{skill}`
无 `id` 新建（source=user，enabled=true）；有 `id` 更新 SKILL.md + skill.json（body 直写）。
错误：`-32020 skill not found`（id 不存在）；`-32602`（name/body/keywords 校验失败）

### skills/delete
参数：`{id: str}` 返回：`{ok: true}`（删除 skills/<id>/ 整个目录）
错误：`-32020 skill not found`（id 不存在）

### mcp/test
参数：`{id: str}` 返回：`{ok: bool, tools: [{name, description}], error?: string}`
真实启动该 MCP server 连一次并 `tools/list`（用完即关）；未知/起不来的 server
返回 `ok: false` + `error` 如实报错，不假装成功。

### evolution/list
参数：`{limit?: int}`（默认 50） 返回：`{events: [{id, kind, summary, evidence, created_at}]}`（新→旧）
`kind` 取值：`skill_promoted` | `skill_retired` | `skill_applied` | `memory_consolidated` | `behavior_tuned`

### groups/list
返回：`{groups: [{id, name, session_ids: [string], created_at}]}`（`session_ids` 顺序即圆桌发言顺序）

### groups/create
参数：`{name: string, session_ids?: string[]}` 返回：`{group: <同 groups/list 单项>}`
错误：`name` 必填；`session_ids` 必须是 **2-6 个已存在**的会话（空组/单人组/超 6 人/未知会话均 `-32602`）

### groups/update
参数：`{id: string, name?: string, session_ids?: string[]}` 返回：`{group}`
错误：`-32021 group not found`（id 不存在）；成员校验同 create

### groups/delete
参数：`{id: string}` 返回：`{ok: true}`
错误：`-32021 group not found`（id 不存在）

### groups/roundtable
参数：`{group_id: string, task: string}` 返回：`{accepted: true, turn_ids: [string]}`（**异步**）
按 `session_ids` 顺序逐成员**串行**执行 turn（后台线程）；每个成员的 prompt = 任务 +
`【圆桌讨论记录】`（此前成员本轮最新发言全文级注入，token 预算截断、敏感信息过滤），
成员自身的会话记忆召回照旧。turn 事件照常流式推送；`turn_start`/`turn_end` 额外带 `group_id`。
`turn_ids` 在响应里预先给出，与事件中的 `turn_id` 一一对应。
错误：`-32021 group not found`（id 不存在）；成员数不在 2-6 或 task 为空 `-32602`。

### trace/list
参数：`{session_id: str, limit?: int}` 返回：`{events: [{ts, kind, data}]}`

### approval/respond
参数：`{call_id: str, approved: bool, note?: str}` 返回：`{ok: bool}`

### 圆桌小组（groups/*，契约 v0.3，签名定死；内核并行开发中）

- `groups/list` → `{groups: [{id, name, session_ids: [str], created_at}]}`
- `groups/create` 参数 `{name: str, session_ids?: [str]}` → `{group: {...同上}}`
- `groups/update` 参数 `{id: str, name?: str, session_ids?: [str]}` → `{group: {...}}`
- `groups/delete` 参数 `{id: str}` → `{ok: true}`
- `groups/roundtable` 参数 `{group_id: str, task: str}` → `{accepted: true, turn_ids: [str]}`
  （异步执行、按成员顺序跑；过程经事件流推送，`turn_start` / `turn_end` 事件新增 `group_id` 字段）
- 旧内核不实现这些方法时返回 `-32601`，UI 必须优雅降级为空态。

## 事件（内核 → UI，method 恒为 "event"）

params 中 `kind` 区分，均含 `session_id`（status/error 除外）：

| kind | 字段 | 含义 |
|---|---|---|
| `status` | `text` | 阶段提示（"思考中…"/"检索记忆…"/"整理记忆…"） |
| `turn_start` | `turn_id, group_id?` | 一轮开始（圆桌执行时带 `group_id`） |
| `assistant_delta` | `text` | 流式文本增量（UI 逐块渲染） |
| `assistant_message` | `text` | 本轮最终完整文本 |
| `tool_call_start` | `call_id, tool, args_preview` | 工具调用开始（args_preview ≤300 字符） |
| `tool_call_end` | `call_id, ok, result_preview, duration_ms` | 工具调用结束 |
| `approval_request` | `call_id, tool, args_preview, reason` | 需人工审批（内核阻塞等待 approval/respond，超时 300s 视为拒绝） |
| `memory_written` | `id, type, summary` | 记忆落库（UI 可做徽标动画） |
| `skill_applied` | `skill_id, skill_name, turn_id` | 命中的技能已注入本轮提示（`turn_start` 后发出） |
| `plan_update` | `turn_id, steps: [string]` | 计划步骤清单；turn 结束前会再发一次，steps 带 `✓ `/`✗ ` 勾销标记 |
| `turn_end` | `turn_id, usage:{input_tokens,output_tokens}, cost_usd, duration_ms, group_id?` | 一轮结束（圆桌执行时带 `group_id`） |
| `error` | `message, code?` | 错误 |

## 网络传输映射（v0.2 扩展，供桌面/手机/Web 客户端）

同一 JSON-RPC 2.0 契约经 **HTTP + SSE** 承载（内核网关）；stdio 仍为 CLI 专用。方法与事件的结构与上文完全同构。

### 端点

- `POST /rpc` — body 为单个 JSON-RPC 请求对象，返回**标准 JSON-RPC 响应信封**（`{jsonrpc, id, result|error}`）。
  **例外**：`session/prompt` 的 HTTP 状态为 202，`result` 为 `{accepted: true, turn_id}`（202 语义），执行过程与结果全部经事件流推送，**`turn_end` 或 `error` 事件为该轮终态信号**（其 usage/cost_usd/status 即结果）。其余方法 HTTP 200。
- `GET /events` — SSE（`text/event-stream`）：每条消息 `event: rpc\ndata: <JSON-RPC 通知>\n\n`（即 stdio 侧 method:"event" 的整条通知）。每 15s 发注释行心跳。支持 `?session_id=` 过滤。
- `POST /pair` — body `{code: "<6位配对码>"}`，成功返回 `{token, port}`；配对码 10 分钟有效、一次性。

### 鉴权

- 除 `/pair` 外所有端点要求 `Authorization: Bearer <token>`，缺失/错误返回 401。
- token 由内核生成（32 字节 hex）并持久化在配置目录，重启保持；配对码仅用于换 token。
- 二维码内容：`moonstride://<host>:<port>?token=<token>`（桌面 UI 展示，手机扫码或手输）。

### 已知限制（v1）

- LAN 明文 HTTP + token（TLS 与远程访问后补）；CORS 仅允许配置的 localhost 开发源。

## 版本演进

- 破坏性变更必须递增本文件版本号并同步改内核 `kernel_version`。
- 新增方法/事件字段 = 非破坏性，UI 必须忽略未知字段与未知 `kind`。
