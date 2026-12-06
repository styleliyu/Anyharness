# AnyHarness v0.13.0 产品需求规格（PRD · 通用 Electron CDP 桥接与 Antigravity 桌面直连）

- **文档角色**：`v0.13.0` 功能需求（FR）与非功能验收标准（NFR）
- **前置依赖**：需在 `v0.11.0`（薄透传 + 单进程 `hapi host`）与 `v0.12.0`（`ConnectorRegistry` + 能力矩阵）收官后启动。
- **核心定位**：
  - 独立攻克 **无开放多轮续聊 API 的 Electron 桌面应用** 的实时同步难题；
  - 借鉴 `optimistengineer/remoat` / `ythx-101/antigravity-bridge` 成熟机制，先抽离 **通用、仅限 `127.0.0.1` 回环的 `ElectronCdpTransport` 公共积木**，首批接入 **Antigravity Desktop 2.0**（插进 `v0.12.0` `ConnectorRegistry` 的 1 号槽位，未开调试端口自动回落 `agy` 无头 CLI），并使未来任意 Electron 桌面端（如 Claude Desktop 等）零重构复用。
- **触发口令**：**「开始 v0.13.0」**（Stage 0 通用 CDP 积木 → Stage 1 Antigravity 适配与底座启动引导 → Stage 2 全仓验证与双端发版）
- **状态**：Queued · 预规划就绪（待 `v0.12.0` 收官后启动）
- **最近更新**：2026-12-05
- **渐进式阅读提示**：按 [EXECUTION.md](EXECUTION.md) 当前 Stage 的锚点索引切片读取，无需一次预载全篇。

---

## 1. 功能需求（按 Stage 切片）

### Stage 0 · 通用本机回环 `ElectronCdpTransport` 积木 {#fr-stage0}

- **FR-0.1 严格本机回环 + 防端口冲突（暗坑 #9）**
  - 默认调试端口设为 **`9333`**（**严禁使用 `9222`**，避开 Antigravity 内置 Browser Control 子代理及 Chrome 默认调试端口冲突 `EADDRINUSE`），支持在 Windows 底座按应用自定义非冲突端口；
  - 强制校验连接目标仅限 `127.0.0.1`（拒绝 `0.0.0.0` 或任意非回环 IP）；
  - 严格通过 `/json/version` 的 `Browser` 字段确认 **Electron 宿主** 与目标页面特征识别，**严禁通过命令行模糊匹配 `--user-data-dir`**（防止误连到普通 Chrome 的 `antigravity-browser-profile`）。
- **FR-0.2 独立可热更新选择器表与严格防误触**
  - DOM/ARIA 选择器独立抽离为配置驱动表（支持 `~/.anyharness/cdp-selectors/<vendor>.json` 热覆盖，桌面 UI 升级时免重编译修补）；
  - 每次注入文本或点击审批按钮前必须执行 **元素存在性 + 唯一性 + 可交互性断言**，任一断言失败立即中止操作并返回结构化 `BRIDGE_UI_MISMATCH`，严禁盲点或瞎输。
- **FR-0.3 会话目标强校验防发错窗口（暗坑 #10）**
  - 注入消息前必须校验桌面窗口当前激活的对话 ID / 标题是否与手机端目标会话一致；不一致时优先安全切换或直接拒绝发送并提示用户，**绝不把 A 项目的消息发进 B 项目窗口**。

### Stage 1 · Antigravity Desktop 2.0 直连适配与 Windows 底座一键引导 {#fr-stage1}

- **FR-1.1 手机 AnyHarness 发消息直达 Antigravity Desktop 2.0 窗口**
  - 将 `agyCdpBridge` 挂载为 `agy` 连接器 1 号传输槽位（仅在检测到 `127.0.0.1:9333` 就绪时生效，否则自动无感回落 `agy` 无头 CLI）：
    - 手机发消息 → 通过 CDP `Input.insertText` 注入桌面窗口输入框（不污染系统剪贴板）并触发发送，桌面窗口立即可见并执行；
    - 120ms 节流 `MutationObserver` 实时回传回复流、思考/运行态与审批按钮至 `LiveStreamBuffer`（零 SQLite 双存），驱动手机聊天页与灵动岛五态同步；
    - 手机点允许/拒绝/停止时二次断言按钮文本与存在性后触发点击；接入 `AntiEchoCache` 杜绝双份回显。
  - **诚实能力标志位**：在 CDP 模式下按实声明 `capabilities`（如 `structuredToolArgs = false`、`liveDesktopSync = true`），手机端如实展示能力，不伪造无效控制项。
- **FR-1.2 Windows 单实例锁检测、底座快捷启动与手机端防误发提示（暗坑 #9/#10）**
  - 在 Windows 底座「Agent 环境」卡片（`agents.js`）与工作目录快捷按钮（`workspaces.js`）新增 **「以直连模式启动 Antigravity」**（默认 `--remote-debugging-port=9333 --remote-debugging-address=127.0.0.1`，支持自定义端口与可选 `--disable-renderer-backgrounding` 缓解窗口最小化/锁屏时的 Chromium 节流）；
  - **单实例锁防护（暗坑 #9）**：启动前检测 `Antigravity.exe` 是否已在运行（含系统托盘残留！）；若已在运行且未开调试端口，弹出退出引导提示「检测到 Antigravity 已在运行，直接启动会因 Windows 单实例锁忽略调试参数，请先彻底退出托盘图标后再点此启动（当前已自动使用后台 CLI 模式）」，**绝不强杀用户进程**；
  - 启动后 2 秒内轮询 `/json/version` 验证端口确实监听成功并即时刷新卡片状态灯；
  - **Android 手机端防误发与失配降级提示**：收到 `BRIDGE_UI_MISMATCH` 或目标对话与桌面当前激活窗口不匹配时，手机端弹出清晰中文轻提示/阻止误发，并提供一键 **「转后台 CLI 继续聊」**。

### Stage 2 · 全仓回归验证、v0.13.0 双端打包交付与归档 {#fr-stage2}

- 升级版本号至 `0.13.0`（`versionCode = 13`），执行全仓回归矩阵与标准 Post-Round Delivery Routine 交付双端包并归档 `v0.13.0` 三件套。

---

## 2. 非功能需求与验收标准（NFR，全阶段适用） {#nfr-all}

| 编号 | 要求 | 验收标准 |
|---|---|---|
| **NFR-1** | **零重型依赖与零外网裸露** | 复用现有 `ws` 依赖，不引入 Puppeteer / Playwright；CDP 严格死锁 `127.0.0.1` 且拒绝非回环地址。 |
| **NFR-2** | **默认端口零冲突 & 零误连 Chrome** | 默认端口 `9333`（避开 `9222`）；通过 `/json/version` Electron 宿主校验，Chrome 同时运行不误连。 |
| **NFR-3** | **选择器失效零误触 & 防发错窗口** | 任一 DOM 断言或目标对话校验失败立即中止并返回 `BRIDGE_UI_MISMATCH`，引导一键回退无头 CLI。 |
| **NFR-4** | **模板可复用于未来 Electron 应用** | 新增同类 Electron 桌面应用（如 Claude Desktop）只需提供一份选择器 JSON + 轻量适配配置，无需重写 CDP 客户端与状态机。 |
