# Moonstride

自记忆、自进化的 AI Harness —— 月牙桥边出品。

模型是马力，Harness 是挽具与缰绳：模型负责思考，Moonstride 负责**记忆、行动、评估与进化**。

## 形态

终端优先的通用智能体（对标 Claude Code / MiniMax Code 的交互体验），编码为矛、通用为底：
文件、终端、Git、文档、办公、搜索、电脑操控——工具可插拔。

## 技术栈

- **内核** `kernel/`：Python（零第三方依赖）——Agent Loop、四类记忆、工具系统、安全权限、Trace
- **UI** `ui/`：TypeScript + Ink —— 流式渲染、工具卡片、审批交互、顺滑动画
- **接口**：双进程 NDJSON/JSON-RPC over stdio（`docs/rpc-protocol.md` 是唯一契约）
- **模型**：多 Provider 插件式接入，国内外全厂商，用户自带 API Key

## 快速开始

```bash
# 启动 UI（自动拉起内核）
cd ui && npm install && npm run start

# 无内核演示（mock 数据流，看动画）
npm run demo

# 内核测试
cd ../kernel && <python> -m unittest discover -s tests -v
```

## 文档

- `docs/ARCHITECTURE.md` —— 分层设计与安全原则
- `docs/rpc-protocol.md` —— 内核 ↔ UI 契约（版本化演进）

## 开发路线（顺序铁律）

内核 → 记忆 → 评估 → 技能 → 自进化。评估基建先于自进化，跳步是这个方向最常见的死法。

---

## 关于本仓库

本仓库是**个人独立开发**项目的公开发布版本（作者：张越，GitHub：@SongJiangXiaoYu）。

发布版本相对本地开发仓做了收敛，便于他人复现与审阅：剔除模型权重、原始数据集、依赖与构建产物、
本机绝对路径与任何凭据私钥；不保留历史提交，仅提供当前可验证快照。

- 产品主页：https://a8chcdl4jka39.space.mcode.cn
- 许可证：MIT（见 [LICENSE](LICENSE)）
