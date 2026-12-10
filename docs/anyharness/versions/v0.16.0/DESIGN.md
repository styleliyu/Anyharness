# AnyHarness v0.16.0 架构设计与技术红线（DESIGN）

- **文档角色**：`v0.16.0` 工程红线、精确根因定位与模块拆解蓝图（按 Stage 切片读取）
- **基线版本**：`v0.15.1`（`main @ b5e24c98`）
- **最近更新**：2026-12-09
- **归档状态**：Read-Only。验收结果见 [EXECUTION.md](EXECUTION.md)。

---

## 全局刚性技术红线（所有 Stage 必读） {#rl-all}

1. **RL-16-1（纯本地仓库）**：严禁 `git push` 或添加任何 git remote；`scripts/verify-repo.ts` 每次校验强制断言 `git remote` 为空。
2. **RL-16-2（先建红测再修 Bug）**：Stage 1 与 Stage 2 所有安全/并发/行为缺陷，必须先写出能在修改前复现失败的回归测试，修复后复测翻绿。
3. **RL-16-3（统一单进程事件循环禁阻塞）**：`cli/` 在 `hapi host` 热路径中严禁新增或保留 `spawn.sync` / `execFileSync`（含 `tasklist`/`powershell`/`wmic`/`git`）；所有 Windows 子进程调用必须显式传入 `windowsHide: true`。
4. **RL-16-4（黄金样本联动纪律）**：任何对 `shared/fixtures/**` 的更新必须在同一 Stage 内跑通 Android `:core:protocol:test` 与 `shared` 单测，不得手改失效样本。
5. **RL-16-5（测试环境强隔离）**：所有 Hub/Desktop 自动化测试与冒烟必须使用临时 `HAPI_HOME` 与 `ANYHARNESS_DESKTOP_HOME`，严禁触碰 `%APPDATA%\AnyHarness`、`D:\Tools\AnyHarnessDesktop` 或全局 `taskkill /IM`。
6. **RL-16-6（零向后兼容壳）**：删旧 Flavor/死表/死命令时同步迁移并删除调用方与测试，不留兜底适配层。

---

## Stage 0 · 基建止血与 `verify-repo.ts` 设计 {#arch-stage0}

- **`shared/package.json`**：在 `devDependencies` 补齐 `"@types/node": "26.3.0"` 与 `"bun-types": "1.4.0"`（与 `cli/package.json`、`hub/package.json` 版本一致），消除 `shared/tsconfig.json:7` 的 `TS2688`。
- **`package.json` & `bun.lock`**：
  - `typecheck` 覆盖 `shared`、`cli`、`hub`；
  - `desktop:test` 统一扫描 `desktop/src/**/*.test.{cjs,js}`（8 个文件全部执行）；
  - 删除 `package.json:33` 未使用的 `react-devtools-core` 与 `cli/.cursorrules`；
  - 重新生成 `bun.lock` 清除 4 个幽灵 workspace（`hapi-docs`/`hapi-push-relay`/`hapi-web`/`hapi-website`）。
- **`scripts/verify-repo.ts`**（支持 `--fast` / `--full` / `--android` / `--allow-artifacts` / `--fixtures-verified`）：
  1. 结构门禁：`no-git-remote`、`no-dead-cursorrules`、`version-parity`（`desktop/package.json#version` === `android/app/build.gradle.kts` `versionName` 默认值且 `versionCode > 0`）、`clean-artifacts`（`desktop/.runtime` / `desktop/dist` / `cli/dist-exe` / `*.blockmap`）、`fixtures-guard`、`agents-md-links`；
  2. 动态解析 `require.resolve('typescript/bin/tsc')` 跑三包 `tsc --noEmit`（不再硬编码 `typescript@5.6.3`）；
  3. `--full` 跑全包单测 + 隔离 `ANYHARNESS_DESKTOP_HOME=<mkdtemp>` 下 20s 超时的 `node desktop/scripts/dev.cjs --hidden-test`（`finally` 必删临时目录）；
  4. `--android` 跑 `cd android && .\gradlew.bat --no-configuration-cache :core:protocol:test`。

---

## Stage 1 · 全栈 P0 安全边界与协议不变量 {#arch-stage1}

- **Hub RPC 跨命名空间隔离**：
  - `hub/src/socket/rpcRegistry.ts:3-54`：将 `methodToSocketId` 升级为按 `namespace` 分桶（如 `Map<string, Map<string, string>>` 或复合键 `${namespace}\0${method}`）；
  - `hub/src/socket/handlers/cli/rpcHandlers.ts:13-29`：`rpc-register` 注册 `${sessionId}:...` 或 `${machineId}:...` 前校验 `resolveSessionAccess` / `resolveMachineAccess` 归属 `socket.data.namespace`；
  - `hub/src/sync/rpcGateway.ts:842-913`：所有 `sessionRpc` / `machineRpc` 查表传入 `namespace` 并二次断言目标 `socket.data.namespace === namespace`。
- **Hub 鉴权、限流与媒体边界**：
  - `hub/src/web/server.ts:194-220`：`POST /api/host/reload-config` 校验 `c.get('manager') === true` 并对 `envOverrides` 施加允许键集合；
  - `hub/src/web/routes/auth.ts:42-44`：`AuthFailureRateLimiter` 默认取 socket 对端地址，仅在显式开启 `HAPI_TRUST_PROXY=1` 时解析 `x-forwarded-for`，同时叠加全局失败兜底桶防止 `maxBuckets=1024` 被头轮换打爆；
  - `hub/src/web/routes/agentDefaults.ts:43-58`：校验 `namespace === 'default'`，写入改 `.tmp` + `rename` + `mode: 0o600`；
  - `hub/src/web/routes/git.ts:396-411`：`/generated-images/:imageId` 检测 `image/svg+xml`（或非光栅图像）时强制 `Content-Disposition: attachment` + `Content-Security-Policy: sandbox` 并施加 ≤10 MiB 响应上限；
  - `hub/src/web/routes/sessions.ts:756-782`：用 `path.basename` + 非法字符过滤净化 `filename`；
  - `hub/src/startHub.ts:127,251,278`：日志中 `CLI_API_TOKEN` 脱敏输出（如前后缀掩码）。
- **Hub 内存版本单调性**：
  - `hub/src/sync/sessionCache.ts:424-440`：`applySessionPatch` 针对 `metadata`/`agentState`/`todos`/`teamState` 各自校验 `patch.X.version > current.XVersion` 才更新；
  - `hub/src/socket/handlers/cli/sessionHandlers.ts:436,444` & `machineHandlers.ts:93,139`：改广播数据库持久化返回的 `result.value`。
- **Desktop 秘密与沙箱**：
  - `desktop/src/controller.cjs:827`：`snapshot()` 剥离 `cloudflaredToken` 明文（返回 `''` + `hasCloudflaredToken: Boolean(...)`），渲染端未修改输入时不覆写已存 token；
  - `desktop/src/controller.cjs:525-533`：`setTheme` 复用 `config.cjs` 原子 `0o600` 写入；
  - `desktop/src/controller.cjs:420-456`：`/internal/agy-bridge/relaunch` 走 `resolveAllowedDirectory()`，`/internal/hot-swap-backend` 校验 `stagedExePath` 严格位于 `<backendDir>/staging/`；
  - `desktop/src/ui/index.html:6` 补充 `object-src 'none'; base-uri 'none'; form-action 'none'`；`desktop/src/ui/store.js:57-63` `escapeHtml` 补充 `'` 转义。
- **Android SSE RL-7**：
  - `android/core/data/src/main/kotlin/app/hapi/data/HubGraph.kt:96` & `SseConnection.kt:120-129`：`OkHttpSseTransport` 基于 `session.baseClient.newBuilder()` 派生（继承 `CleartextLanOnlyInterceptor` 与设备头），`HubGraph.close()` 关闭 SSE 资源与连接池。

---

## Stage 2 · 全端稳定性、并发、内存泄漏与性能设计 {#arch-stage2}

### Stage 2A（Android） {#arch-stage2a}
- **`ChatViewModel.kt:234-270,339-344,416-429`**：
  - 将 `sessionStateFlow().map { it.thinking }.distinctUntilChanged().collect` 拆至独立的 `thinkingReconcileJob`（在 `stop()` 取消），确保 `initJob` 迅速完成、解除 `markEntered()` 死锁；
  - 移除构造期在主线程同步调 `buildUiState()` 与 `SharingStarted.Eagerly` 并发访问 `normalizeCache`/`previousGroups`/`markdownCache` 的竞态（改为轻初始占位态 + 单线程 `pipelineDispatcher` 统一产出）。
- **`ChatQueueController.kt:213,230,332,365-374,586`**：
  - `shouldRenderInMainStream()` 对近期空闲发送的 `localId` 在服务端 SSE 回显后、CLI 尚未发出 `messages-consumed` 的窗口期保持在正文流渲染，消除消失闪烁；
  - `sendInFlight` 改 `AtomicBoolean.compareAndSet`（含 `scheduleCooldownResume`），不吞 `CancellationException`，`idleOptimisticLocalIds` 设容量上限/TTL 清理。
- **`SseEngine.kt:111,118,196,214` & `TaskCapsule.kt`**：
  - 为 `subscribe/unsubscribe` 引入引用计数（或唯一订阅 Token 句柄），只有计数归 0 才真正断开底层会话订阅并清理闲置 `subscriptions`/`cursors`。
- **`TaskWatchService.kt` & `AppGraph.kt` & `UnifiedSettingsTab.kt`**：
  - 新增独立 `ACTION_RELEASE_OVERLAY`：设置页关闭灵动岛只卸载悬浮窗，不调用 `TaskWatchService.stop(context)` 误杀保活；
  - `onStartCommand()` 仅在 `startedAsForeground` 为真时强制 `startForeground`（`ACTION_STOP` 不升格 FGS）；后台拉 FGS 失败时不锁死 `lastKeepAliveEdge`；
  - `AppGraph.kt:472-473` 调换顺序：先 `previous?.lastSeenStore?.flushPersistence()` 再 `previous?.close()`；`graceTimerJob` 串行化至单调度器/原子引用；
  - `AndroidNetworkMonitor.kt:52-56` 加 `runCatching` 并将初始 `publish()` 移出构造期；`EndpointRouter.kt:180-257` 后台态暂停 LAN 探活循环。
- **Compose 重组、缓存与预览器**：
  - `ChatScreen.kt:165-216,618,680-689`：拆分 `ChatComposerHost` 独立收集 `composerState`，`remember` 缓存 `QuestionDraftStorage` 与预览回调（避免 `staticCompositionLocalOf` 每次按键变更触发整棵 `ChatTranscript` 重组），并为 `:core:protocol` 添加 Compose stability 配置文件；
  - `ChatComposerController.kt` + `DataStoreChatDrafts.kt`：合并双去抖为单去抖、用 `AppGraph.scope` 替代 `GlobalScope`、`clear()` 同步清理 `:composer`/`:task-control`/`:queue-control` 与 `liveDrafts`；
  - `AppCacheInventory.kt:58-75`：清除图片缓存调用 `HubSession.imageCache.evictAll()` 替代裸删磁盘文件，启动期对 `updates`/`generated-media`/`attachments`/`text-exports` 做 TTL/容量清理；
  - `AttachmentThumbnails.kt` + `InlineImagePreviewPanel.kt:215-243`：精准二次缩放至 `<=1440px`（避免 2800px 31MB ARGB_8888）、缩略图移出主线程并加 `LruCache`、手势仅在 `scale > 1.02f` 拦截平移避免与 `HorizontalPager` 冲突；
  - `WorkbenchTab.kt:192-204` 补 `releaseDetail()`；`SessionDiffPanel.kt:153-227` 限制并发 `Semaphore(4)` 且空列表保留 `DiffReviewDraftBar`；`AppUpdatePanel.kt` 状态回写切回主线程、安装后自动清理 `cacheDir/updates/android.apk`。

### Stage 2B（CLI） {#arch-stage2b}
- **消除 `hapi host` 阻塞与 Win32 缺陷**：
  - `cli/src/utils/process.ts:11-344`：将 `isProcessAlive` / `getProcessStartMarker` / `readWindowsProcessStartMarkers` / `getWindowsProcessCommandLine` / `collectWindowsProcessTree` 迁移为异步实现（或原生非阻塞 API），热路径 0 `spawn.sync`；
  - `utils/process.ts:165-167`：`isRunnerCommand()` 同时识别 `host` 与 `runner start-sync`；
  - `commands/host.ts:57,77-86,107-140`：白名单补齐 `HAPI_DSH_ACP_ARGS_JSON`、`DSH_HOME`、`HAPI_CODEX_APP_SERVER_BIN`；修 `~\` 路径展开；为 `shutdown()` 增加兜底超时并追踪异常健康降级；
  - `runner/worktree.ts:29` & `utils/isLinkedGitWorktree.ts:34` 补 `windowsHide: true`；`runner/validateWorkspaceDirectory.ts:47` 去尾斜杠再 `lstat`。
- **AGY 权限与 CDP 桥接（F3/F4/F5 + 并发）**：
  - `cli/src/agy/runAgy.ts:111-192` & `agyHeadlessDriver.ts:612-647`：取消 `runAgy` 独立 `currentPermissionMode` 闭包，统一从 `session`/driver 单一事实源读写；桌面拒绝回滚后 `onAfterApply` 不覆写回滚值；
  - `cli/src/transports/cdp/electronCdpTransport.ts:753-841,1450-1694`：
    - `readAndClearComposerDraft()` 失败返回 `{ draft, cleared: false }` 或直接抛 `BRIDGE_INPUT_FAILED`，绝不吞错返回 `{ draft: '', cleared: true }`；
    - `readVisibleComposerText()` 与 `verifySubmissionConfirmed()` 同时读 `el.value`（`<textarea>`/`<input>`）与 `innerText || textContent`，且 `vis.length !== 1` 时拒绝判定发送成功；
    - 串行化 `connect()`/`disconnect()`（generation token + 关闭旧 client），防止断连后僵尸 Socket 复活；
    - `reconnectWithBackoff()` 不吞 `startStreamObserver()` 失败，失败即重连失败；
  - `agyHeadlessDriver.ts:797-810,1558`：桌面端主动流式输出期间更新活跃时间戳/忙碌态，防止被 `idleSleepMonitor` 中途杀掉。
- **ACP / Codex / `apiSession`**：
  - `AcpSdkBackend.ts:196-300`：`initialize` 失败时 `catch` 中关闭并置空 `this.transport`，`withRetry` 每轮重新创建新 transport；`AcpStdioTransport.ts:157,285-288` 若已关闭则向后注册的 `onClose` 监听者立即异步回放 `closeError`；
  - `codexAppServerClient.ts:359,402-405,559-640`：为控制面 RPC 设置合理超时 + 监听 `socket.once('close', reject)`，并接通 `reconcileIndeterminateUserTurn()`；
  - `codex/shared/root.ts:434-459`：改指数退避 + 最大重试/归档检查，并接入 `startIdleSleepMonitor`；
  - `apiSession.ts:355-421`：Win32 改走内部优雅关闭回调替代 `process.kill(process.pid, 'SIGTERM')`；重连路径等待 `refreshMetadata()` 确认未归档后再发 `session-alive`。

### Stage 2C（Hub） {#arch-stage2c}
- **SQLite v41**：
  - `hub/src/store/index.ts:42-60,322-476`：新增 `v40→v41` 删除死表 `events`、`event_links`、`users`（同步删除 `userStore.ts`/`users.ts`），把 `queue_operations` 加入 `REQUIRED_TABLES`（13 张逻辑表 ≤15）；迁移循环每步包 `db.transaction()` 并更新 `PRAGMA user_version`；修复 `currentVersion===26` 双跑与迁移后执行 `pruneStaleNativeSearchIndex`；
  - `store/messages.ts:170-212`：`MAX(seq)+1` 纳入事务；native-first flavor（`codex`/`agy`/`dsh`）跳过 `indexMessageContent()`；
  - `store/messageStore.ts:351-372`：`purgeLegacyNonQueuedMessages()` 改纯 SQL 条件删除或分页游标，不再全量加载 `content` BLOB；`deleted_local_sessions` 加 TTL 清理；
  - `routes/sessions.ts:577-609` & `messageService.ts:331-373`：原生会话导出走 `NativeTranscriptReader`。
- **内存与并发**：
  - 删除 `store/index.ts:241-259` `isOpenCodeClearDeliveryGated()` 及调用点的全表扫描；
  - `liveStreamBuffer.ts` 在会话结束/归档/删除处调用 `clearSession()` 并加 LRU/TTL；`usageService.ts:58` `fileUsageCache` 与 `syncEngine.ts:1857` `capabilitiesCache` 改有界 LRU；`sessionCache.ts:1541,1725` 清理 `runtimeConfigUpdatedAtBySessionId` 与 `interruptedTurnSessionIds`；`titleSuggestion.ts:303` 与 `syncEngine.ts:146,287` 补清理；
  - `routes/events.ts:104-146` & `sseManager.ts:139,185,241,326`：连接初期无条件开启 `pending` 队列直至 `connection-changed` 与 replay 发完、`drainPending` 跨 await 复检连接存活、广播单次 `JSON.stringify`；
  - `syncEngine.ts:1907-1918` SWR 刷新加单飞锁；`localSessionSync.ts:127-157` `syncLocks` 键纳入选项维度并记录 RPC 错误。

### Stage 2D（Desktop） {#arch-stage2d}
- **`.bak` 回滚与热更打包**：
  - `desktop/src/services/hotSwapBackend.cjs:98-131` & `desktop/scripts/hot-sync.ts:73-120`：独立维护 `backedUp = false`，一旦 `renameSync(target, bak)` 成功即置 `backedUp = true`，后续任一步失败均尝试从 `.bak` 还原并上报 `rollbackError`；`controller.cjs:486-511` 置 `this.busy = true` 屏蔽期间 `onExit` 清空 `publicUrl`；
  - `desktop/scripts/hot-sync.ts:91-120`：UI 增量打包剔除 `*.test.*` 且不再整目录复制 `desktop/node_modules`（仅打包 `qrcode` 生产依赖）；`desktop/package.json:30-33` 补 `!src/**/*.test.*`；统一 `ipc.cjs:103` 开发态 APK 路径为 `apk/debug/app-debug.apk`。
- **Tailscale VPN & DSH 插件 & 工作区发现**：
  - `controller.cjs:177,665-673,747-751` & `endpoint-probe.cjs:18,122`：全链路透传 `allowOverlayVpn`（含唤醒刷新、热切换刷新、私网探活判定）；
  - `dshBridgeInstaller.cjs:17-19,79,90,119-127` & `desktop/package.json`：将 `anyharness-dsh-plugin` 纳入 `extraResources`，校验 `existsSync`，增强去重正则移除非托管 `- id: anyharness-dsh-bridge`，坏 `package.json` fail-closed；
  - `projects.cjs:7-9,289-294`：SQLite 异常不缓存 `[]`，为模块 Map 设容量上限；`workspace-service.cjs:117,130` 改 `fs.realpathSync.native`。

---

## Stage 3 · 历史大清仓与跨端契约单一事实源 {#arch-stage3}

- **减法清单（按 `cli → shared → hub → android` 顺序或原子波次推进）**：
  1. `cli/src/` 42 个 100% 不可达文件（−6,314L：14 个 pre-App-Server Codex 文件、9 个已删 Agent PTY/Ink 文件、19 个孤儿工具）+ `cli/tools/archives/*-{darwin,linux}*` + `cli/tools/unpacked/ripgrep.node`（−72MB）+ 废弃 `ios/` / npm / Homebrew 脚本；
  2. **D1 落地**：删除 `connectors/codex/codexDaemonBridge.ts`（388L）、`transports/localPluginBridgeTransport.ts`（387L）、`connectors/acpGeneric.ts`（279L）、`connectors/registry.ts` 中未用的 `ConnectorRegistry`（将 `ConnectorAntiEchoCache` 迁移或内联至 `agyCdpBridge.ts` 旁）；
  3. **D2 落地**：清退 `commands/registry.ts` 中 12 个上游非核心命令及 `modules/{pingPeer,spawnPeer,activity}/`、`startHappyServer.ts` 中的 peer 工具（−4,458L）；
  4. **全栈 8 个已退场 Flavor 清理**：删 `shared/src/{cursorCliSku*,copilotModes,pi*}.ts`、`hub/src/sync/opencodeClear.test.ts`、8 份 Gemini ACP fixtures、Android `core/data/push/*`（299L）与 **D3** `LanguagePrefs`/`LocaleContexts`；核查并清退无调用的 v0.3.0-pi `HarnessTask`/`/api/harness/*`（730L）；清理 4 端生产代码中的死 flavor 分支（`modes.ts`/`schemas.ts`/`apiTypes.ts`/`models.ts`/`slashCommands.ts`/`rpcMethods.ts`/`peerSpawnDefaults.ts`/`runnerCapabilities.ts`、`hub` 死路由与 `sessionLifecycleService`、`android` `NewSession*`/`SessionCapabilityController`）；删 `shared/src/index.ts:29` 重复导出。
- **跨端契约统一与黄金样本对齐**：
  - 以 `shared/src/connectorContract.ts` 为单一能力来源推导 `flavors.ts` 与 `agentConfig.ts`，修 `dsh` 配置声明矛盾与 `SpawnSessionRequestSchema.agent`，清除 TS & Kotlin `REQUIRED_MACHINE_CAPABILITIES` 中的 `cursor-chat-store-status`；
  - 重新生成 `shared/fixtures/catalogs/modes.json`（补 `agy` `agent-decides`、`dsh` 3 档），关闭 Android `CatalogTest.kt:13-16` `TODO(K6)` 直接加载断言 `modes.json`；
  - 补齐 Android `Flavors.kt:64`（`agy` Effort）、`ConnectorContract.kt:75`（`electron-cdp`）、`SyncEvent.kt`（4 项缺失事件字段）；
  - 统一 `shared/src/errorCodes.ts:25` `bridge_ui_mismatch` 小写；为 Socket `/cli` `session-alive`/`session-end`/`machine-alive` 补 Zod 校验；在 `/cli` 握手验证 `PROTOCOL_VERSION`。

---

## Stage 4 · 五端测试套件全面翻绿 {#arch-stage4}

- **Hub（30 → 0）**：更新过期 `migration-v23/v30` 版本断言至 `v41`；移除已删 `session_scratchlist`/`cursor-models` 测试；修复 Windows SQLite `EBUSY` 临时库关闭顺序；对齐 `stage1NativeFirst` Token（`3100`）与逻辑表数（`<=13`）；逐一查清 `messageService` 重复 `localId`、`sessions.test` 404 body、`fileTransfer` 0 字节上传与 `storage.test`。
- **CLI `test:win`（86 → 0）**：移除已删 `ios/Hapi.xcodeproj` 的 `release-version.test.ts`（10 项）；修复 `codex/shared/root.test.ts` Unix `/tmp` 路径假设（37 项）；修复 Windows 软链 `EPERM` 测试适配（7 项）；`ripgrep` 缺 `rg.exe` 用显式条件 gate；修通其余断言与 Stage 2B/3 清理后的全部测试。
- **Desktop（1 → 0）**：按 **D4** 更新 `desktop/src/config.test.cjs:486`，同时覆盖「隐式扫描排除 `~/.codex`」与「DSH `workspace.json` 显式注册放行 `~/.codex`」。
- **Android（4 → 0）**：修复 `OkHttpSseTransportTest`（`lastEventId` 编码断言）与 `Stage3UxAndUpdateTest`（`GPT-5.4` 与 RL-5 origin 断言），结合 Stage 2A 的 `ChatViewModelTest` 死锁修复实现 3 个 Gradle 模块全绿。

---

## Stage 5 · 核心巨石拆解重构、R8 与注释治理 {#arch-stage5}

- **`cli/src/transports/cdp/electronCdpTransport.ts` → `cdpDomScripts.ts`**：抽离 L225–L620 纯 DOM 脚本构造器（~395L，零 `this.` 耦合），新增 `cdpDomScripts.test.ts`。
- **`hub/src/web/routes/sessions.ts` → `routes/sessionCatalogs.ts`**：抽离目录/模型路由（~297L），合并重复 flavor 样板。
- **`cli/src/agy/headless/agyHeadlessDriver.ts` → `agyDesktopBridgeController.ts`**：抽离 L482–L1024 桌面桥接与转写状态机（~543L），通过薄 `AgyDesktopBridgeHost` 接口交互。
- **Android 拆解与 R8**：拆分 `ChatScreen.kt`（composer / transcript / overlays）与 `UnifiedSettingsTab.kt`，抽取 `WorkbenchTab`/`DirectoriesTab` 公共会话操作；删除 `app/build.gradle.kts:156-158` 重复 `commonmark` 依赖；补齐 `app/proguard-rules.pro` 并验证 `:app:assembleRelease`。
- **Desktop & 注释**：删未用的 `HubSupervisor`/`RunnerSupervisor` 类（保留共用工具函数）；对重构文件跑独立 `/no-comments` 审查。

---

## Stage 6 · 工程杠杆、`no-prose` 与一键交付 {#arch-stage6}

- **`scripts/deliver-local.ts`**（根 `package.json` 挂 `"deliver"` / `"deliver:hot"`）：单脚本串行化版本核验 → `verify-repo` → Android APK + `hapi.exe` + Electron 打包 → 同步 `D:\Tools\AnyHarnessDesktop` + `icacls` Medium 完整性 → 刷新 `C:\Users\11476\Desktop\AnyHarness.lnk` → 清理 `desktop/.runtime`、`desktop/dist`、`cli/dist-exe`、`*.blockmap`、`%TEMP%\AnyHarness-desktop-package`。
- **`AGENTS.md` `no-prose` 瘦身**：移除已代码化规则与重复版本履历，仅保留渐进式披露协议、中文步骤清单、交付命令入口与跨端不变式核心判断规则。
- **`.agents/skills/verify-anyharness/`**：落地 `SKILL.md` + `features/README.md` + 4 份真表面验活手册（`hub-auth-and-security.md`、`hub-sse-and-sessions.md`、`desktop-workbench-ui.md`、`android-protocol-conformance.md`），实跑全套并留证于 scratch 目录，确认清理后 0 孤儿进程与 0 宿主污染。
