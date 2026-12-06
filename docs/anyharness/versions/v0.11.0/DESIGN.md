# AnyHarness v0.11.0 技术架构设计（DESIGN · 彻底清仓、原生归位、体验修通与单进程宿主）

- **文档角色**：`v0.11.0` 瘦身架构、防阻塞数据流、暗坑防护设计与刚性红线
- **三轮定位边界**：本轮**不做**庞大的新连接器平台（留待 `v0.12.0` 薄注册表 + ACP + DSH/Codex 直连）与 Electron CDP 桥（留待 `v0.13.0`），专注把先占位的胖 Hub 剥离回 **5 项纯粹职责（门卫 / 总机 / 翻译官 / 缓冲站 / 闹钟）** 并修通所有现存半成品。
- **状态**：Archived · Read-Only（代码完工，双端打包顺延至 `v0.13.0` 后统一出包）
- **最近更新**：2026-12-05
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端；不擅自提交** | 所有变更仅保留在本地仓库，未获明确指示不执行 commit / push / release。 |
| **RL-2** | **删代码/删表前核清共享依赖，严禁误杀活跃功能** | 先迁出 `cli/src/claude/` 被复用的 3 个文件（`registerKillSessionHandler.ts`、`startHappyServer.ts`、`types.ts`）与清理 `globalSetup.ts` 桩；删表保留 `harness_projects`（`/api/projects`）、`access_devices`、`pairing_grants`、`sessions`、`messages`（控制面队列+旧存量）；卸载 Android FCM 保留本地通知与快捷审批工作器。 |
| **RL-3** | **主事件循环严禁同步重 IO 与无节制 Git 并发（防 Paseo 坑 #1）** | 单进程 `hapi host` 中原生大文件读取、`.zstd` 解压与跨目录搜索必须走异步 IO / Worker 池；Git 状态刷新并发上限 ≤ 2 且带 TTL 缓存；可执行程序 `PATH` 扫描必须缓存。 |
| **RL-4** | **原生存储严格只读，控制面队列绝不丢单** | 读取 Codex（`.jsonl`）、DSH（`.zstd` / `.dshw-usage.json`）、AGY（`transcript.jsonl` / `transcript_full.jsonl` / `conversation_summaries.db`）严格只读（SQLite 用 `readonly: true`）；待投递队列与 5h 定时续跑（`scheduledAt`）保持 SQLite 持久化。 |
| **RL-5** | **保持 Android 线协议与 `shared/fixtures/` 黄金夹具兼容** | 绝不手改或删除 `shared/fixtures/` 112 份黄金样本及必需的只读线协议解析字段，确保 `:core:protocol` / `:core:data` 全绿。 |
| **RL-6** | **消息 `localId`/`seq` 确定性与旧历史平滑回落（防坑 #3）** | 原生直读消息采用确定性 `localId`（`local:<flavor>:<nativeId>:<step>`）防止翻页闪跳重复；原生文件缺失时只读回落 Hub SQLite 旧存量 `messages`，不直接 `DROP TABLE messages`。 |
| **RL-7** | **单进程兼容独立子命令与崩溃隔离（防坑 #5）** | 新增 `hapi host` 作为桌面底座默认后端，保留 `hapi hub` / `hapi runner` 独立入口；`hapi host` 加顶层异常保护，原生 Agent 子进程独立存活，Host 自愈重启不强杀活跃任务。 |
| **RL-8** | **Windows 子进程统一收口零黑框** | 所有后端宿主、探测与工具子进程统一经 `cli/src/utils/safeSpawn.ts` 执行（`windowsHide: true`、`shell: false`）。 |
| **RL-9** | **标准交付收尾不留构建垃圾** | 发版严格执行 Post-Round Delivery Routine：同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 完整性快捷方式、清理中间产物并交付可点击 Android APK 路径。 |

---

## 2. 架构前后对比

```text
【重构前】5 层进程 + 26 张表 + 双份全量重存
Electron 桌面底座 ──┬──▶ Hub 子进程（26表，流式每帧写 messages + 3张搜索表 + 扫表重算 usage_events）
                    └──▶ Runner 子进程 ──▶ CLI Wrapper ──▶ 原生 Agent ──▶ 原生存储

【v0.11.0 重构后】3 层进程 + ≤14 张表 + 原生为唯一事实源 + 5 项纯粹薄网关职责
Electron 桌面底座 ──▶ 单一 hapi host 子进程（门卫 / 总机 / 翻译官 / 缓冲站 / 闹钟）
                        ├─ 控制面 SQLite（≤14表：配对 / 目录显隐 / 默认配置 / 待发与定时队列 / 旧存量只读回落）
                        ├─ LiveStreamBuffer（每活跃会话 500 条内存环形缓冲 + 落盘宽限期 + 预埋 AntiEchoCache）
                        ├─ 异步 IO / Worker 池（NativeTranscriptReader + NativeUsageReader + 限流 Git≤2）
                        └─ 机器级能力快照缓存（agy / codex / dsh 真实模型 + 思考档位 + 模式）
                              │
                              ▼
                    原生 Agent 子进程（独立存活）──▶ 原生存储（唯一事实源）
```

---

## 3. Stage 0 架构 · 全仓断舍离大清仓 {#arch-stage0}

### 3.1 `cli/src/` 共用工具迁移与 7 个废弃 Agent 删除
- **先迁出 3 个共用文件**：
  - `cli/src/claude/registerKillSessionHandler.ts` → `cli/src/agent/registerKillSessionHandler.ts`（更新 `runAgy.ts`、`runDsh.ts` 引用）；
  - `cli/src/claude/utils/startHappyServer.ts` → `cli/src/agent/startHappyServer.ts`（更新 `codex/utils/buildHapiMcpBridge.ts` 引用）；
  - `cli/src/claude/types.ts` → `cli/src/api/rawRecordTypes.ts`（更新 `api/types.ts`、`api/apiSession.ts`、`lib.ts` 引用）；
- **清理测试桩与活跃文件死 import**：移除 `cli/src/test/globalSetup.ts` / `setup.ts` 中的 `stubClaudePath`；清理 `cli/src/agent/agentAvailability.ts`、`cli/src/api/apiMachine.ts`、`cli/src/agent/permissionJson.test.ts` 中对 `claude/pi/cursor/copilot/grok/opencode` 的死引用；移除 `cli/src/ui/doctorInlineMedia.ts` 中的 Cursor 段；删除无调用的 `messageFormatterInk.ts` 与 `generateHookSettings.ts`。
- **删除 7 个目录及对应死命令/死模型探测**：`claude/`、`opencode/`、`pi/`、`cursor/`、`copilot/`、`kimi/`、`grok/` 与 `modules/common/{claude,pi,cursor,cursorAcp,copilot,grok,kimi}Models*.ts`。

### 3.2 `hub/src/` 死模块删除与 v37 → v38 迁移
- **删除**：`hub/src/cursor/`（2,045 行）、`hub/src/fcm/`、`hub/src/push-native/`、`store/fcmStore.ts`、`store/fcmDevices.ts`、`web/routes/devices.ts`、`web/routes/modelConnections.ts`、`sync/harnessTaskControl.ts`、`sync/harnessRestore.ts`、`sync/harnessConfiguration.ts` 及 `opencodeClear` / `pi` 等死分支；**保留仍在活跃热路径被 Codex MCP / `sessionHandlers` / `/health` 引用的 `hubSettings.ts`、`teams.ts`、`titleSuggestion.ts` 最小必要接口（不盲删）**；
- **瘦身**：`harnessStore.ts` 仅保留 `harness_projects` 读写；`web/routes/harness.ts` 仅保留 `/api/projects*`；
- **迁移 v38**：幂等 `DROP TABLE IF EXISTS` 10 张表（`session_scratchlist`、`push_subscriptions`、`fcm_devices`、`harness_tasks`、`harness_members`、`harness_configuration`、`harness_operations`、`harness_connections`、`harness_auth_sessions`、`harness_config_snapshots`）。

### 3.3 `android/` 卸载 Firebase/FCM 与 Pi 死接口
- `android/app/build.gradle.kts` 与 `libs.versions.toml` 移除 `firebase-messaging` 与 `google-services`；
- 删除 `HapiFirebaseMessagingService.kt`、`RegisterDeviceWorker.kt`、`AndroidManifest.xml` 中 Firebase 服务声明与 `AppGraph.kt` / `HapiWorkerFactory.kt` 重试接线；**完整保留** `NotificationChannels.kt`、`PushNotifications.kt`、`NotificationActionReceiver.kt`、`PermissionActionWorker.kt`、`SendMessageWorker.kt`；
- 清理 `HarnessApi.kt`、`HapiApi.kt`、`SessionCapabilityController.kt`、`ChatQueueController.kt` 中 0 调用的 Pi 多成员方法（保留 `getProjects` / `importProjects` / `patchProject`）。

---

## 4. Stage 1 架构 · 原生存储/Token 归位、模型/思考切换修通与多 Agent 筛选 {#arch-stage1}

### 4.1 `LiveStreamBuffer` 与写路径去双存
- 新建 `hub/src/sync/liveStreamBuffer.ts`：
  - 每活跃会话维护 500 条内存环形缓冲（单调 `seq`），提供 `append()`、`getAfterSeq()`（超界返回 `truncated: true`）、以及 **落盘确认宽限期**（`nativeSessionId` 未绑定或原生文件未出现/mtime 未刷新前保留缓冲，防坑 #3）；
  - 预埋 30s TTL `AntiEchoCache` 供 `v0.12.0` 桌面直连复用；
- 改造 `sessionHandlers.ts` & `messageService.ts`：
  - 主力 `native-first` 会话的过程 `agent` 输出与工具事件**只进 `LiveStreamBuffer` 并直推 SSE**，跳过 `store.messages.addMessage` 与 3 张搜索倒排表；
  - `deliveryPending`、`queueHeld`、`scheduledAt` 控制面消息仍落 SQLite `messages` 表；消费确认后按需清理临时行；
  - 设置页新增 `POST /api/storage/purge-legacy-messages` 一键清理旧版已落盘冗余过程消息（保留待发/定时队列）。

### 4.2 异步 `NativeTranscriptReader` 与双层搜索
- 改造 `localAgentSessions.ts`（改为异步 `fs.promises.readFile` + 异步 `zlib.zstdDecompress` / Worker，严守 `RL-3`）；
- 新建 `hub/src/sync/nativeTranscriptReader.ts`：
  - 按 `(flavor, nativeSessionId, fileMtimeMs)` 做短期 LRU 缓存（上限 20 会话 / TTL 60s）；
  - 统一确定性 `localId`（`local:<flavor>:<nativeId>:<step>`），合并未消费控制面队列；
  - **AGY 截断展开（防坑 #2）**：读取 `transcript.jsonl` 发现 `truncated_fields` 时保留截断标记，提供按需端点/参数读取对应行 `transcript_full.jsonl`；
  - 原生文件不存在时只读回落 Hub SQLite 旧存量 `messages`；
  - 废除 `localSessionSync.ts` 全量 `hydrate` 灌库，仅同步轻量会话元数据；
- 跨目录搜索 `GET /api/sessions/search` 改为双层：Layer 1 标题/摘要/目录毫秒返回；Layer 2 对近期活跃原生文件限时（≤ 1.5s）异步流式扫描，响应附带 `scannedScope` 提示。

### 4.3 原生 Token 计量直提（Schema v38 → v39）
- v39 迁移清理 `usage_events` 与 `usage_scan_state` 两张表（Hub SQLite 总表 ≤ **14 张**）；
- 重写 `hub/src/sync/usageService.ts`：基于 `(file, mtimeMs)` 增量内存缓存，异步只读提取：
  - **Codex**：`~/.codex/sessions/**/*.jsonl` 中的 `token_count` 与 `model_context_window`（已实测存在）；
  - **AGY**：`~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl` 中的 `PLANNER_RESPONSE`（已实测含 `model` / `input_tokens` / `cache_read_tokens` / `output_tokens` 及窗口字段）；
  - **DSH**：历史总用量、人民币余额（`lastBalance`）与今日花费（`todayUsage`）以 `~/.dsh/.dshw-usage.json` 为主（实测 `.zstd` 会话文件无 `usage` 字段），实时单轮细粒度用量与上下文窗口取自运行中 ACP 流式 `usage` 事件（[dshRemoteLauncher.ts:276](../../../../cli/src/dsh/dshRemoteLauncher.ts#L276)）；
- 更新 Android `ContextUsage.kt` 与 `UsageScreen.kt`：优先使用服务端透传的原生 `contextWindowTokens`（覆盖 Codex / AGY / DSH）；`UsageScreen.kt` 顶部新增 **DSH 真实账户余额（`¥`）与今日花费卡片**（当服务端返回 `dshBilling` 字段时展示），并标明「已聚合电脑原生 + 手机端真实用量」。
- 改造 Android `StorageScreen.kt` 与桌面 `settings.js`：移除上游 `db / wal / shm` SQLite 饼图，改展示「手机本地预览缓存 + 电脑旧版冗余历史缓存（配一键清理按钮，调 `POST /api/storage/purge-legacy-messages`）」。
- 聊天工具卡片与搜索结果提示：AGY 截断条目底部渲染「查看完整输出」按需拉取 `transcript_full.jsonl`；跨目录搜索结果底部渲染轻量 `scannedScope` 范围提示。

### 4.4 机器级能力快照、默认设置接线与多 Agent 多选筛选
- **机器级能力快照**：新增 `GET /api/capabilities/catalog`（启动异步预热 + 5min TTL + 手动刷新），缓存 `agy` / `codex` / `dsh` 真实模型清单、每模型思考档位与可用模式；`/sessions/:id/capabilities` 在会话休眠/无活跃进程时直接返回对应 `flavor` 的机器级快照；
- **修复 Android 禁用与硬编码**：
  - [SessionCapabilityController.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/SessionCapabilityController.kt#L525-L526)：移除 `detail?.active != true` 对 `dsh` 预配置的禁用锁（仅在 `detail.thinking` 或 `configOpPending` 时禁用），休眠态提示「已预选，下次发消息自动生效」；消除英文 `"Default"` / `"Accept Edits"` / `"Auto"` / `"Plan"` / `"· default"` 硬编码；确保 AGY 思考档位稳定展示；
  - 双端接通 `GET/PUT /api/agent-defaults`（Windows 底座 `agents.js` **移除旧 `#compat-toggle` / `#agent-compat-grid` 兼容区** 并在主力卡内联编辑默认模型/思考档位/模式；Android `NewSessionViewModel` / `QuickNewWindowSheet` 自动预填）；移除新建页残留 Worktree 表单、多机冗余 `RunnerSkewBanner.kt` 与 FCM 推送残留文案；
  - Android 设置诊断页接通 `GET /api/diagnostics`；
- **多 Agent 多选筛选（四处统一）**：
  - 数据模型统一为 `selectedFlavors: Set<String>`（空集 = 全部，支持单选与任意多选组合，持久化至本地偏好）；
  - **Android `WorkbenchTab.kt`**：将 `filter.flavor: String?` 升级为 `selectedFlavors: Set<String>`，修复选中「运行中/待审批/未读」时熄灭 Agent 胶囊高亮的 Bug；
  - **Android `DirectoriesTab.kt`**：顶部新增紧凑单行多选 Agent 筛选胶囊（仅展示含所选 Agent 的目录，展开后仅显示所选 Agent 窗口）；
  - **Android `CapsulePanel.kt`（灵动岛展开面板）**：新增一行极紧凑 Agent 快速筛选胶囊，方便单手速切；
  - **Windows 底座 `desktop/src/ui/pages/workspaces.js`**：顶部新增同风格多选 Agent 筛选胶囊，联动目录计数与窗口过滤。

---

## 5. Stage 2 架构 · 单进程宿主 `hapi host` 与防阻塞监管 {#arch-stage2}

- **统一入口 `cli/src/commands/host.ts`**：
  - 同进程启动 `startHubInstance()` + `startRunnerInstance()`，进程内直调 `updateWorkspaceRoots(roots)` 热更新目录；保留独立 `hapi hub` / `hapi runner` 兼容；
  - **防阻塞守卫（`RL-3`）**：抽离共享 `ConcurrencyLimiter(2)` 管控 Git 刷新与大文件解压；`discovery.cjs` / `agentLaunchCommand.ts` 缓存 `PATH` 解析结果（防 Paseo `#9191` 长 `PATH` 启动卡顿）；
  - **崩溃隔离（`RL-7`）**：顶层 `uncaughtException` / `unhandledRejection` 分类隔离并记入诊断日志；原生 Agent 子进程以 detached/独立进程存活，Host 优雅退出或崩溃自愈不强杀活跃 Agent。
- **底座单监管器 `desktop/src/runtime/host-supervisor.cjs` 与 `connect.js` 适配**：替代 `hub-supervisor.cjs` + `runner-supervisor.cjs` 双进程监管，仅拉起 1 个 `hapi host` 子进程，目录变更走热更新不中断连接；`desktop/src/ui/pages/connect.js` 将原 Hub + Runner 双状态卡合并为单一「后台服务」卡 + 目录窗口总览，`settings.js` 脱敏诊断包同步输出单进程与缓冲指标。

---

## 6. Stage 3 架构 · 全仓回归矩阵、v0.11.0 双端交付与归档 {#arch-stage3}

- 版本号提升至 `0.11.0`（`versionCode = 11`），执行全仓类型检查、单测、v37→v38→v39 迁移测试、非阻塞大文件压测、Android `:core:protocol` / `:core:data` / `:app` 单测与 `desktop --hidden-test`；
- 执行 Post-Round Delivery Routine 同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 完整性快捷方式、清理中间产物、交付 Android `v0.11.0` APK，归档 `v0.11.0` 并激活 `v0.12.0`。
