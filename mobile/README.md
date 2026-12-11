# Moonstride 移动驾驶舱（mobile/）

Expo (SDK 58) + TypeScript + Reanimated 4 实现的 Moonstride 手机端：与桌面端同一 JSON-RPC 2.0 契约（`docs/rpc-protocol.md`「网络传输映射 v0.2」），手机与 PC 同一 WiFi 下通过 `POST /rpc` + `GET /events`（SSE）直连 PC 上的内核网关，Bearer token 鉴权（存 AsyncStorage）。

## 真机验收步骤（Android）

1. **PC 端准备**：在 PC 上启动 Moonstride 内核网关（`python -m moonstride`，网关需开放 `/pair`、`/rpc`、`/events`），确认 PC 防火墙放行该端口；PC 与手机连接**同一个 WiFi**。
2. **获取配对信息**：桌面端查看 6 位配对码，以及二维码 `moonstride://<host>:<port>?token=<token>`。
3. **手机装 Expo Go**：Google Play / 官网下载安装 Expo Go（Android）。
4. **启动手机端**：
   ```bash
   cd mobile
   npm start        # 即 npx expo start，手机 Expo Go 扫终端二维码
   ```
   首次 `npm install` 已含全部依赖；若换机器，先 `npm install` 再 `npm start`。
5. **配对**（配对页两种方式任选）：
   - 扫码：App 内「扫码配对」→ 允许相机 → 对准桌面端 `moonstride://` 二维码；
   - 手动：填 PC 局域网 IP、端口、6 位配对码 →「配对」。
   配对成功有 ✓ 动画，自动进入驾驶舱；token 保存在手机本地，重启 App 自动重连。
6. **功能走查**：
   - 驾驶舱：发一条指令，观察流式文本逐块揭示、工具卡（点开看参数/结果/耗时）、状态行（token/成本/耗时）；顶部连接状态显示 `host:port`。
   - 追问/中断：会话运行中可继续输入追问；点「中断」调用 `session/interrupt`。
   - 审批：触发需人工审批的工具调用 → 底部「审批」tab 出现红点 → 批准 / 拒绝 / 加备注（备注随 `approval/respond` 提交），卡片动效移除。
   - 记忆：「记忆」tab 搜索（`memory/search`）/ 列表（`memory/list`）→ 点卡片看详情 → 「纠错」改 content 与 confidence 后保存 →「删除」遗忘该条。
   - 断线：关掉 PC 网关或切网，顶部变「断线重连中…」并指数退避自动重连。

## 技术要点

- **传输层自实现**（`src/transport/`，不依赖 shared 包）：
  - `POST /rpc` 用 `fetch`；`session/prompt` 按契约立即返回 `{accepted:true, turn_id}`，终态以事件流的 `turn_end`/`error` 为准。
  - `GET /events` 用 `XMLHttpRequest.onprogress` 逐块读 `responseText` 解析 SSE 帧（`event: rpc\ndata: <JSON-RPC 通知>`），忽略 15s 心跳注释行；断线指数退避重连（0.5s→15s 封顶）。
  - `POST /pair {code}` 换 `{token, port}`；二维码 `moonstride://<host>:<port>?token=…` 解析；token 持久化于 AsyncStorage。
- **状态**：`src/state/store.tsx` 单一 reducer 汇聚事件流（`assistant_delta` 逐块、`tool_call_*` 工具卡、`approval_request`、`memory_written`、`turn_end` 统计等），未知 `kind` 按契约忽略。
- **动效**：Reanimated 4 entering/exiting + `LinearTransition` 列表插入/移除、按钮按压弹性缩放、扫描线/状态点脉冲、审批卡滑出动效；流式文本每块 FadeIn，滚动跟随到底、用户上翻即暂停（「回到底部」按钮恢复）。

## 目录结构

```
mobile/
├── App.tsx                     # 入口：配对页 ⇄ 驾驶舱（动画过渡）
├── app.json                    # Expo 配置（深色、expo-camera 权限文案）
├── src/
│   ├── theme.ts                # 深色主题（大圆角、克制配色）
│   ├── protocol.ts             # JSON-RPC / 事件类型与解析（忽略未知字段）
│   ├── MainTabs.tsx            # 底部导航：驾驶舱 / 审批 / 记忆
│   ├── transport/
│   │   ├── sse.ts              # XHR 逐块读取 + SSE 帧解析 + 自动重连
│   │   └── client.ts           # POST /rpc、POST /pair、GET /events、连接持久化
│   ├── state/store.tsx         # 会话状态、事件汇聚、prompt/interrupt/审批 API
│   ├── components/
│   │   ├── PressableScale.tsx  # 按压反馈
│   │   ├── StreamView.tsx      # 流式文本 / 工具卡 / 记忆徽标 / 错误条
│   │   ├── PromptBar.tsx       # 追问输入 + 中断
│   │   └── ConnectionHeader.tsx# 连接状态 + token/成本状态行
│   └── screens/
│       ├── PairingScreen.tsx   # 扫码 + 手动配对（成功动画）
│       ├── CockpitScreen.tsx   # 实时会话流 + 滚动跟随
│       ├── ApprovalsScreen.tsx # 待审批列表（批准/拒绝/备注）
│       └── MemoryScreen.tsx    # 记忆搜索 / 详情 / 纠错 / 删除
└── README.md
```

## 常用命令

```bash
npm install                              # 安装依赖
npm start                                # 开发服务器（Expo Go 扫码）
npx tsc --noEmit                         # 类型检查
npx expo export --platform android       # 导出 Android JS bundle（验证打包）
```

## 契约对齐说明（与规格的少量偏差）

- **记忆纠错**：契约没有 `memory/update`，「改 content/confidence」实现为 `memory/put`（同 type/summary/source + 修正后的 content/confidence）后 `memory/forget` 旧条目，新条目 id 会变化。
- **会话**：App 启动复用本地保存的 `session_id`（`session/history` 校验），失效则 `session/new`；顶部「新会话」手动开新会话。
- **历史回填**：进入驾驶舱时拉取最近 50 条历史渲染为静态条目（不重放事件动画）。
- 真机（扫码、相机权限、SSE 长连接）需按上文步骤在手机上验收，本仓库仅完成静态检查与导出验证。
