# AnyHarness v0.7.0 技术架构设计（DESIGN · 第一轮）

- **文档角色**：`v0.7.0`（三轮演进第 1 轮 · 地基解耦与可观测）技术架构与刚性红线
- **触发口令**：**「开始第一轮」**
- **状态**：Archived · 只读（`v0.7.0` 第一轮已完工并全仓回归归档）
- **最近更新**：2026-12-03
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端** | 仅在本地分支推进阶段提交，不配置或推送外部远端。 |
| **RL-2** | **零凭证读写与全端日志脱敏** | 严禁读取/拷贝 CLI 原始凭证文件内容；Desktop/Hub/CLI/Android 日志与一键诊断包必须正则脱敏 JWT、Bearer、`ahd.`/`ahp.`/`sk-` 等凭据。 |
| **RL-3** | **纯 SSE 实时事件流，零高频 HTTP 轮询** | 手机端前台与后台状态同步严格基于 SSE，严禁用周期 HTTP 轮询替代实时事件。 |
| **RL-4** | **设置归位清晰，禁止零散开关污染主界面** | 所有偏好、网络通道、电源策略、提醒与诊断配置统一归位至双端「设置中心」（见 `PRD#sec-1-settings-taxonomy`）；凡界面展示的开关必须真实绑定业务逻辑，严禁留置“假开关”。 |
| **RL-5** | **Manager 接口仅经独立本机回环监听暴露** | `POST /api/manager/auth`、`/api/pairing-grants`、`/api/access-devices/*` 迁至 Hub 独立的 `127.0.0.1` 管理监听端口（仅 Desktop 主控知晓），主监听口（局域网 / `tunwg` / `cloudflared` 转发目标）对上述路由一律返回 404。**严禁仅凭远端 IP 判断本机**：隧道客户端均从 `localhost` 回源，IP 校验对隧道流量无效。保留既有 `HAPI_MANAGER_TOKEN` 常量时间比对，并对鉴权类路由加失败限速。 |
| **RL-6** | **受控清仓零破坏** | 移除死孤岛模块时必须同步清理注册入口、路由、类型与死测，不得留悬空引用；严禁破坏 `shared/fixtures/` 静态样本及现役三主力 CLI（`agy`/`codex`/`dsh`）链路。 |
| **RL-7** | **明文 HTTP 严格限定 RFC1918 局域网** | 维持 `CleartextLanOnlyInterceptor` 约束，公网强制 HTTPS，仅局域网私有 IPv4 允许 HTTP。 |
| **RL-8** | **自由对话物理隔离，不越界放开全盘** | 无固定目录的自由对话须受限于专用隔离工作区（如 `~/.anyharness/scratch`），绝不放宽 `HAPI_WORKSPACE_ACCESS=scoped` 安全边界去开放全盘读写。 |
| **RL-9** | **严禁跨会话上下文灌注** | 同目录或自由对话下的多 Agent / 多窗口保持上下文严格隔离。 |
| **RL-10** | **保持跨包契约与 Android Conformance 同步** | 变更 `shared/src/*` 时同步更新 `android/core/protocol` 模型与全套 Golden Fixture 单测。 |
| **RL-11** | **代码扁平化与去生硬实现** | 拆解巨石模块与重构旧逻辑时，必须采用早返回（Guard Clauses）消除深层 `if/else` 嵌套；消灭手写生硬轮询/重复遍历，改为清晰数据管道或事件驱动；消灭跨文件硬编码 `flavor == "..."` 散落分叉（改用统一策略/能力驱动）；新拆函数保持单一职责与低圈复杂度。 |

---

## 2. Stage 0 架构 · 死孤岛清仓清单与边界 {#arch-stage0}

### 2.1 清仓对象与依赖解绑顺序
严格按「调用方 → 路由/注册表 → 实现模块 → 协议与残留配置」自顶向下清理，每步跑对应包类型检查与单测防误伤：
1. **内置语音转文字清退**：
   - Android：删除 `feature/chat/composer/{Dictation,MediaRecorderDictation}.kt`、`ChatComposer` 麦克风入口、`AndroidManifest.xml` 中多余 `RECORD_AUDIO` 权限（若无其他调用）、`HapiApi.transcribeVoice` 及测试；
   - Hub & Shared：删除 `hub/src/web/routes/voice.ts`、`hub/src/web/qwenProxyHandler.ts`、`hub/src/voiceSystemPromptParam.ts`、`/api/voice/gemini-ws` & `/api/voice/qwen-ws` 挂接、`shared/src/{voicePersonality,voicePickerCatalog,voicePromptLayers}.ts`。
2. **Scratchlist 后端与协议残余清退**：
   - 删除 `shared/src/scratchlistAttachments.ts`、`hub/src/scratchlistAttachments/*`、`hub/src/config/scratchlistAttachmentLimits.ts`、`hub/src/store/scratchlist*.ts`、`hub/src/web/routes/sessions.ts` 内 9 条路由与 `SyncEngine` 内 Scratchlist 方法；
   - 删除 Android `ScratchlistApi.kt`、`HapiApi` 7 个 Scratchlist 方法与未使用字符串 `chat_park_draft`。
3. **CLI 死写口、死资产与旧 Codex 死栈清退**：
   - 移除 `RPC_METHODS.WriteFile`（`handlers/files.ts`）、`RPC_METHODS.GetDirectoryTree`（`handlers/directories.ts`）、`RPC_METHODS.Difftastic`（`modules/difftastic/*`、`handlers/difftastic.ts` 及 `embeddedAssets.bun.ts` 内 difftastic 打包逻辑）；
   - 移除 0 生产调用的旧版 Codex 栈（`codexRemoteLauncher.ts`、`codexLocalLauncher.ts`、`codexLocal.ts`、`session.ts`、`utils/diffProcessor.ts`、`utils/permissionHandler.ts`）与 `agent/AgentRegistry.ts`、`agent/runners/runAgentSession.ts`（注意确认无任何现役 `codex/shared/` 类型依赖，若存在共享类型先抽离至 `codex/shared/` 再删旧文件）。
4. **Hub 去 Web 化残留孤岛清退**：
   - 移除 Web Push VAPID（`hub/src/push/*`、`vapidKeys.ts`、`routes/push.ts`）、iOS APNs（`hub/src/push-ios/*`）、`Telegram`（`hub/src/telegram/*`、`telegramInitData.ts`）、`ServerChan`（`hub/src/serverchan/*`）、`WorkGraph`（`routes/workGraph.ts`、`store/workGraph*.ts`、`sync/workGraphNotifyIngest.ts`）、以及已淘汰的单 flavor 同步路由（`routes/codexDesktop.ts`、`routes/piSessions.ts`、`routes/opencodeSessions.ts`）；清理 `startHub.ts` 无关初始化。
   - **保留底线**：保留 `shared/fixtures/` 与 Android `:core:protocol` 所需基础 Wire 类型兼容字段，不破坏已有 SQLite 表读取兼容性（旧表可静默保留不读写，避免升级报错）。

### 2.2 清仓兼容性守则（经代码核实的具体约束）
- **Scratchlist SSE Golden Fixture**：`shared/fixtures/sse/scratchlist-updated-at-trigger-only.json` 仍被 Android conformance 用例解码。移除 Scratchlist 后，`SessionPatch` 解析须对 `scratchlistUpdatedAt` 字段保持宽容忽略；该 fixture 与对应断言按 AGENTS 规则同步改为「未知字段被忽略」语义，不得直接删 fixture 而不更新用例。
- **原生推送保留**：`shared/fixtures/push/envelope-v1.json`、`hub/src/fcm/`、`hub/src/push-native/` 与 Android `fcm/` 属 Android 原生推送链路，**本轮不移除**（仅移除 Web Push VAPID 的 `hub/src/push/` 与 iOS APNs 的 `hub/src/push-ios/`，并同步清理 `hub/src/notifications/inputRequestChannels.test.ts` 中对二者的引用）。是否以 `v0.9.0` 纯本地 SSE 提醒取代 FCM，留待 `v0.9.0` 评估。
- **能力字段宽容**：`GET /health` 移除 `capabilities.workGraph` 后，Android `ApiResponses.kt` 中对应字段须为可选/默认值，旧 Hub 与新客户端互不报错。
- **历史消息渲染保留**：删除 CLI 旧版 `DiffProcessor` 后，Android `ToolBodies.kt` 对 `CodexDiff` 的渲染分支保留，以兼容历史会话中已持久化的 `CodexDiff` 消息。
- **语音清退连带项**：同步删除 `AndroidManifest.xml` 中 `RECORD_AUDIO` 权限与 `android.hardware.microphone` feature 声明、`ComposerGlyphs.kt` 麦克风图标及 `ChatComposer.kt` 中全部听写状态/入口，并清理相关字符串资源。
- **Telegram / ServerChan 定性**：二者在 `hub/src/startHub.ts` 中仍有挂接，但 Desktop 以 `TELEGRAM_NOTIFICATION=false` / `SERVERCHAN_NOTIFICATION=false` 硬关闭且无任何 AnyHarness 配置入口，属「已挂接但不可达」而非 0 引用；移除时须同步清理 `startHub.ts` 初始化与 `desktop/src/config.cjs` 中对应环境变量。

---

## 3. Stage 1 架构 · 巨石拆解与共享数据层统一 {#arch-stage1}

### 3.1 Hub `SyncEngine` 领域拆分
- 在 `hub/src/sync/` 下拆出：
  - `sessionLifecycleService.ts`：统一承接 resume / reopen / archive / handoff / local-resume 目标解析，消除深层条件嵌套；
  - `conversationHistoryService.ts`：承接 fork / rewind / 消息清理等历史结构操作；
- `SyncEngine` 收敛为事件编排与核心缓存协调层，直接委托上述子服务。

### 3.2 CLI `runner/run.ts` 职责拆分
- 在 `cli/src/runner/` 下拆出：
  - `runnerStateStore.ts`：封装 `runner.state.json` 读写、心跳落盘与陈旧 PID 清理；
  - `sessionProcessManager.ts`：封装 `spawnSessionOnce`、`stopSession` 与 webhook 状态追踪；
  - `runnerVersionHandoff.ts`：封装版本变更检测与平滑交接；
- `run.ts` 仅保留清晰的启动编排与信号退出主干。

### 3.3 Android `ChatViewModel` 与 Diff 数据层收口
- 在 `android/app/.../feature/chat/` 下拆出三个纯状态/业务控制器（共享 `CoroutineScope` 与必要依赖，不持有 Compose UI 引用）：
  - `SessionCapabilityController.kt`：统一管理模型、Effort、执行/协作模式、权限模式与扩展只读态（为 `v0.8.0` 单源能力目录做好接口槽位）；
  - `ChatComposerController.kt`：统一管理输入草稿、引用草稿、附件状态与 `@`/`/` 联想；
  - `ChatQueueController.kt`：统一管理发送、排队、插队（Steer）、重试与定时续跑预约。
- `feature/diff/SessionDiffModels.kt` 与 `SessionDiffPanel.kt` 改为消费统一 `FilesGateway` + `FilePreviewCache`，移除重复的 `gitStatus + numstat` 组合拉取代码；在 `Navigation.kt` 移除不可达的旧 `SettingsHubScreen` / `SettingsScreen` 死路由。

---

## 4. Stage 2 架构 · 四端可观测、电脑防休眠与设置修复 {#arch-stage2}

### 4.1 统一诊断指标与结构化日志协议
- **Hub `DiagnosticsRegistry`**（`hub/src/diagnostics/diagnosticsRegistry.ts`）：
  - 轻量内存计数器 + 固定滑窗延迟采样（零外部依赖）：记录 `sse.activeConnections`、`sse.resumeOk`、`sse.resumeGap`、`sse.backpressureDrops`（在 `SSEManager` 4096/8MiB 掐断处记录日志并自增计数）、`rpc.total` / `rpc.errors` / `rpc.timeouts` / `rpc.recentP95Ms`、`process.uptimeSec`、`process.rssBytes`；
  - 新增 `GET /api/diagnostics` 返回聚合快照（含各在线机器最新 `MachineHealth`）。
- **CLI `logger.ts` 修复**：
  - 修复 `debugLargeJson()` 缺失 `return`；增加单文件上限（如 10 MiB）与保留最近 5 份的同步轮转；输出前统一经脱敏函数过滤敏感字段；删除失效远端 POST 分支。
- **Desktop 结构化环形日志 + 自愈 + 防休眠**：
  - `desktop/src/runtime/log-ring.cjs`：1000 条结构化环形缓冲区 `{ id, ts, source, agent?, level, text }`，入队前统一经 `redactLogLine` 脱敏，经节流 IPC `log-batch`（150ms）送渲染层；
  - `desktop/src/runtime/power-guard.cjs`：封装 Electron `powerSaveBlocker`（当 `activeSessions > 0 && config.preventSleep !== false` 时持有 `prevent-app-suspension`，否则立即释放）与 `powerMonitor.on('resume')` 回调（自动刷新 `LanIngress`、触发 `HealthMonitor.probeAll()` 与 Hub/Runner 存活检查）；
  - `hub-supervisor.cjs` / `runner-supervisor.cjs` 补充非主动停止时的指数退避自动拉起（`[2s, 5s, 15s, 30s]`，上限 5 次防死循环）；
  - `desktop/src/health/health-monitor.cjs` 补充 30s 受控周期轻探测（停服即销毁）与 RTT/断连统计；
  - `desktop/src/main/ipc.cjs` & `main.cjs`：开机自启传入 `--hidden` 并在窗口创建时识别 `--hidden` 静默缩至托盘；`discovery.cjs` 补充 Windows 常见 `dsh` 探测并去除硬编码开发机路径；
  - `hub/src/store/accessDeviceStore.ts`：SQLite 迁移新增 `device_model`、`last_used_at` 字段及 `PATCH /api/access-devices/:id` 重命名；`SSEManager` 记录连接关联 `deviceId` 供在线态计算；`hub/src/web/server.ts` 将 Manager 路由迁至独立 `127.0.0.1` 管理监听（端口经环境变量下发给 Desktop 主控，`desktop/src/runtime/hub-client.cjs` 改走该端口），主监听口不再挂载 Manager 路由，并为 `/api/auth`、`/api/manager/auth` 增加失败限速（`RL-5`）。
- **Android 端设置接通与崩溃日志**：
  - 新增 `AppDiagnosticsLog`（200 条内存 + 本地轻量崩溃文件记录，自动脱敏），在 `UnifiedSettingsTab` 提供一键复制脱敏诊断；
  - 在 `UnifiedSettingsTab` 消费 `HubSession.endpointRouter.state` 与 `MachineStore` 主机健康，提供 `NetworkDiagnosticsSheet`（并发测速 LAN 与 Public，展示 RTT/评级/错误建议，支持一键重选通道）；
  - 将 `HarnessPrefs.islandEnabled` 接入 `TaskWatchService` 与首页/聊天灵动岛入口；将 `HarnessPrefs.codeWrapEnabled` 接入 `CodeBlock.kt` 与 `CliOutputBlockView.kt`；使用 `LifecycleEventEffect(Lifecycle.Event.ON_RESUME)` 实时刷新 `Settings.canDrawOverlays`。

---

## 5. Stage 3 架构 · 目录归属修正与「自由对话」地基 {#arch-stage3}

### 5.1 目录一致性修正
- `desktop/src/controller.cjs`：`setWorkspaceVisibility(targetPath, false)` 时查找并调用 Hub `PATCH /api/projects/:id { visibility: 'removed' }`，重新开启时恢复 `'visible'` 或重新 import。
- `android/app/.../feature/home/DirectoriesTab.kt` & `TaskStatusLabel.kt`：改为与 Hub 一致的最长前缀唯一归属函数（纯函数，附单元测试），修复 `/` 根路径与空路径 `""` 边界处理。

### 5.2 「自由对话 / 无固定目录」体系设计
- **受控自由工作区路径**：Desktop 默认维护 `<desktopHome>/scratch`（或 `~/.anyharness/scratch`）作为受控自由对话目录，在 Runner `--workspace-root` 中自动白名单化但标记 `kind: 'scratch'`，不混入普通项目目录卡片。
- **无 `workspace_uris` 的 AGY 本地会话承接**：
  - `cli/src/modules/common/localAgentSessions.ts`、`apiMachine.ts`、`hub/src/sync/localSessionSync.ts` 对无 `cwd`/`workspace_uris` 的 AGY 本地会话不再静默丢弃，而是标记为 `workspaceKind: 'scratch'`（`cwd` 映射至受控自由目录或空目录标记，允许只读同步与受控续接）。
- **双端统一 UI 分组**：
  - Desktop `workspaces.js` 与 Android `DirectoriesTab.kt` 固定在项目目录列表底部/顶部（存在会话时）呈现独立 **「自由对话 / 未归类」** 分组；
  - Android `QuickNewWindowSheet.kt` 增加「自由对话（不绑定项目目录）」快捷选项，创建时自动指向该主机受控 `scratch` 路径（满足 `RL-8` 隔离边界）。
