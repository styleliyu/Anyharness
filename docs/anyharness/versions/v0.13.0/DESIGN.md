# AnyHarness v0.13.0 技术架构设计（DESIGN · 通用 Electron CDP 桥接与 Antigravity 桌面直连）

- **文档角色**：`v0.13.0` 通用 `ElectronCdpTransport` 积木与 Antigravity Desktop 2.0 适配设计（直接插入 `v0.12.0` `ConnectorRegistry` 1 号槽位）
- **状态**：Queued · 预规划就绪（待 `v0.12.0` 收官后启动）
- **最近更新**：2026-12-05
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端；不擅自提交** | 所有变更仅保留在本地仓库，未获明确指示不执行 commit / push / release。 |
| **RL-2** | **CDP 严格限定 `127.0.0.1` 回环与非冲突端口（防坑 #9）** | 代码层硬编码拒绝非 `127.0.0.1` / `localhost` 目标；默认端口为 `9333`（严禁默认 `9222` 防与内置浏览器子代理冲突）。 |
| **RL-3** | **严格识别 Electron 宿主，严禁命令行模糊扫进程（防坑 #9）** | 仅通过 `http://127.0.0.1:<port>/json/version`（校验 `Browser` / `User-Agent` 含 `Electron`）与 `/json/list` 页面特征筛选 target，杜绝误连普通 Chrome。 |
| **RL-4** | **选择器集中隔离 + 唯一性断言防误触** | 所有 DOM/ARIA 选择器收敛于可热覆盖配置表；注入或点击审批前必须断言 `matches.length === 1` 且可见可交互，失败即返回 `BRIDGE_UI_MISMATCH` 立即中止。 |
| **RL-5** | **目标会话强校验防发错窗口（防坑 #10）** | 注入用户输入前必须比对当前激活会话标题/ID 与目标会话；不匹配且无法安全切换时拒绝注入并明确提示。 |
| **RL-6** | **绝不强杀已有桌面应用进程（防坑 #9）** | 检测到 Windows 单实例锁残留进程（含托盘）时仅友好引导用户退出后重开，绝不自动 `taskkill`。 |
| **RL-7** | **零剪贴板污染、零双存、零回声** | 文本注入走 CDP `Input.insertText`（不碰剪贴板）；流式输出直入 `LiveStreamBuffer` 零 SQLite 双存；双向消息经 `AntiEchoCache` 去重。 |
| **RL-8** | **不引入 Puppeteer/Playwright 等重型依赖** | 复用仓库已有 `ws` 封装轻量 CDP JSON-RPC 客户端。 |
| **RL-9** | **标准交付收尾不留构建垃圾** | 发版严格执行 Post-Round Delivery Routine 并交付可点击 Android APK 路径。 |

---

## 2. Stage 0 架构 · 通用 `ElectronCdpTransport` 积木 {#arch-stage0}

目录：`cli/src/transports/cdp/`
- **`cdpClient.ts`**：
  - 轻量 CDP WebSocket 客户端（基于 `ws`），超时 ≤ 400ms；
  - `discoverElectronTarget({ port, urlPattern, titlePattern })`：先请求 `http://127.0.0.1:<port>/json/version` 校验为 Electron 宿主，再从 `/json/list` 精确筛选主渲染页 target（拒绝 devtools / Chrome 常规标签页）。
- **`selectorSchema.ts`**：
  - 声明通用 Electron 聊天 UI 选择器契约：`composerInput`、`sendButton`、`stopButton`、`activeConversationTitle`、`conversationListItem`、`messageListRoot`、`assistantMessage`、`userMessage`、`thinkingIndicator`、`approvalAllowButton`、`approvalDenyButton`；
  - 支持从 `~/.anyharness/cdp-selectors/<vendor>.json` 热覆盖。
- **`electronCdpTransport.ts`**：
  - 封装通用断言执行器（`assertUniqueVisible(selectors)`）、目标对话校验（`assertActiveConversation`）、`Input.insertText` 注入、120ms 节流 `MutationObserver` 流式增量回读、以及失败即时上报 `BRIDGE_UI_MISMATCH`。

---

## 3. Stage 1 架构 · Antigravity Desktop 2.0 适配与底座引导 {#arch-stage1}

- **`cli/src/connectors/agy/cdpSelectors.ts`**：提供 Antigravity Desktop 2.0 默认候选选择器数组（按 ARIA / data-testid / 结构优先级排序）。
- **`cli/src/connectors/agy/agyCdpBridge.ts`**：
  - 复用 `ElectronCdpTransport`，插入 `agy` 连接器 1 号传输槽位（2 号槽位为现有 `agy` 无头 CLI）；
  - 真实声明能力标志位（`liveDesktopSync: true`、`bidirectionalUserEcho: true`、`remoteApproval: true`、`structuredToolArgs: false`、`dormantPreConfig: true`）；
  - 未来若 Google 官方开放 Antigravity 多轮流式 RPC，可直接作为更高优先级 0 号槽位平滑替换，上层零改动。
- **双端 UI 适配（[desktop/src/main/ipc.cjs](../../../../desktop/src/main/ipc.cjs)、`agents.js`、`workspaces.js` 及 Android 聊天提示）**：
  - Windows 底座新增 IPC `launchAntigravityWithBridge(directory?, port = 9333, disableBackgroundThrottle = true)`，同时挂载于 `agents.js` 卡片与 `workspaces.js` 目录快捷按钮，支持自定义端口；
  - 启动前检测 `Antigravity.exe` 是否存活（Windows 单实例锁防护）；若已运行但端口未通，弹出引导弹窗提示用户退出托盘后重试（严禁强杀）；
  - 启动参数附加 `--remote-debugging-port=<port>`、`--remote-debugging-address=127.0.0.1`（可选 `--disable-renderer-backgrounding` 防最小化/锁屏节流）；启动后 2s 轮询校验 `/json/version` 就绪；
  - Android 手机端消费 `BRIDGE_UI_MISMATCH` 与目标窗口不匹配错误码，渲染清晰中文阻止误发提示条与一键「转后台 CLI 继续聊」按钮。

---

## 4. Stage 2 架构 · 全仓回归与 v0.13.0 双端发版 {#arch-stage2}

- 版本号提升至 `0.13.0`（`versionCode = 13`）；
- 全仓验证矩阵（含非回环地址拒绝、默认端口 `9333` 守卫、Electron vs Chrome target 过滤、选择器唯一性失败返回 `BRIDGE_UI_MISMATCH`、目标对话不匹配拒发、单实例锁检测提示、`ipc.test.cjs` 带参启动验证）；
- 执行 Post-Round Delivery Routine 交付 Windows + Android `v0.13.0` 包并归档。
