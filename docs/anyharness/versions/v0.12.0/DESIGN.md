# AnyHarness v0.12.0 技术架构设计（DESIGN · 薄连接器注册表、通用 ACP 扩展与官方协议桌面直连）

- **文档角色**：`v0.12.0` 统一连接器契约、能力矩阵、通用 ACP 接入与 DSH/Codex 官方直连架构（直接构建于 `v0.11.0` 单进程 `hapi host` 与 `LiveStreamBuffer` 薄透传底座之上）
- **状态**：Archived · Read-Only（代码与必要测试已完工，双端打包顺延至 `v0.13.0` 后统一出包）
- **最近更新**：2026-12-06
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端；不擅自提交** | 所有变更仅保留在本地仓库，未获明确指示不执行 commit / push / release。 |
| **RL-2** | **不重造私有大协议、不降级主力强协议（防坑 #6）** | 未来第 4~N 家新 CLI 直接复用开放标准 ACP（`@agentclientprotocol/sdk`）；Codex 等核心主力继续保持原生最强协议，绝不为形式统一降级成 `codex-acp` 丢失 Diff/Steer/限流语义。 |
| **RL-3** | **严格本机回环安全边界与命名空间鉴权** | 插件桥与共享 daemon 仅允许 `127.0.0.1` 或同用户私有 IPC，严格校验 `CLI_API_TOKEN:<namespace>`。 |
| **RL-4** | **薄透传零双存与防回声（`AntiEchoCache`）** | 所有 `desktop-bridge` 过程消息直入 `v0.11.0` `LiveStreamBuffer` 推 SSE，不双份写 Hub SQLite `messages`；双向注入必须经 30s TTL `AntiEchoCache` 按 `localId`/指纹去重。 |
| **RL-5** | **DSH 插件单入口防重 + Fail-Safe 熔断（防坑 #7）** | 严禁同时在 `package.json` 与 `cordis.patch.yml` 双处注册插件；插件顶层包死异常捕获熔断器，任何异常静默退让，绝不阻塞或拖崩 DSH Desktop 启动；提供一键恢复备份救砖。 |
| **RL-6** | **不覆写桌面端持锁文件、不强杀桌面进程** | 对 `~/.codex/.codex-global-state.json` 严格只读检查；绝不在无用户许可下强杀或重启正在运行的桌面应用。 |
| **RL-7** | **纯按能力标志位驱动 UI，保持黄金夹具兼容** | 新增线协议字段全部 `.optional()`，不破坏 `shared/fixtures/` 112 份黄金样本；Android/Desktop UI 根据 `capabilities` 标志位显隐控件，禁止新增硬编码厂商分支。 |
| **RL-8** | **Windows 子进程统一收口零黑框** | 所有探测与 `codex app-server proxy` 均经 `safeSpawn` 执行。 |
| **RL-9** | **标准交付收尾不留构建垃圾** | 发版严格执行 Post-Round Delivery Routine 并交付可点击 Android APK 路径。 |

---

## 2. 两层解耦架构图（上层统一语义 + 底层可复用传输积木）

```text
[Hub 薄网关 / Desktop 监控卡 / Android 手机端]  ← 纯按 Manifest + 16项能力标志位驱动，零厂商硬编码
                    ▲
                    │ 统一 5 维行为契约 + 统一健康快照
          [ConnectorRegistry & HealthMonitor]  (轻量调度层：有序传输栈择优 / 巡检 / 降级 / AntiEcho)
     ┌──────────────┼──────────────────┬────────────────────────┐
     ▼              ▼                  ▼                        ▼
connectors/dsh  connectors/codex   connectors/agy        connectors/acp-generic
1. LocalPlugin  1. SharedDaemon    1. [v0.13] ElectronCdp 1. AcpStdio (配置化)
   (Cordis)        (app-server)    2. StreamJsonCli          支持未来第4~N家
2. AcpStdio     2. StandaloneCli                             任何ACP兼容CLI
```

---

## 3. Stage 0 架构 · 完整 5 维契约、能力矩阵与通用 ACP 扩展 {#arch-stage0}

### 3.1 `shared/src/connectorContract.ts`（四端唯一契约）
- **`AgentConnectorManifest`**：`{ id, displayName, shortLabel, accentTone, source: 'builtin' | 'acp-custom', supportedTransports }`
- **`ConnectorHealthSnapshot`**：`{ id, installed, loggedIn, desktopRunning, activeTransport, state, latencyMs?, reason?, checkedAt }`
- **16 项细粒度 `ConnectorCapabilityFlags`**：
  - `liveDesktopSync`、`bidirectionalUserEcho`、`remoteApproval`、`interactiveQuestions`、`steerMidTurn`、`compactContext`、`rollbackOrFork`、`structuredToolArgs`、`turnDiff`、`fileMentions`、`mediaAttachments`、`deviceAuth`、`mcpAndPlugins`、`subagents`、`sandboxToggle`、`dormantPreConfig`
- **5 维完整行为接口（`cli/src/connectors/types.ts`）**：
  1. 会话生命周期：`createSession` / `resumeSession` / `archiveSession` / `deleteSession` / `renameSession` / `compactContext`
  2. 对话审批控制：`sendPrompt` / `steerPrompt` / `abortTurn` / `respondApproval` / `respondUserQuestion` / `updateConfig`
  3. 认证与生态：`checkAuthStatus` / `startDeviceAuth` / `listSkills` / `listMcpServers` / `getTurnDiff` / `readFile`
  4. 实时事件流：`user_message`、`assistant_delta`（text/thinking）、`tool_state`（含内联 Diff）、`approval_request/resolved`、`user_question_request/resolved`、`plan_update`、`diff_updated`、`media_artifact`、`subagent_state`、`session_title_updated`、`config_applied/rejected`、`usage_update`、`rate_limit_hit`、`turn_state`、`transport_state_changed`
  5. 静态只读提取：`getCapabilities()`、`discoverWorkspaces()`、`listNativeSessions()`、`readNativeTranscript()`、`readNativeUsage()`
- 扩展 `SessionMetadataSchema` 可选字段：`bridgeChannel?: 'desktop-bridge' | 'cli-headless'`、`bridgeTarget?: string`；新增错误码 `BRIDGE_UNAVAILABLE` / `BRIDGE_DISCONNECTED` / `BRIDGE_SETUP_REQUIRED`。
- **双端 UI 落点适配**：
  - Windows 底座：`agents.js` 原兼容区位置新增「+ 添加自定义 ACP Agent」配置入口，卡片动态渲染直连状态胶囊、DSH 启停/更新重挂/紧急恢复备份按钮及 Codex 未登记工作区提示；`workspaces.js` 窗口行增加极轻「桌面实时同步 / 后台运行」微标；
  - Android 手机端：目录/工作台/灵动岛的多选 Agent 筛选胶囊改为动态读取连接器 Manifest；`UsageScreen.kt` 对未上报用量的 ACP Agent 显示「未上报」而非 `0`；聊天顶栏与状态浮层显示极轻「已同步至桌面 / 后台运行」微标，桌面断开时弹轻提示条支持一键「转后台 CLI 继续聊」。

### 3.2 通用 ACP 配置化连接器（`cli/src/connectors/acpGeneric.ts`）
- 复用现有 `AcpSdkBackend`（`@agentclientprotocol/sdk`），读取用户配置 `~/.anyharness/custom-acp-agents.json`（每项仅需 `{ id, displayName, command, args, env?, capabilitiesOverride? }`）；
- 兼容 ACP 已知短板（`RL-2` / 暗坑 #6）：若某 ACP 适配器未回报 `usage`，自动将用量标记为 `unavailable` 不伪造 0；对通用 `-32603` 报错匹配限流文案兜底触发 5h 续跑微胶囊；若 `session/load` 不回显模型/模式，回落使用 `hapi host` 侧记录的最近配置。

---

## 4. Stage 1 架构 · DSH Desktop 原生 Cordis 插件直连 {#arch-stage1}

- **公共积木 `cli/src/transports/localPluginBridgeTransport.ts`**：定义宿主机内嵌插件 ↔ `hapi host`（`127.0.0.1` Socket.IO `/cli`）的心跳、会话注册、防回声与双向审批仲裁协议（未来亦可复用于 VS Code / Cursor / Windsurf 扩展桥）。
- **DSH 插件 `cli/src/connectors/dsh/anyharness-dsh-plugin/`**：
  - 顶层 `try/catch` Fail-Safe 熔断器（`RL-5`）：Host 未启动、连接断开或 DSH 内部 API 签名变更时静默休眠/退让，绝不抛出未捕获异常影响 DSH Desktop；
  - 双向同步桌面活跃会话的消息、思考块、工具状态与权限/沙箱审批，经 `LiveStreamBuffer` 零双存透传 SSE；
  - 心跳超时 3s 自动回落 `dsh --profile acp`。
- **无损安装器 `desktop/src/services/dshBridgeInstaller.cjs`（防坑 #7）**：
  - 严格**单一注册入口**（安装前扫描 `package.json` 与 `cordis.patch.yml`，存在重复 `id` 立即阻断提示，杜绝 `duplicate loader entry id`）；
  - 变更前写时间戳备份（`*.anyharness.bak`）；底座启动自动巡检插件是否被 DSH 更新覆写；提供「启用 / 停用 / 紧急恢复备份」按钮。

---

## 5. Stage 2 架构 · Codex Desktop 共享 `app-server daemon` 直连 {#arch-stage2}

- **补齐 Windows Desktop 二进制探测（防坑 #8）**：扩展 [codexAppServerClient.ts](../../../../cli/src/codex/codexAppServerClient.ts#L153-L162) 的 `resolveCodexAppServerCommand()`，支持 `win32` 下探测 Codex Desktop 内置 `codex.exe`（与 macOS 一致：优先版本更新者，同版本优先 Desktop 内置二进制）。
- **共享 Daemon 附着层（`cli/src/connectors/codex/codexDaemonBridge.ts`）**：
  - 通过 `safeSpawn` 执行 `codex app-server daemon version`（解析单行 JSON stdout，超时 ≤ 500ms）校验运行态与版本匹配；
  - 复用 `CodexAppServerClient` + `SharedCodexRoot`，经 `codex app-server proxy` / 官方 Windows Named Pipe 或 Socket 控制通道附着，消除 `thread-writer-locks` 冲突；
  - 对齐 `clientInfo` / `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` 约定，接入 `AntiEchoCache`；
  - 只读检查目标 `cwd` 是否在 `~/.codex/.codex-global-state.json` 登记（未登记时在底座给出温和提示，绝不写入）；
  - daemon 不可达或版本漂移时自动平滑回落现有独立 `app-server`。

---

## 6. Stage 3 架构 · 回归验证与 v0.12.0 双端发版 {#arch-stage3}

- 版本号提升至 `0.12.0`（`versionCode = 12`）；执行全仓回归矩阵（含 `ConnectorRegistry` 调度、通用 ACP 配置接入、DSH 插件熔断/防重/恢复备份、Codex Windows 二进制探测与 daemon 附着回落、Android 协议一致性）；
- 执行 Post-Round Delivery Routine 交付 Windows + Android `v0.12.0` 包，归档 `v0.12.0` 并激活 `v0.13.0`。
