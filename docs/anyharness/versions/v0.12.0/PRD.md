# AnyHarness v0.12.0 产品需求规格（PRD · 薄连接器注册表、通用 ACP 扩展与官方协议桌面直连）

- **文档角色**：`v0.12.0` 功能需求（FR）与非功能验收标准（NFR）
- **前置依赖**：需在 `v0.11.0`（彻底清仓 + 原生存储/Token 归位 + `LiveStreamBuffer` + 单进程 `hapi host`）收官后启动。
- **定位与瘦身边界**：
  - 替代原“庞大自研平台 + 三端直连大杂烩”方案，改为 **「轻量 `ConnectorRegistry` + 拥抱开放标准 ACP（不重复造轮子）+ 先攻最稳的 2 条官方协议桌面直连（DSH Cordis 插件 & Codex 共享 Daemon）」**；
  - Antigravity Desktop 2.0 及通用 Electron CDP 桥接独立拆至 **`v0.13.0`**，确保每轮体量可控、风险隔离。
- **触发口令**：
  - **「开始 v0.12.0」** / **「开始第一批」**：执行 Stage 0–1（轻量 `ConnectorRegistry` + 完整 5 维契约 + 通用 ACP 新厂商配置化接入 + DSH Desktop 原生 Cordis 插件直连）
  - **「开始第二批」**：执行 Stage 2–3（Codex Desktop 共享 `app-server daemon` 直连 + 全仓回归与 `v0.12.0` 双端发版）
- **状态**：Archived · Read-Only（代码与必要测试已完工，双端打包顺延至 `v0.13.0` 后统一出包）
- **最近更新**：2026-12-06
- **渐进式阅读提示**：按 [EXECUTION.md](EXECUTION.md) 当前 Stage 的锚点索引切片读取，无需一次预载全篇。

---

## 1. 功能需求（按 Stage 切片）

### Stage 0 · 轻量 `ConnectorRegistry`、完整 5 维行为契约与通用 ACP 扩展口 {#fr-stage0}

- **FR-0.1 统一薄注册表与统一监控（消灭厂商硬编码）**
  - 建立轻量 `ConnectorRegistry` + `ConnectorHealthMonitor`（几百行薄调度层，不造重型平台），统一管理每个厂商的 **健康探测、有序传输栈（桌面直连优先 / 未开桌面自动回落无头 CLI）、机器级能力目录、原生历史/Token 读取与错误归一**；
  - Windows 底座「Agent 环境」页与 Android 手机端 UI 纯按 **Manifest + 细粒度能力标志位矩阵** 动态渲染（支持未来新增第 4、第 N 家厂商自动多出监控卡与筛选胶囊）。
- **FR-0.2 完整 5 维标准行为契约（参照 `AG-UI` / `ACP` 范式）**
  - 覆盖现代 Agent CLI 与桌面端的全量交互语义（而非仅基础收发）：
    1. 会话生命周期（创建/自由对话/恢复/归档/删除/重命名/上下文压缩/可选回退）；
    2. 对话审批控制（文本+附件+`@引用`、运行中 Steer 插队、中断、审批允许/拒绝附打回说明、交互式提问 `respondUserQuestion`、模型/思考/权限/执行模式/Sandbox 切换）；
    3. 认证与生态扩展（登录态检查、设备码登录、Skills / Slash 命令、MCP / 插件只读态、Turn/Workspace Diff、轻文件读取）；
    4. 完整实时事件流（正文/思考 delta、工具态+内联 Diff、审批、交互问答、计划步骤、Diff 变更、媒体 Artifact、子代理状态、标题更新、配置回执、原生 Token 用量、限流触发、传输切换通知）；
    5. 16 项细粒度能力标志位（如 `liveDesktopSync`、`bidirectionalUserEcho`、`remoteApproval`、`interactiveQuestions`、`steerMidTurn`、`turnDiff`、`dormantPreConfig` 等）。
- **FR-0.3 通用 ACP 新厂商配置化接入入口（防坑 #6：不神化 ACP）**
  - 直接复用仓库已有 `AcpSdkBackend`（`@agentclientprotocol/sdk`），支持用户在配置中添加任意兼容 ACP 协议的第 4~N 家新厂商 CLI（如 `claude-agent-acp`、`opencode acp`、`gemini --experimental-acp` 等），实现**填一行命令即接入**；
  - **明确原则（暗坑 #6）**：由于实证 ACP 目前存在“部分适配器缺 Token `usage`/缺 429 限流码、`session/load` 不回放历史/当前模型、Steer 仍是 `_session/steering` 扩展”三大短板，**核心主力（如 Codex）继续保留最强原生协议，绝不降级成 `codex-acp`**；ACP 专用于“新厂商零代码快速扩张 + DSH 等原生 ACP 后端”。
- **FR-0.4 双端 UI 动态化与桌面直连状态交互**
  - **Windows 底座**：`agents.js` 原兼容区位置升级为 **「+ 添加自定义 ACP Agent」** 配置入口；主力与扩展卡片按 Manifest 动态渲染直连状态胶囊、DSH 一键启停/更新重挂/救砖恢复备份按钮与 Codex 未登记工作区提示；`workspaces.js` 窗口行展示极轻「桌面实时同步 / 后台运行」微标；
  - **Android 手机端**：目录页 / 工作台 / 灵动岛的多选 Agent 筛选胶囊改为**动态读取连接器 Manifest**（零写死厂商名）；`UsageScreen` 对未上报用量的 ACP Agent 显示「未上报」而非误导显示 `0`；聊天顶栏与状态浮层显示极轻「已同步至桌面 / 后台运行」微标，桌面应用运行中关闭时弹出轻提示条支持一键 **「转后台 CLI 继续聊」**，禁止静默吞消息。

### Stage 1 · DeepSeek Harness（DSH Desktop）原生 Cordis 插件直连 {#fr-stage1}

- **FR-1.1 手机 AnyHarness 发消息直达 DSH Desktop 窗口**
  - 借鉴 `dsh-telegram-control` / `dsh-plugin-tg-bridge` 的 Cordis 插件机制（将前端替换为本机 AnyHarness `hapi host`）：
    - 手机在 AnyHarness 内发消息 → 插件直接注入 DSH Desktop 活跃会话并执行 → 桌面窗口实时滚字；
    - 电脑在 DSH Desktop 窗口直接输入 → 实时回传 AnyHarness 手机端（经 `AntiEchoCache` 杜绝双份回显）；
    - 权限/沙箱审批双向仲裁，任一端点击后另一端立即收起。
  - 所有过程消息直走 `v0.11.0` 的 `LiveStreamBuffer` 内存透传，**零 SQLite 双份重存**。
- **FR-1.2 插件更新自检、防炸启动与一键救砖（暗坑 #7）**
  - 针对 `deepseek-ai/deepseek-harness` 实证坑（自动更新覆写 `package.json` 丢插件；双处注册触发 `duplicate loader entry id` 炸启动且 CLI 禁止改 `desktop` profile）：
    - 一键安装器**严格只写单一入口**并在写入前检测冲突 ID + 自动备份原文件；
    - 插件顶层包死 **Fail-Safe 熔断器**（连不上 Host 或 DSH 内部 API 变动时静默退出，**100% 不拖崩 DSH Desktop**）；
    - Windows 底座启动时自动巡检插件是否被 DSH 自动更新冲掉（发现丢失时提示一键重挂），并提供**一键紧急卸载恢复备份**救砖按钮。

### Stage 2 · Codex Desktop 共享 `codex app-server daemon` 直连 {#fr-stage2}

- **FR-2.1 Windows 内置二进制探测与只读验证门禁（暗坑 #8）**
  - 补齐 `codexAppServerClient.ts` 缺失的 **Windows 版 Codex Desktop 内置二进制路径探测**（原代码仅写了 macOS `/Applications/Codex.app`）；
  - 通过官方文档化命令 `codex app-server daemon version`（解析严格单行 JSON stdout）验证共享守护进程在线态与 CLI/Desktop 版本一致性，避免版本错配。
- **FR-2.2 附着共享 Daemon 与自动回落**
  - 共享 daemon 就绪且版本一致时，优先经 `codex app-server proxy` / 官方控制通道附着，与 Codex Desktop 共享同一线程命名空间、消除 `thread-writer-locks` 写锁冲突，并完整保留结构化 Diff、模型/思考档位、Steer 与审批能力；
  - 只读检查目标 `cwd` 是否已在 `~/.codex/.codex-global-state.json` 登记为 Codex Desktop 项目（未登记时温和引导，严禁覆写桌面端持锁文件）；
  - daemon 未运行或版本不兼容时无缝回落现有独立 `app-server`。

### Stage 3 · 全仓回归验证、v0.12.0 双端打包交付与归档 {#fr-stage3}

- 升级版本号至 `0.12.0`（`versionCode = 12`），全仓回归验证与标准 Post-Round Delivery Routine 交付双端包，归档 `v0.12.0` 并激活 `v0.13.0`（Antigravity & 通用 Electron CDP 桌面桥）。

---

## 2. 非功能需求与验收标准（NFR，全阶段适用） {#nfr-all}

| 编号 | 要求 | 验收标准 |
|---|---|---|
| **NFR-1** | **手机端入口唯一且不重复造轮子** | 全程在 AnyHarness Android 内发消息与审批，不依赖 Telegram；通用新 CLI 复用 `@agentclientprotocol/sdk` 配置化接入。 |
| **NFR-2** | **本机回环安全隔离** | DSH 插件与 Codex daemon 附着严格限定 `127.0.0.1` / 同用户私有 Named Pipe 或 Socket，绝不对外暴露端口。 |
| **NFR-3** | **绝不拖崩原生桌面应用** | DSH 插件内置 Fail-Safe 熔断 + 单入口防重 + 一键备份还原；不覆写 Codex Desktop 持锁状态文件。 |
| **NFR-4** | **自动双模式零阻塞回落与零回声** | 桌面直连探测 ≤ 500ms（带缓存）；未开桌面应用自动回落 CLI 模式；双向消息经 `AntiEchoCache` 零双份气泡；直连过程数据零 SQLite 双存。 |
