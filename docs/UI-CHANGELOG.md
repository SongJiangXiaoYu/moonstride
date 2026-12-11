# Moonstride 界面修改日志（本轮会话交接）

> 时间：2026-12-05 ~ 2026-12-07  
> 接手前请同步阅读根目录 `修改记录-交接.md`（12/7 另一会话产物）与本文件。  
> 校验：`desktop` 下 `npm run typecheck` 通过。

---

## 一、信息架构与导航

- 左侧功能区 + 右侧活动栏（后台任务 / 进度 / Subagents）；活动栏标题栏文件图标可收起。
- 左右侧栏**默认收起**；三栏 grid 列号固定 `1/2/3`（避免 display:none 后主栏错位到 0 宽）。
- 「控制台」更名**控制中心**；「新建任务」与导航行同构；设置贴底。
- 设置分组导航 18 项：偏好 / 插件 / 管理 / 编码 / 归档；用户中心由首页头像进入。

## 二、首页与输入区

- 品牌：文字 → GIF `brand-moonstride.gif`（320px 宽、完整显示、间距 0.5px、可整体下移微调）。
- `›` 与占位/输入共用 48px 行盒；光标字号与文字一致（16px）。
- 工具行：`+` 附件菜单（图片/音频/视频/文件）；权限下拉三档（始终授权/权限确认/拒绝工具）。
- 自定义 `MenuSelect` 取代原生 select（首页 + 设置统一）。
- 上下文栏：工作区选目录、本地/云端（云端「开发中」）。

## 三、会话右键菜单

- 置顶 / 重命名 / 归档 / 打开侧边聊天 / 复制（标题、记录）/ 分支 / 删除。
- 快捷键 Ctrl+Alt+P/R/A/S（提示在设置→快捷键）。
- 鼠标处弹出；近实底玻璃；宽度约 200px。

## 四、视觉 / 动效 / 字体

- Liquid Glass：blur 28、顶高光、柔影；浮层近实色防透字。
- 主题：黑 + 透白 + 雾绿（另一会话 12/7 换血，勿回退暖纸青金）。
- Motion v3：页面模糊消散进场、瀑布交错、浮层弹簧、悬停微交互、主题溶入。
- **OpenMono** 全站字体（`src/assets/fonts/`，anomalyco/openmono v1.001）。

## 五、模型 / API Key / 头像

- 模型目录约 38 项（国内外），`MODEL_CATALOG` + `mergeModelOptions`。
- 仅真正演示模型标「演示模式」；下拉限高 320px 可滚动。
- 设置「当前模型」旁 **API Key** 输入；BYOK 卡片保留。
- 账户头像 hover「修改头像」可上传。

## 六、缺陷修复清单

| 问题 | 处理 |
|---|---|
| 装饰光晕溢出 | ambient/app-frame overflow hidden |
| 窄窗溢出 | <980px 隐藏活动栏 |
| 收起侧栏残条/双线 | 显示隐藏 + 单分隔线 + 列固定 |
| 下拉透字/被盖 | 实底 + z-index 1000 + 行 focus-within 抬升 |
| 设置行文字竖排 | control 勿 width:100%，text min-width 160 |
| 工作区/环境菜单被「接着做」盖 | context-bar:has 抬升 |
| 模型误标演示模式 | modelLabelOf 按 provider:id 判定 |
| 光标/箭头不对齐 | 48px 行盒 |
| 会话编号噪音 | 首页/任务头/输入条 #n 已删 |
| 设置导航点不到 | nav 自身滚动 + scrollIntoView |

## 七、遗留

1. 设置导航「记忆/编码」自动化点击偶发超时（侧栏滚动），功能可用，可再做「滚入视口」增强。
2. 预览常用 `desktop/.env.local` 的 `VITE_MOCK=1`；完整程序需内核网关（47820）。
3. 测试会话 scroll-test-* 已删，保留 5 条历史会话。

## 八、后台已清

Vite / Tauri / 内核 / 终端 UI 本文件编写后全部停止，端口 5173、47820 释放。

---

启动参考（与 `修改记录-交接.md` 一致）：

```bash
cd shared && npm run build   # 改 theme 后必跑
cd desktop && npm run dev    # 或 npx tauri dev
# 内核：python -m moonstride（MOONSTRIDE_GATEWAY=1）
```
