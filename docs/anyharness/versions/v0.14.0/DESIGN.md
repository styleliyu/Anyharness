# AnyHarness v0.14.0 技术架构设计（DESIGN · 全链路稳态加固、干净双向同步与秒级热更新）

- **文档角色**：`v0.14.0` 全链路稳态、单一事实源同步、受控远程自救与增量热更新架构设计
- **状态**：已发布并归档（Read-Only）
- **最近更新**：2026-12-06
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端；不擅自提交** | 所有变更仅保留在本地仓库，未获明确指示不执行 `git commit` / `push` / release。 |
| **RL-2** | **桌面会话身份不可变（Session Identity Pinning）** | 凡 `sessionOrigin === 'desktop'`（或原生文件路径位于 `.gemini/antigravity`），严禁在 CDP 不可达时静默降级 `agy.exe` 覆写 `agySessionId`。 |
| **RL-3** | **严格单一事实源（零双存、零 DOM 增量拼接）** | 原生磁盘文件（AGY `transcript.jsonl`、DSH `.v4.jsonl.zstd`、Codex rollout jsonl）为持久化历史唯一事实源；CDP 流仅推 `live: true` 内存全量快照覆盖，严禁写入 `live: false` 到 Hub SQLite，严禁 `prev + delta` 拼接。 |
| **RL-4** | **CDP 回环隔离 & 零后台自动强杀** | 继承 `v0.13.0`：CDP 死锁 `127.0.0.1`、默认 `9333`（严禁 `9222`）、严格校验 `/json/version` Electron 宿主。后台巡检发现 `port=0` 仅告警不杀进程；远程重挂 `9333` 必须由用户显式点击 + 二次确认触发，优先温和关闭（`CloseMainWindow` / 非强制退出），且发现活跃生成时阻止无保护重启。 |
| **RL-5** | **OTA 明文 HTTP 仅限私有局域网 + 强制双校验** | Android `AppUpdatePanel` 放开明文 HTTP 严格限定 `HubUrls.isPrivateIpv4(host)`，公网强制 HTTPS；落盘前必须校验 `size`、`sha256` 与 `signers(apk) == signers(current)`，严格拒绝版本降级（`code(apk) < code(current)`）。 |
| **RL-6** | **命名空间隔离与契约兼容** | 新增表 `deleted_local_sessions`（Schema `v39 → v40`）及所有维护接口严格按 `namespace` 隔离；不破坏版本化 stale-update 拒绝机制，不手改 `shared/fixtures/` 静态样本。 |
| **RL-7** | **热更新原子替换与失败自回滚** | Windows 替换 `resources/backend/hapi.exe` 必须先优雅停服、备份 `.bak`、写入 `.tmp` 后原子重命名；启动验活失败自动回滚 `.bak`，绝不触碰用户 `desktop.json` 与 `hapi.db`。 |
| **RL-8** | **真实冒烟零残留 & 标准交付收尾** | 真实环境联调创建的临时会话与测试文件必须在交付前彻底删除；发版严格执行 `AGENTS.md` Post-Round Delivery Routine 清理中间构建产物并输出可点击 APK 路径。 |

---

## 2. Stage 0 架构 · 双通道网络稳态、SSE 心跳与发信幂等 {#arch-stage0}

- **Android `EndpointRouter`（[EndpointRouter.kt](../../../../android/core/data/src/main/kotlin/app/hapi/data/net/EndpointRouter.kt)）**：
  - 将 `defaultProbe()` 改为复用模块级共享 `OkHttpClient` 单例（按调用 `newBuilder().connectTimeout/readTimeout/callTimeout` 派生，共享 `ConnectionPool` 与 `Dispatcher`，避免每次探测冷建 TLS 与线程池）；
  - 新增 `startLanUpgradeLoop(scope, isWifiProvider)`（仅在 `lanUrl != null`、`isWifi == true` 且当前 `state.channel == PUBLIC` 时运行）：初始间隔 `30s`，连续未命中逐级退避至 `60s` → `120s`；一旦 `lanUrl/health` 成功且 `state.channel` 仍为 `PUBLIC`，增加 `2` 次快速确认或最小驻留防抖（`≥15s`）避免边缘 Wi-Fi 乒乓抖动，确认后调用 `applyRoute(..., EndpointChannel.LAN)` 触发 `onRouteSwitched`。
- **Android `SseEngine`（[SseEngine.kt](../../../../android/core/data/src/main/kotlin/app/hapi/data/sse/SseEngine.kt)）**：
  - 提供 `requestReconnectAll()`（或在 `HubGraph` 将 `EndpointRouter.onRouteSwitched` 绑定至活跃订阅）：切换至 `LAN` 时递增 `reconnectRevision` 平滑断开旧 `PUBLIC` 流并用保留的 per-key `cursors[key]` 发起重连，利用 Hub 现有 256 条 / 2MB 回放环实现 `resume: ok` 零丢帧无缝升舱。
- **Hub SSE 心跳（[sseManager.ts](../../../../hub/src/sse/sseManager.ts)）**：
  - 构造参数默认值由 `heartbeatMs = 30_000` 调整为 `20_000`（并允许环境变量覆写以利测试）。
- **发信原子唤醒与 `localId` 幂等（[messages.ts](../../../../hub/src/web/routes/messages.ts) + `SyncEngine` + `ChatQueueController.kt`）**：
  - 修复 `messages.ts` L203–L226：若 `engine.resumeSession` 返回 `resumed.sessionId`，后续 `engine.sendMessage` 改用 `const targetSessionId = resumed.sessionId` 并在响应中返回 `{ ok: true, sessionId: targetSessionId, deduplicated?: boolean }`；
  - `SyncEngine.resumeSession` 按 `${namespace}:${sessionId}` 加 `inFlightResumes: Map<string, Promise<...>>` single-flight 并发锁；
  - `SyncEngine.sendMessage` 在已存在同 `sessionId + localId` 的排队/活跃/已投递记录时直接返回幂等成功（`deduplicated: true`），不重复入队或下发 CLI；
  - Android `ChatQueueController.kt` 面对休眠会话发信直接调用 `POST /sessions/:id/messages`（复用 Hub 原子唤醒），省去前置 `/resume` 往返，并在响应携带新 `sessionId` 时平滑更新当前会话绑定。
- **桌面端公网绕行与回环探测（[health-monitor.cjs](../../../../desktop/src/health/health-monitor.cjs) + `endpoint-probe.cjs`）**：
  - 对 `127.0.0.1` / `localhost` / 私有局域网探测确保不走系统代理；
  - 当公网探针 `ok === true && latencyMs > 800`（且连续 2 次确认）时，在 `diagnostics()` 的网络项 `hint` 附加建议：「公网延迟偏高（`Xms`），若电脑开启了代理 / TUN，请将 `cloudflared.exe` 加入直连（Direct）规则以避免绕行海外节点」。

---

## 3. Stage 1 架构 · 三大 Agent 连接器防呆、宿主温控与远程自救 {#arch-stage1}

- **AGY 身份锁与 CDP 强化**：
  - **`cli/src/agy/headless/agyHeadlessDriver.ts`**：
    - 判定 `isDesktopPinnedSession(metadata)`（`sessionOrigin === 'desktop'` 或原生路径位于 `.gemini/antigravity` 且非 `antigravity-cli`）；
    - 当 `isDesktopPinnedSession === true` 且 `AgyCdpBridge` 连接 `127.0.0.1:<port>` 失败时，**禁止**调用 `agy.exe` 创建新 UUID 或修改 `metadata.agySessionId`；抛出结构化错误 `AGY_DESKTOP_BRIDGE_OFFLINE`（`details: { port, processRunning, reason }`），由 Hub [messages.ts](../../../../hub/src/web/routes/messages.ts) 映射为 `HTTP 409` JSON 透传至 Android；
    - 仅当 `sessionOrigin !== 'desktop'`（纯 CLI 会话）或用户显式新建 CLI 副本时，才允许走 `agy.exe`。
  - **`cli/src/transports/cdp/cdpClient.ts` & `electronCdpTransport.ts`**：
    - WebSocket 意外 `close` 时执行指数退避重连（`300ms → 1s → 3s`，上限 3 次并重查 `/json/list` 重新绑定 page target）；
    - 修复软拒绝检测正则为 `/\b(?:run_command|edit_file|write_file|delete_file)\s+(?:was\s+)?auto-denied\b/i`；
    - 新增 `createConversation({ projectId? })`：点击 `[data-testid="new-conversation-button"]`（`href="/"`）或项目内 `a[aria-label="项目内新建对话"]`，注入首条消息后轮询 `window.location.pathname` 提取 `/c/<uuid>` 并回写会话绑定。
  - **远程一键重挂 `9333` 端口（[antigravityBridge.cjs](../../../../desktop/src/services/antigravityBridge.cjs) + Desktop Manager/IPC + Hub Route）**：
    - `HealthMonitor.runHeartbeatTick` 附加轻量 `probeAntigravityCdpPort(port)`（400ms 超时），把 `{ ready, port, processRunning, portLost }` 写入诊断状态（**绝不自动杀进程**）；
    - 桌面配置新增 `allowRemoteAgyBridgeRelaunch`（布尔，默认 `true`，可在桌面设置关闭）；
    - 新增受控维护流程 `relaunchAntigravityWithBridge({ port = 9333, forceHungTray = false, confirmed = true })`：
      1. 校验 `confirmed === true`、`allowRemoteAgyBridgeRelaunch === true` 及端口合法性（禁 `9222`）；
      2. 若当前有正在流式生成的 AGY 桌面会话且未传覆盖标志，返回 `409 { code: 'agy_turn_active' }`；
      3. 若 `Antigravity.exe` 正在运行，先执行**温和关闭**（`taskkill.exe /IM Antigravity.exe` 无 `/F`，触发 `WM_CLOSE`，轮询等待 `≤ 6000ms`）；
      4. 若 6s 后仍残留（如卡死托盘进程）且 `forceHungTray !== true`，返回 `{ ok: false, code: 'graceful_exit_timeout', requiresForceConfirm: true }` 交由用户二次确认；仅当 `forceHungTray === true` 时才加 `/F /T` 清理；
      5. 调用 `launchAntigravityWithBridge` 带 `--remote-debugging-port=<port> --remote-debugging-address=127.0.0.1`（可选 `--disable-renderer-backgrounding`）启动，轮询 `/json/version`（`≤ 8000ms`）确认 Electron 宿主就绪后返回结果；
    - 手机端经已鉴权 Hub 路由 `POST /api/machines/:machineId/agy-bridge/relaunch`（严格校验 `namespace` 与 Machine 归属）转发至本机 Desktop Manager 回环端点（`HAPI_MANAGER_PORT` + `HAPI_MANAGER_TOKEN`）执行，不暴露未鉴权外网口。
- **DSH ACP 抗噪与回合间续接**：
  - **`cli/src/agent/backends/acp/AcpStdioTransport.ts`**：增加 `initialized: boolean` 状态位；在 `initialize` 响应到达前，若 stdout 单行非 `{` 开头或 `JSON.parse` 失败，降级为 `logger.debug('[ACP] Ignored pre-init banner line', ...)` 而非抛出解析错误（保留上限如 20 行防止死循环垃圾输出）；
  - **`cli/src/dsh/dshRemoteLauncher.ts`**：监听子进程 `exit` / `close`，标记 `transportState = 'exited'`（若正处于活跃回合则立即向手机发 `error` 事件）；下一回合发送消息前若 `transportState !== 'ready'`，自动重建 `AcpStdioTransport` + `initialize` + `session/load(dshSessionId)` 续接原对话。
- **Codex App-Server 断连对账**：
  - **`cli/src/codex/codexAppServerClient.ts` & 上层 Turn Driver**：捕获带 `INDETERMINATE_SYMBOL` 的传输异常后，在重连成功时先执行 `thread/read({ threadId })`，比对最新 user turn 文本/ID 与待确认消息：已存在则转为订阅当前 turn 流，不存在则标记可安全重试/自动补发一次（防重复执行）。
- **宿主 RPC 假死探针与闲置 Runner 温控**：
  - Hub 投递会话 RPC 超时或命中 Socket 假死时，立即执行轻量 `ping`（`1500ms`）；连续无响应则将旧会话标记 `active = false`、清理僵尸句柄，供 `messages.ts` 原子重拉起；
  - Runner 侧增加可配置 `HAPI_RUNNER_IDLE_SLEEP_MS`（默认 `30 * 60 * 1000`，`0` 为禁用）：对无活跃回合、无待审批项且无前端活跃流占用的 CLI 包装子进程执行优雅关闭，保留 Hub 休眠元数据以便按需秒级唤醒。

---

## 4. Stage 2 架构 · 单一事实源双向同步、删除墓碑与 DSH 全窗口补齐 {#arch-stage2}

- **AGY 零双存与 `transcript.jsonl` 增量监听**：
  - **`cli/src/connectors/agy/cdpSelectors.ts` & `electronCdpTransport.ts` & `agyCdpBridge.ts`**：
    - `MutationObserver` 根容器严格锁定 `[data-testid="conversation-view"]`；
    - 在 DOM 提取脚本中克隆目标 `[data-testid="agent-response"]` 节点后移除 `.sr-only`、`[data-testid="worked-for-collapsible"]`、`[data-testid="tool-group-collapsible"]` 及纯计时标签（`/^正在思考\s*\d+s$/`），输出规范化全量文本；
    - 发出 `mode: 'replace', live: true` 临时预览事件至 `LiveStreamBuffer`（**彻底移除** `prev + delta` 拼接与 `live: false` 落盘路径）；
    - 新增轻量 `AgyTranscriptWatcher`（基于 `fs.watch` + 500ms 轮询兜底，按文件 byte offset 增量读取 `~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`），解析新增的 `PLANNER_RESPONSE`（完整 Markdown）与 `UPDATE_STEPS`（步骤列表），通过 `SyncEngine` 广播给在线 SSE 客户端并清除对应的临时 `live: true` 预览。
- **统一系统提示词净化器**：
  - 抽取共用纯函数模块（供 [nativeTranscriptReader.ts](../../../../hub/src/sync/nativeTranscriptReader.ts) 与 [localAgentSessions.ts](../../../../cli/src/modules/common/localAgentSessions.ts) 复用）：
    - `sanitizeAgyUserText(raw)`：解包 `<USER_REQUEST>...</USER_REQUEST>`，剥离 `<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>`、`<USER_SETTINGS_CHANGE>...</USER_SETTINGS_CHANGE>`，移除临时附件 `@...\Temp\hapi-blobs\...` 原始路径前缀（保留文件名提示或交由附件元数据展示）；
    - `isDshSystemInjectedUserMessage(raw)`：过滤以 `Current runtime context. This snapshot supersedes` 开头或包裹 `<system-reminder>` / `<available_skills>` 的系统注入消息。
- **删除墓碑表（Schema `v39 → v40`）**：
  - **[hub/src/store/index.ts](../../../../hub/src/store/index.ts)**：`SCHEMA_VERSION` `39 → 40`，`REQUIRED_TABLES`（14 → 15）新增 `deleted_local_sessions`：
    ```sql
    CREATE TABLE IF NOT EXISTS deleted_local_sessions (
        namespace TEXT NOT NULL,
        flavor TEXT NOT NULL,
        native_session_id TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        native_modified_at INTEGER NOT NULL,
        last_user_message_hash TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (namespace, flavor, native_session_id)
    );
    ```
  - 删除会话（`deleteSession`）时若存在 `agySessionId` / `codexSessionId` / `dshSessionId`，在同事务内 `INSERT OR REPLACE` 写入墓碑；
  - **[localSessionSync.ts](../../../../hub/src/sync/localSessionSync.ts)**：扫描 `response.sessions` 时查询墓碑映射：
    - 若命中墓碑且 `!(local.modifiedAt > tombstone.nativeModifiedAt + 60_000 && hash(local.lastUserMessage) !== tombstone.lastUserMessageHash && local.lastUserMessage)` → 直接跳过（`skipped += 1`）；
    - 若检测到电脑端确实产生了**新用户消息** → 删除旧墓碑并允许重新同步，避免误藏用户正在续聊的窗口。
- **DSH 全窗口与工作区发现**：
  - **[localAgentSessions.ts](../../../../cli/src/modules/common/localAgentSessions.ts)**：合并读取 `storages/session_projcache/sessions/*.json` + `storages/session_projcache.json`，缺失 `cwd` 时流式解压 `.v4.jsonl.zstd` 头部提取 `cwd`（带 mtime 缓存避免重复解压）；
  - **`desktop/src/services/discovery.cjs` / `projects.cjs` / `workspace-service.cjs`**：自动读取 `~/.dsh/storages/workspace.json`，将其中的合法本地目录纳入发现候选（涵盖 `.codex` 等用户已在 DSH GUI 打开的目录）。

---

## 5. Stage 3 架构 · 秒级热更新双端闭环与手机端 UX 收口 {#arch-stage3}

- **电脑端增量热更新（`desktop/scripts/hot-sync.ts` + Desktop IPC）**：
  - 支持参数：`--target <dir>`（默认 `D:\Tools\AnyHarnessDesktop`）、`--backend`（仅编译并替换 `resources/backend/hapi.exe`）、`--ui`（使用 `@electron/asar` 重打 `resources/app.asar`）、`--apk`（同步 `android/app/build/outputs/apk/debug/app-debug.apk` 并重写 `resources/updates/manifest.json`）、`--all`；
  - 锁文件安全替换流程（`RL-7`）：若目标 `AnyHarness.exe` 正在运行，向本机 Manager 端点发起 `POST /manager/hot-swap-backend`（或在脚本侧暂存至 `<home>/staging/` 由 Desktop 按钮执行）：
    1. 校验暂存 `hapi.exe` 存在且 `sha256` 匹配；
    2. `hostSupervisor.stop()` 释放 `hapi.exe` 文件锁；
    3. `hapi.exe → hapi.exe.bak`，`staging/hapi.exe → hapi.exe.tmp → hapi.exe`；
    4. `hostSupervisor.start()` 并等待 `/health` 通过（≤15s）；若失败，立即停止进程并还原 `hapi.exe.bak` 后重启报错；
    5. `resources/updates/{android.apk,manifest.json}` 无进程常驻锁，先写 `.tmp` 再原子 `rename` 替换，Hub 路由 `Cache-Control: no-store` 即刻生效。
- **Hub 更新清单（[updates.ts](../../../../hub/src/web/routes/updates.ts) + [prepare-resources.ts](../../../../desktop/scripts/prepare-resources.ts)）**：
  - 保持 `updateProtocol: 1` 与既有字段不变，向 `Manifest` Zod `.strict()` schema 增加可选字段：
    - `builtAt: z.string().datetime().optional()`
    - `notes: z.string().max(500).optional()`
- **Android 应用内一键更新（[AppUpdatePanel.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/update/AppUpdatePanel.kt)）**：
  - `origin()` 允许 `https://` 或 `http://`（仅当 `HubUrls.isPrivateIpv4(uri.host)` 为真，`RL-5`）；默认接收 `EndpointRouter.currentBaseUrl()` 优先走局域网；
  - 新增 `installedApkSha256(context)`：异步在 `Dispatchers.IO` 读取 `context.applicationInfo.sourceDir` 计算 SHA-256，并以 `PackageInfo.lastUpdateTime` 为键缓存至 `SharedPreferences`；
  - 判新规则：`update.code > currentCode || (update.code == currentCode && update.sha != currentSha256)`；严格拦截 `apk.code < currentCode`（降级）与 `signers(apk) != signers(current)`（签名不一致）；
  - `download()` 新增 `onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit` 回调并支持协程取消中断流。
- **Android 聊天与设置 UX 收口**：
  - **`blocks/` 新增 `StepProgressCard.kt`**：消费 AGY `update_steps` 结构化载荷，渲染折叠/展开态步骤进度条（已完成 ✓ / 进行中 ● / 待处理 ○）；
  - **模型名同步与格式化**：AGY 从 `[data-testid="model-selector-trigger"]`（`data-model-label` / 文本）与原生库提取当前模型写入 `session.metadata.model`；Android 新增 `ModelLabelFormatter` 将 DSH `["deepseek-official","deepseek-v4-pro"]` → `DeepSeek-V4-Pro`、`["deepseek-official","deepseek-flash"]` → `DeepSeek-V4.1-Flash`；
  - **新建窗口筛选预选**：工作台 / 工作目录 FAB 传入当前单一激活 `flavorFilter` 至新建窗口弹窗，默认选中对应 Agent；
  - **[UnifiedSettingsTab.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/settings/UnifiedSettingsTab.kt)**：将 `02 · 灵动岛与保活`、`03 · 提醒与通知`、`04 · 外观与排版` 重构为紧凑 `SettingsSummaryRow`（显示关键摘要，如「智能按需 · 悬浮窗关」「温和横幅无声」「宣纸暖白」），点击打开二级 `ModalBottomSheet` / 子页面；
  - **远程自救卡片**：`ChatScreen.kt` / `ChatQueueController.kt` 识别 `AGY_DESKTOP_BRIDGE_OFFLINE` 后展示状态卡，提供「在电脑上重挂调试端口（9333）」按钮 → 弹出确认框 → 调用 `/api/machines/:id/agy-bridge/relaunch` → 若返回 `requiresForceConfirm` 再次询问是否清理卡死托盘残留 → 成功后自动提示可重发原草稿（草稿全程不丢失）。

---

## 6. Stage 4 架构 · 真实场景验活、`v0.14.0` 发版与归档 {#arch-stage4}

- 统一版本号至 `0.14.0`（`desktop/package.json`、`cli/package.json`、`hub/package.json`、`shared/package.json`、`android/app/build.gradle.kts` `versionCode = 14` / `versionName = "0.14.0"`）；
- 针对性契约单测 + 真实双端/三 Agent 端到端冒烟（并自动清零测试临时会话）；
- 执行 `AGENTS.md` Post-Round Delivery Routine：同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 完整性快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`、清理 `desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`.blockmap` 等中间产物、交付可点击 APK 路径并归档 `v0.14.0` 三件套。
