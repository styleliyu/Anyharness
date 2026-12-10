# AnyHarness v0.16.0 分阶段执行手册（EXECUTION · 全项目架构根治、安全封口、大清仓与工程底座升级）

- **文档角色**：`v0.16.0` 第一实现权威、阶段门禁与跨窗口交接总控表（**前置：`v0.15.1` 已发布归档 @ `b5e24c98`**）
- **触发口令**：**「开始 v0.16.0」** 或 **「按 v0.16.0 EXECUTION.md 执行 Stage X」**
- **状态**：Delivered · Read-Only（Stage 0–6 Done · 本地标签 `anyharness/v0.16.0`）
- **最近更新**：2026-12-09
- **渐进式披露铁律**：进入任一 Stage 前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（**始终必读 `DESIGN.md#rl-all`**）。禁止一次性预载全部 Stage 详情。

---

## 已锁定全局产品决策（D1–D4 · 无需重复询问） {#locked-decisions}

- **D1（4 个零调用 v0.12–v0.14 连接器抽象 · 1,366L）**：执行**删除清理**（`codexDaemonBridge.ts`、`localPluginBridgeTransport.ts`、`acpGeneric.ts`、未用 `ConnectorRegistry`，保留被 `agyCdpBridge.ts` 实际使用的 `ConnectorAntiEchoCache`）。
- **D2（12 个上游非核心 CLI 命令 + `pingPeer`/`spawnPeer` · 4,458L）**：执行**全量清退**，仅保留 AnyHarness 主力命令。
- **D3（Android 半成品多语言切换）**：执行**彻底移除**（`LanguagePrefs`/`LocaleContexts` 及多余 `appcompat` 依赖），统一高质量中文界面。
- **D4（Desktop DSH `explicitWorkspace: true` 与 `config.test.cjs:486`）**：遵循 `v0.14.0` Stage 2 既有产品设计（DSH `workspace.json` 显式注册放行 `~/.codex`，隐式扫描仍排除点目录），更新 `config.test.cjs` 同时断言两条路径。

> **跨窗口推进建议**：为防止单窗口上下文膨胀，推荐按 **4 个干净新窗口** 接力执行（每个新窗口首条消息敲一次 `/poteto-mode`）：
> - 窗口 1：`Stage 0` + `Stage 1`（基建门禁 + 全栈 P0 安全封口）
> - 窗口 2：`Stage 2A` + `Stage 2B` + `Stage 2C` + `Stage 2D`（四端稳定性/并发/内存/性能根治，可按需拆两窗）
> - 窗口 3：`Stage 3` + `Stage 4`（1.5 万行死代码清仓 + 契约统一 + 五端单测全面翻绿）
> - 窗口 4：`Stage 5` + `Stage 6`（巨石拆解 / R8 / 注释治理 + 一键交付脚本 / `no-prose` / `verify-anyharness` + `v0.16.0` 本地发版归档）

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 基建止血（`shared` tsc、`bun.lock`、8 文件桌面测试）与确定性校验脚本 `scripts/verify-repo.ts` | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | 全栈 P0 安全边界与协议不变量封堵（Hub RPC 命名空间隔离、鉴权/限流/SVG XSS、版本单调性、Desktop 秘密/RL-1、Android SSE RL-7） | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2A** | Android 稳定性、FGS 解耦与性能（F1 死锁 / F2 闪烁、`SseEngine` 引用计数、关灵动岛不杀保活、Compose 重组风暴、缓存与 1440px 预览器） | [PRD#fr-stage2a](PRD.md#fr-stage2a) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2a](DESIGN.md#arch-stage2a) | Done |
| **Stage 2B** | CLI `hapi host` 事件循环解阻与三连接器稳态（消灭 `spawn.sync`、热重载白名单、F3/F4/F5 + CDP 并发、`AcpSdkBackend`、Codex、`apiSession`） | [PRD#fr-stage2b](PRD.md#fr-stage2b) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2b](DESIGN.md#arch-stage2b) | Done |
| **Stage 2C** | Hub 存储 v41（删 3 张死表）、6 处内存泄漏封堵、消灭 `opencode` 全表扫描、SSE 排序与单飞锁 | [PRD#fr-stage2c](PRD.md#fr-stage2c) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2c](DESIGN.md#arch-stage2c) | Done |
| **Stage 2D** | Desktop 热更 `.bak` 回滚与 `hot-sync --ui` 打包修复、Tailscale VPN 3 处断链、打包态 `dshBridgeInstaller` 与缓存防投毒 | [PRD#fr-stage2d](PRD.md#fr-stage2d) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2d](DESIGN.md#arch-stage2d) | Done |
| **Stage 3** | 1.5 万行死代码 + 72MB 废资产清仓（含 D1/D2/D3 + 8 个死 Flavor）、能力单一事实源、黄金样本 `modes.json` 与跨端协议对齐 | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done |
| **Stage 4** | 五端自动化测试 0 失败，含桌面 D4 双路径检查 | [PRD#fr-stage4](PRD.md#fr-stage4) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage4](DESIGN.md#arch-stage4) | Done |
| **Stage 5** | 零行为变更巨石模块拆解（CDP / Sessions / AgyDriver / ChatScreen / Settings）、Android Release R8 验证与独立 `/no-comments` 治理 | [PRD#fr-stage5](PRD.md#fr-stage5) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage5](DESIGN.md#arch-stage5) | Done |
| **Stage 6** | 落地 `scripts/deliver-local.ts`、`AGENTS.md` `no-prose` 瘦身、`.agents/skills/verify-anyharness` 实跑验活与 `v0.16.0`（`versionCode = 17`）本地发版归档 | [PRD#fr-stage6](PRD.md#fr-stage6) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage6](DESIGN.md#arch-stage6) | Done |

---

## Stage 0 · 基建止血与统一校验门禁

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 在 `shared/package.json` `devDependencies` 补齐 `@types/node`（`26.3.0`）与 `bun-types`（`1.4.0`），确保 `shared` `tsc --noEmit` 0 错。
  2. 清理 `package.json` 未使用的 `react-devtools-core`；更新 `typecheck` 纳入 `shared`；更新 `desktop:test` 与 `desktop/package.json` 覆盖全部 8 个桌面测试文件；删除死文件 `cli/.cursorrules`；同步更新 `bun.lock` 消除 4 个幽灵 workspace 漂移。
  3. 编写 `scripts/verify-repo.ts` 并在根 `package.json` 挂载 `"verify": "bun run scripts/verify-repo.ts"`，覆盖全部结构检查、动态 `tsc`、跨包测试与隔离 `ANYHARNESS_DESKTOP_HOME` 的 Electron `--hidden-test`。
- **Stage Exit Gate**：
  - `bun run verify --fast` 退出码 `0`（`shared`/`cli`/`hub` 三包 `tsc --noEmit` 0 错 + 结构门禁全绿）；
  - `bun install --frozen-lockfile --dry-run`（或隔离安装）无漂移报错；
  - 隔离 `ANYHARNESS_DESKTOP_HOME` 运行 `node desktop/scripts/dev.cjs --hidden-test` 退出码 `0` 且无临时目录残留；
  - 本地提交 Stage 0 并更新下方 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：`shared/package.json` 补齐 `@types/node@26.3.0` / `bun-types@1.4.0` / `typescript@^5` 与 `typecheck` 脚本，迁移 8 个 `shared` 测试文件消除 `vitest` 导入及严格类型缺口；根 `package.json` 移除 `react-devtools-core`、纳入 `typecheck:shared`、挂载 `verify` 与全量 `desktop:test`；`desktop/package.json` 扫描 `src` 全部 8 个测试文件；删除 `cli/.cursorrules`；同步 `bun.lock` 清除 `@playwright/test` 与 4 个幽灵 workspace；落地 `scripts/verify-repo.ts`；三包 `typecheck` 改用 `bun ./node_modules/typescript/bin/tsc --noEmit` 规避 Windows Bun `.exe` shim exit 66。
  - **Exit Gate 实测证据**：
    - `bun run verify --fast` → `10/10 checks passed`（exit 0，动态解析 `typescript@5.9.3`，`shared`/`cli`/`hub` `tsc --noEmit` 0 错，17 条 `AGENTS.md` 链接有效）；
    - `bun install --frozen-lockfile --dry-run` → exit 0（零漂移）；
    - `bun run typecheck` → exit 0；
    - `bun run test:shared` → `378 pass / 0 fail`；
    - `bun run desktop:test` → 覆盖全部 8 文件（`51 pass / 1 fail`，唯一失败为 Stage 4 D4 既有 `config.test.cjs:486`）；
    - 隔离 `ANYHARNESS_DESKTOP_HOME` `node desktop/scripts/dev.cjs --hidden-test` → exit 0，临时目录已清理（`temp-exists:False`）。
  - **下一阶段入口**：读取 Stage 1 切片（`PRD#fr-stage1`、`DESIGN#arch-stage1`），先写失败回归测试再修复全栈 P0 安全边界与协议不变量。

---

## Stage 1 · 全栈 P0 安全边界与协议不变量封堵

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. **Hub RPC 命名空间隔离**：改造 `hub/src/socket/rpcRegistry.ts`、`handlers/cli/rpcHandlers.ts`、`sync/rpcGateway.ts`，按 `(namespace, method)` 隔离并在注册与调用双端校验归属；补跨命名空间劫持回归测试。
  2. **Hub 鉴权与媒体封口**：`web/server.ts` `/api/host/reload-config` 校验 `manager === true` + `envOverrides` 白名单；`routes/auth.ts` 限流器默认取对端 IP + 全局兜底桶；`routes/agentDefaults.ts` 强制 `namespace === 'default'` + 原子 `0o600` 写入；`routes/git.ts` `/generated-images/:imageId` 对 `image/svg+xml` 强加 `attachment` + `CSP: sandbox` + ≤10 MiB 上限；`routes/sessions.ts` 净化上传 `filename`；`startHub.ts` 脱敏 `CLI_API_TOKEN` 日志。
  3. **Hub 内存版本单调性**：`sessionCache.ts:applySessionPatch` 校验版本号严格递增；`sessionHandlers.ts`/`machineHandlers.ts` 广播持久化后的 `result.value`。
  4. **Desktop 秘密与沙箱**：`controller.cjs` `snapshot()` 掩码 `cloudflaredToken`、`setTheme` 原子 `0o600` 写入、`/internal/agy-bridge/relaunch` 与 `/internal/hot-swap-backend` 补 RL-1 与 `staging/` 限制；收紧 `index.html` CSP 与 `store.js` `escapeHtml`。
  5. **Android SSE RL-7**：`HubGraph.kt` & `SseConnection.kt` 复用 `session.baseClient` 并在 `HubGraph.close()` 释放 SSE 连接池与 Dispatcher。
- **Stage Exit Gate**：
  - 所有安全与版本回归单测先红后绿（跨命名空间 RPC 拒绝、`reload-config` 403、伪造 `X-Forwarded-For` 仍 429、`agent-defaults` 403、SVG `sandbox`+`attachment`、`sessionCache` 拒旧版本、Desktop `snapshot` 0 明文 token + 越界 `/internal/*` 拒绝、Android SSE 非私网 HTTP 抛 RL-7 `IOException`）；
  - `bun run verify --fast` + 受影响包单测全绿，本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：
    - **FR-1.1 Hub RPC 命名空间隔离**：`hub/src/socket/rpcRegistry.ts` 按 `namespace` 分桶并强制 `getSocketIdForMethod(method, namespace)`；`rpcHandlers.ts` 注册前校验 `resolveSessionAccess`/`resolveMachineAccess` 归属；`rpcGateway.ts` + `syncEngine.ts` 解析目标命名空间并二次断言 `socket.data.namespace === namespace`。
    - **FR-1.2 & FR-1.3 Hub 鉴权、限流与媒体边界**：`web/server.ts` `/api/host/reload-config` 校验 `c.get('manager') === true` 与 `ALLOWED_HOT_RELOAD_ENV_KEYS` 白名单并透传 `server.requestIP(req)`；`rateLimit.ts` + `routes/auth.ts` 默认取对端 IP（仅 `HAPI_TRUST_PROXY=1` 解析代理头）并叠加全局失败兜底桶；`routes/agentDefaults.ts` 限制 `namespace === 'default'` 并改 `.tmp` + `rename`（`0o600`）原子写入；`routes/git.ts` `/generated-images/:imageId` 对非安全内联 MIME（含 `image/svg+xml`）强加 `attachment` + `Content-Security-Policy: sandbox` 且限制 ≤10 MiB（超限返回 413）；`routes/sessions.ts` 在边界净化上传 `filename`；`startHub.ts` 脱敏所有 `CLI_API_TOKEN` 日志输出。
    - **FR-1.4 Hub 内存版本单调性**：`sessionCache.ts:applySessionPatch` 对 `metadata`/`agentState`/`todos`/`teamState` 强制严格递增版本才写入；`sessionHandlers.ts` 与 `machineHandlers.ts` 广播持久化返回的 `result.value`。
    - **FR-1.5 Desktop 秘密与沙箱**：`controller.cjs` `snapshot()` 剥离 `cloudflaredToken` 明文并输出 `hasCloudflaredToken`，`apply`/`save` 保留未改动秘密，`setTheme` 复用原子 `0o600` `writeJson`，`/internal/agy-bridge/relaunch` 校验 `resolveAllowedDirectory`（RL-1），`/internal/hot-swap-backend` 校验 `stagedExePath` 严格位于 `<backendDir>/staging/`；`ui/pages/settings.js` 适配掩码占位符；`ui/index.html` CSP 补齐 `object-src 'none'; base-uri 'none'; form-action 'none'`；`ui/store.js` `escapeHtml` 补充 `'` 转义。
    - **FR-1.6 Android SSE RL-7**：`HubSession.kt` 公开 `baseClient`；`SseConnection.kt` `OkHttpSseTransport` 实现 `Closeable`、复用 `baseClient.newBuilder()` 继承 `CleartextLanOnlyInterceptor` 与设备头并在 `close()` 释放独立 `Dispatcher`/`ConnectionPool`；`HubGraph.kt` 传入 `session.baseClient` 并在 `close()` 释放 `sseTransport`。
  - **Exit Gate 实测证据（先红后绿）**：
    - 红测复现：`hub/src/security/stage1Security.test.ts` 9/9 失败；`desktop/src/stage1-security.test.cjs` 3/4 失败；`SseRl7SecurityTest.kt` 编译期暴露缺失 `baseClient`/`close`/`cause`。
    - 绿测通过：`bun test hub/src/security/stage1Security.test.ts ...` 32/32 pass；`bun test desktop/src/stage1-security.test.cjs ...` 37/37 pass（`config.test.cjs` 18/19 零新回归）；`gradlew.bat --no-configuration-cache :core:data:testDebugUnitTest --tests app.hapi.data.sse.SseRl7SecurityTest :app:compileDebugKotlin` `BUILD SUCCESSFUL`；`bun run verify --fast` 10/10 pass（exit 0）。
  - **下一阶段入口**：新窗口开启 `/poteto-mode`，按 `EXECUTION.md` 切片读取并执行 Stage 2A–2D（四端稳定性、并发竞态、内存泄漏与性能根治）。

---

## Stage 2A · Android 稳定性、FGS 解耦与 Compose 性能

- **必读切片**：`PRD.md#fr-stage2a`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2a`
- **实施清单**：
  1. 修复 `ChatViewModel.kt` F1（`thinking` 监听移出 `initJob`）与构造期主线程竞态；修复 `ChatQueueController.kt` F2（SSE 回显早于 `messages-consumed` 不闪烁）、`sendInFlight` CAS、`CancellationException` 透传、`idleOptimisticLocalIds` 上限。
  2. `SseEngine.kt` + `TaskCapsule.kt` 实现引用计数订阅与闲置游标回收。
  3. `TaskWatchService.kt` + `AppGraph.kt` + `UnifiedSettingsTab.kt` 拆分 `ACTION_RELEASE_OVERLAY`（关灵动岛不杀保活）、`ACTION_STOP` 不强升 FGS、后台拉 FGS 异常不锁 `lastKeepAliveEdge`、`swapActiveHub` 先 `flushPersistence()` 再 `close()`、`AndroidNetworkMonitor` 加 `runCatching`、后台停 `startLanUpgradeLoop`。
  4. `ChatScreen.kt` 隔离 `composerState` 消除 `staticCompositionLocalOf` 重组风暴 + `:core:protocol` stability 配置；`ChatComposerController`/`DataStoreChatDrafts` 合并双去抖去 `GlobalScope`；`AppCacheInventory` 调 `imageCache.evictAll()` + TTL 清理；`AttachmentThumbnails`/`InlineImagePreviewPanel` 精准 1440px 解码 + `LruCache` + `scale > 1.02f` 手势门控；`WorkbenchTab` 补 `releaseDetail()`；`SessionDiffPanel` 限并发 `Semaphore(4)`；`AppUpdatePanel` 主线程写状态并清理旧安装包。
- **Stage Exit Gate**：
  - `cd android && .\gradlew.bat --no-configuration-cache :core:protocol:test :core:data:test :app:testDebugUnitTest`（新增 F1/F2、`SseEngine` 引用计数、关灵动岛保留保活、DataStore ≤1 次写、Compose 重组计数器 `0` 回归测试全绿；`ChatViewModelTest` 秒级通过）；
  - 本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：
    - **FR-2A.1（F1/F2 & 管线并发）**：`ChatViewModel.kt` 将 `thinking` 监听拆至独立 `thinkingReconcileJob`（在 `stop()` 取消）解除 `markEntered()` `initJob?.join()` 死锁，并用 `pipelineLock` 保护 `buildUiState` 缓存消除构造期与 `pipelineDispatcher` 竞态；`ChatQueueController.kt` 改造 `shouldRenderInMainStream()` 与有界 TTL `idleOptimisticLocalIds`（64 条/5 分钟）修复 SSE 回显早于 `messages-consumed` 的消息闪烁，统一 `sendInFlight.compareAndSet` CAS 并透传 `CancellationException`。
    - **FR-2A.2（SSE 订阅引用计数）**：`SseEngine.kt` 引入按 `owner` 幂等引用计数（`owners` 集合）与闲置订阅/游标裁剪（上限 64）；`ChatViewModel` 与 `TaskWatchService` 传入各自 `owner`，关闭/切走灵动岛不再掐断 `ChatScreen` 活跃流。
    - **FR-2A.3（FGS 解耦与生命周期）**：`TaskWatchService.kt` 新增 `ACTION_RELEASE_OVERLAY` 与 `releaseOverlay()`，`onStartCommand()` 仅在 `startedAsForeground == true` 时升格 FGS；`UnifiedSettingsTab.kt` 关闭灵动岛改调 `releaseOverlay` 保留保活；`AppGraph.kt` 调整 `swapActiveHub` 先 `flushPersistence()` 再 `close()`、`graceTimerJob` 改 `AtomicReference`、后台拉 FGS 失败不锁死 `lastKeepAliveEdge`；`AndroidNetworkMonitor.kt` 全链路 `runCatching` 并延后 `start()`；`EndpointRouter.kt` 后台态暂停 `startLanUpgradeLoop`。
    - **FR-2A.4（Compose 重组、缓存与 1440px 预览器）**：`ChatScreen.kt` 拆分 `ChatComposerHost` 独立收集 `composer`/`pendingSchedule`/`quotes`/建议/附件并 `remember` `QuestionDraftStorage` 与 `LocalInlineImagePreview` 回调，新增 `android/app/compose_compiler_config.conf` 稳定 `:core:protocol`；`ChatComposerController.kt` 合并双去抖并移除 `GlobalScope`；`DataStoreChatDrafts.kt` `clear()` 同步清理 `:composer`/`:task-control`/`:queue-control` 与 `liveDrafts`；`HubSession.evictImageCache()` + `AppCacheInventory.clearAll/pruneExpired()` 与 `HapiApp` 启动期 TTL 清理；`AttachmentThumbnails.kt` 精准二次缩放至 `<=1440px` + `LruCache` + 离主线程缩略图；`InlineImagePreviewPanel.kt` 仅 `scale > 1.02f` 或双指缩放拦截手势；`WorkbenchTab.kt` 补 `releaseDetail()`；`SessionDiffPanel.kt` `Semaphore(4)` 限并发且空列表保留 `DiffReviewDraftBar`；`AppUpdatePanel.kt` 进度切回 `Dispatchers.Main` 并在确认安装后删除旧 APK。
  - **Exit Gate 实测证据（先红后绿）**：
    - 红测复现：`Stage2aSseAndRouterRegressionTest` 1/1 失败，`Stage2aAndroidStabilityTest` 4/4 失败；
    - 绿测通过：`:core:protocol:test`、`:core:data:testDebugUnitTest`（`Stage2aSseAndRouterRegressionTest` + `SseEngineTest` + `EndpointRouterTest` 36/36 pass）、`:app:testDebugUnitTest`（`Stage2aAndroidStabilityTest` 6/6 + `ChatViewModelTest` + `ChatViewModelInteractionTest` + `DataStoreChatDraftsTest` + `AppCacheInventoryTest` 全绿），`bun run verify --fast` 10/10 pass。
  - **下一阶段入口**：读取 Stage 2B 切片（`PRD#fr-stage2b`、`DESIGN#arch-stage2b`）。

---

## Stage 2B · CLI `hapi host` 事件循环解阻与三连接器稳态

- **必读切片**：`PRD.md#fr-stage2b`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2b`
- **实施清单**：
  1. `utils/process.ts` 热路径全改异步消灭 `spawn.sync`；`isRunnerCommand()` 识别 `hapi host`；`commands/host.ts` 热重载白名单补 `HAPI_DSH_ACP_ARGS_JSON`/`DSH_HOME`/`HAPI_CODEX_APP_SERVER_BIN`、修 `~\` 展开与 shutdown 超时；`worktree.ts`/`isLinkedGitWorktree.ts` 补 `windowsHide: true`；`validateWorkspaceDirectory.ts` 去尾斜杠 `lstat`。
  2. `runAgy.ts` + `agyHeadlessDriver.ts` 修复 F3 权限双向同步闭包覆写与桌面主动回合防闲置误杀；`electronCdpTransport.ts` 修复 F4 清稿吞错、F5 `<textarea>` `.value` 与 `vis.length !== 1` 假阳性、串行化 `connect/disconnect`、重连不吞 `startStreamObserver` 失败。
  3. `AcpSdkBackend.ts` + `AcpStdioTransport.ts` 修复 `initialize` 死通道锁死与晚注册 `onClose` 回放；`codexAppServerClient.ts` + `codex/shared/root.ts` 修超时/WS close/有界退避/接入 `reconcileIndeterminateUserTurn()` 与 Codex 闲置休眠；`apiSession.ts` 修 Win32 优雅退出与重连 `refreshMetadata()` 顺序。
- **Stage Exit Gate**：
  - 针对 F3/F4/F5、ACP 重试重建、CDP connect/disconnect、Codex 退避、`isRunnerCommand`、热重载白名单、`apiSession` 重连的回归测试全部先红后绿；
  - `cli` `tsc --noEmit` 通过且 `hapi host` 热路径 0 处 `spawn.sync`；本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：
    - **FR-2B.1（Host 事件循环解阻与 Win32 合规）**：`cli/src/utils/process.ts` 移除 `isProcessAlive` 的 `spawn.sync('tasklist')` 改为非阻塞 `process.kill(pid, 0)`（0.05ms vs 255ms），新增异步 `execChildAsync` 与 `getProcessStartMarkerAsync`/`readWindowsProcessStartMarkersAsync`/`collectWindowsProcessTreeAsync`/`killProcessWindowsAsync`，导出 `isRunnerCommand` 同时识别统一 `hapi host` 与旧 `runner start-sync`；`commands/host.ts` 补齐 `HAPI_DSH_ACP_ARGS_JSON`/`DSH_HOME`/`HAPI_CODEX_APP_SERVER_BIN` 热重载白名单、修复 Windows `~\` 路径展开、增加 10s `shutdown` 兜底超时与异常计数；`worktree.ts`/`isLinkedGitWorktree.ts` 补 `windowsHide: true`；`validateWorkspaceDirectory.ts` 去尾斜杠再 `lstat`。
    - **FR-2B.2（AGY F3/F4/F5 + CDP 并发）**：`runAgy.ts` 从 `session.getPermissionMode()` 单一事实源读写权限并在 `onConfigChange` 后回读，消除桌面拒绝回滚被闭包覆写（F3）；`agyHeadlessDriver.ts` 在桌面主动流式输出与 `turn_state` 刷新 `idleSleepMonitor.touch()` 并将 `activeDesktopPreviewLocalId` 纳入 `isBusy`；`electronCdpTransport.ts` 修复 F4（`readAndClearComposerDraft` 异常不再吞错返回 `cleared: true`）、修复 F5（读写兼容 `<textarea>`/`.value` 且 `vis.length !== 1` 返回 `composerFound: false` 拒绝假阳性确认）、引入 `connectGeneration` 串行化 `connect`/`disconnect`、重连不再吞 `startStreamObserver` 异常。
    - **FR-2B.3（ACP / Codex / `apiSession`）**：`AcpSdkBackend.ts` 在 `initialize` 失败时清理并置空 `this.transport`，`withRetry` 每轮重建干净 transport；`AcpStdioTransport.ts` 对晚注册的 `onClose` 异步回放 `closeError`；`codexAppServerClient.ts` 新增 60s `CONTROL_RPC_TIMEOUT_MS` 用于控制面 RPC 并监听握手期 `socket.once('close')`；`codex/shared/root.ts` 改有界指数退避（≤30s，最多 20 次）并检查 `lifecycleState === 'archived'`；`apiSession.ts` 重连等待 `refreshMetadata()` 确认未归档后再发 `session-alive`，Win32 孤儿退出改优雅 `process.exit(0)` 替代自发 `SIGTERM`。
  - **Exit Gate 实测证据（先红后绿）**：
    - 红测复现：`cli/src/stage2bStability.test.ts` 10/11 失败（`isProcessAlive` 255.79ms）；
    - 绿测通过：`bun test cli/src/stage2bStability.test.ts` 11/11 pass（`isProcessAlive` 0.05ms）；`vitest run src/transports/cdp/electronCdpTransport.test.ts` 6/6 pass；`bun run verify --fast` 10/10 pass（`tsc:cli` 0 errors）。
  - **下一阶段入口**：读取 Stage 2C 切片（`PRD#fr-stage2c`、`DESIGN#arch-stage2c`）。

---

## Stage 2C · Hub 存储 v41、内存泄漏封堵与并发稳态

- **必读切片**：`PRD.md#fr-stage2c`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2c`
- **实施清单**：
  1. SQLite 升级 `v40 → v41`：删死表 `events`/`event_links`/`users`（删 `userStore.ts`/`users.ts`），把 `queue_operations` 纳入 `REQUIRED_TABLES`（13 张逻辑表 ≤15）；每步迁移包事务并递增 `user_version`；修 `v26` 双跑与迁移后清 FTS5；`addMessage()` `MAX(seq)` 入事务且对原生优先跳过 FTS5；`purgeLegacyNonQueuedMessages` 改 SQL/流式防 OOM；`deleted_local_sessions` 加 TTL；原生会话导出走 `NativeTranscriptReader`。
  2. 删除 `isOpenCodeClearDeliveryGated()` 热路径全表扫描；接入 `LiveStreamBuffer.clearSession()` + LRU/TTL；给 `fileUsageCache`/`capabilitiesCache` 加有界 LRU；`sessionCache` 清理残留 Map；`syncEngine.stop()` 清缓存与定时器。
  3. 修复 SSE 首次连接 `connection-changed` 排序竞态与单次序列化；`getSessionCapabilities` SWR 刷新加单飞锁；`LocalSessionSynchronizer.syncLocks` 键纳入同步选项并记录错误；关键静默 `catch {}` 改限频告警 + 诊断计数。
- **Stage Exit Gate**：
  - `migration-v41` & `stage1NativeFirst`（逻辑表 `<=13`、原生发信 0 FTS 写入）、200 会话生命周期后 `liveStreamBuffer.activeSessions === 0`、5 并发 SWR 仅 1 RPC、SSE 首连顺序、原生导出单测全绿；
  - `hub` `tsc --noEmit` 通过，本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：
    - **FR-2C.1（SQLite v41 与原生优先一致性）**：`hub/src/store/index.ts` 升级 `SCHEMA_VERSION` 至 `41`，`v40→v41` 删除死表 `event_links`/`events`/`users`（同步移除 `userStore.ts`/`users.ts`），将 `queue_operations` 纳入 `REQUIRED_TABLES`（逻辑表 ≤13），迁移循环每步包事务递增 `user_version`，修复 `v26` 双跑并在迁移后执行 `pruneStaleNativeSearchIndex()`；`store/messages.ts` 将 `MAX(seq)+1` 移入事务且对原生优先 Flavor（`codex`/`agy`/`dsh`）跳过 FTS5 写入；`store/messageStore.ts` `purgeLegacyNonQueuedMessages()` 改 200 行分页游标防 OOM。
    - **FR-2C.2（内存泄漏与热路径死扫描封堵）**：删除 `isOpenCodeClearDeliveryGated()` 及 `messageService.ts` 5 处全表扫描与退役 `opencodeClear.test.ts`；`LiveStreamBuffer` 增加 128 会话 LRU + 1h TTL 淘汰；`usageService.ts` `fileUsageCache` 设 512 上限 LRU；`syncEngine.ts` `capabilitiesCache` 设 256 上限 LRU 并在 `stop()` 全量清理；`sessionCache.ts` 删除/合并补清 `runtimeConfigUpdatedAtBySessionId` 与 `interruptedTurnSessionIds`。
    - **FR-2C.3（SSE 与同步并发）**：`sseManager.ts` + `routes/events.ts` 为首连开启 `queueUntilDrain: true` 保证 `connection-changed` 必先于实时广播、`drainPending` 跨 await 复检连接存活、广播单次 `JSON.stringify`；`syncEngine.ts` 为 SWR 刷新加 `capabilitiesSwrInFlight` 单飞锁；`localSessionSync.ts` `syncLocks` 键纳入 `flavors`/`limit` 并打印 RPC 告警。
  - **Exit Gate 实测证据（先红后绿）**：
    - 红测复现：`hub/src/stage2cStability.test.ts` 6/6 失败；
    - 绿测通过：`bun test hub/src/stage2cStability.test.ts hub/src/sse/sseManager.test.ts` 23/23 pass；`bun run verify --fast` 10/10 pass（`tsc:hub` 0 errors）。
  - **下一阶段入口**：读取 Stage 2D 切片（`PRD#fr-stage2d`、`DESIGN#arch-stage2d`）。

---

## Stage 2D · Desktop 热更回滚、Tailscale VPN 与插件修复

- **必读切片**：`PRD.md#fr-stage2d`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2d`
- **实施清单**：
  1. 修复 `hotSwapBackend.cjs` & `hot-sync.ts` `.bak` 回滚漏洞；守护 `controller.hotSwapBackend` 防清空 `publicUrl`；修 `hot-sync --ui` 仅打 `qrcode` 生产依赖不拷 `electron`/测试文件；`desktop/package.json` 补 `!src/**/*.test.*`；统一 `ipc.cjs:103` 开发态 APK 路径。
  2. 修复 `allowOverlayVpn`（`100.64/10`）在 `controller.cjs` 与 `endpoint-probe.cjs` 的 3 处断链。
  3. 将 `anyharness-dsh-plugin` 纳入 `extraResources`，更新 `dshBridgeInstaller.cjs` 资源定位、`existsSync`、非托管 `- id:` 去重与坏 `package.json` fail-closed。
  4. `projects.cjs` SQLite 抛错不缓存 `[]` + 限制 Map 上限；`workspace-service.cjs` 统一 `fs.realpathSync.native`；清理危险空 `catch`。
- **Stage Exit Gate**：
  - 回滚注入测试、Tailscale `100.100.1.2` 探活与唤醒测试、`dshBridgeInstaller` 去重/缺失/损坏测试、`projects.cjs` 防缓存投毒测试全部通过；
  - 隔离 `--hidden-test` 冒烟退出码 `0`，本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**：
  - **完成时间**：2026-12-09
  - **关键变更**：
    - **FR-2D.1（热更回滚与打包修复）**：`hotSwapBackend.cjs` 与 `hot-sync.ts` 独立维护 `backedUp` 标志，一旦 `renameSync(target, bak)` 成功即置 `true`，任一后续步骤（含 `renameSync(tmp, target)`）失败均自动从 `.bak` 还原并上报 `rollbackError`；`controller.cjs:hotSwapBackend` 加 `this.busy = true` 保护防止期间 `onExit` 清空 `publicUrl`；`hot-sync.ts:syncUi` 过滤 `*.test.*` 且仅打包生产依赖 `qrcode`（不再复制 250MB `electron`）；`desktop/package.json` `build.files` 排除 `!src/**/*.test.*`；`ipc.cjs:103` 开发态 APK 默认路径统一为 `apk/debug`。
    - **FR-2D.2（Tailscale VPN 与 DSH 插件）**：`controller.cjs`（`handleSystemResume` + `hubConfigChanged`）、`health-monitor.cjs` 与 `endpoint-probe.cjs` 全链路透传 `allowOverlayVpn`；`desktop/package.json` `extraResources` 纳入 `plugins/anyharness-dsh-plugin`；`dshBridgeInstaller.cjs` 优先定位打包态 `process.resourcesPath/plugins/anyharness-dsh-plugin`、校验 `existsSync(pluginDir)`、损坏 `package.json` fail-closed（`packageJsonMalformed`）、`stripManagedOrIdEntry` 同步清理非托管 `- id: anyharness-dsh-bridge` 条目防重复注册。
    - **FR-2D.3（工作区缓存与路径规范）**：`projects.cjs` SQLite 查询失败时不缓存 `[]` 并为 `agyDbCache` 设 64 上限 LRU；`workspace-service.cjs` 统一使用 `fs.realpathSync.native`。
  - **Exit Gate 实测证据（先红后绿）**：
    - 红测复现：`desktop/src/stage2d-stability.test.cjs` 4/4 失败；
    - 绿测通过：`bun test desktop/src/stage2d-stability.test.cjs desktop/src/services/dshBridgeInstaller.test.cjs desktop/src/network.test.cjs desktop/src/stage1-security.test.cjs` 20/20 pass；隔离 `ANYHARNESS_DESKTOP_HOME` `node desktop/scripts/dev.cjs --hidden-test` exit 0（`temp-exists:False`）；`bun run verify --fast` 10/10 pass。
  - **下一阶段入口**：新窗口开启 `/poteto-mode`，按 `EXECUTION.md` 切片读取并执行 Stage 3–4（1.5 万行死代码清仓 + 契约统一 + 五端单测全面翻绿）。

---

## Stage 3 · 历史大清仓与跨端契约单一事实源

- **必读切片**：`PRD.md#fr-stage3`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. 删除 `cli/src/` 42 个不可达死文件（−6,314L）+ 72MB 非 Windows `ripgrep`/`.node` + 废弃 `ios/`/npm/Homebrew 脚本。
  2. 执行 **D1**（删 4 个零调用连接器抽象，保留 `ConnectorAntiEchoCache`）、**D2**（清退 12 个上游非核心 CLI 命令及 `pingPeer`/`spawnPeer`）、**D3**（移除 Android 半成品 `LanguagePrefs`/`LocaleContexts` 与多余 `appcompat`）。
  3. 全栈清除 8 个已退场 Flavor 死文件与死分支（`shared → hub/cli → android`）、删 `shared/src/index.ts:29` 重复导出、删 Android 死 FCM `core/data/push/*`、核查并清退无调用的 v0.3.0-pi `HarnessTask`/`/api/harness/*`。
  4. 收敛能力单源至 `connectorContract.ts`（修 `dsh` 声明、`SpawnSessionRequestSchema.agent`、删 `cursor-chat-store-status`）；重生成 `shared/fixtures/catalogs/modes.json` 并关闭 Android `CatalogTest.kt` `TODO(K6)`；对齐 Android `Flavors.kt`/`ConnectorContract.kt`/`SyncEvent.kt`；统一 `bridge_ui_mismatch` 小写；补 Socket `/cli` 入口 Zod 与 `PROTOCOL_VERSION` 握手检查。
- **Stage Exit Gate**：
  - `bun run verify --fast --fixtures-verified`（三包 `tsc` 0 错）+ `bun test shared/` + `cd android && .\gradlew.bat --no-configuration-cache :core:protocol:test` 全绿（`CatalogTest` 真实加载 `modes.json` 通过）；
  - 本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**
  - 接续基线为本地 `8bf7fabb`。收尾前运行 `bun run typecheck:hub`，退出码 2，共 144 条 TypeScript 诊断。主要原因是 Hub 仍在引用已从共享契约移除的 Flavor、OpenCode 清理、Pi、Cursor 和 Copilot 接口。
  - 清退上述路由、RPC 转发和专属用例。保留受支持 Flavor 的启动、配置和生命周期覆盖。模型配置入参收敛为字符串或 `null`。修复后 Hub 类型检查退出码 0。
  - `bun run verify --fast --fixtures-verified` 通过 10/10 项，shared、cli、hub TypeScript 均为 0 错。
  - `bun run test:shared` 通过 284 项，`bun test hub/src/socket/stage3SocketContract.test.ts` 通过 3 项，均为 0 失败。
  - Android `:core:protocol:test` 通过。使用 `--rerun` 强制执行同一测试任务，XML 报告为 412 项通过、0 失败、0 跳过，含实际载入 `modes.json` 的 `CatalogTest`。

---

## Stage 4 · 五端测试套件全面翻绿

- **必读切片**：`PRD.md#fr-stage4`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage4`
- **实施清单**：
  1. 清零 `hub/` 剩余过期失败测试（`v41` 迁移、Win SQLite `EBUSY`、`stage1NativeFirst`、`messageService`/`sessions`/`fileTransfer`/`storage`）。
  2. 清零 `cli/` `test:win` 剩余失败测试（Windows `/tmp`、软链权限、`ripgrep` 显式门控等）。
  3. 按 **D4** 更新 `desktop/src/config.test.cjs:486` 双路径断言，实现全部 8 个桌面测试文件 0 失败。
  4. 清零 Android `OkHttpSseTransportTest` 与 `Stage3UxAndUpdateTest` 剩余失败。
- **Stage Exit Gate**：
  - `bun test ./shared/` **0 失败**；
  - `bun test hub/` **0 失败**；
  - `bun run desktop:test`（当前全部 10 文件）**0 失败**；
  - `bun run --cwd cli test:win` **0 失败**；
  - `cd android && .\gradlew.bat --no-configuration-cache :core:protocol:test :core:data:test :app:testDebugUnitTest` **0 失败**；
  - 本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**
  - 起点为 Stage 3 收尾提交 `fae6a1e9`。Shared 初测 0 失败。Hub 初测 84 失败，Desktop 1 失败。CLI 包脚本在 Windows Vitest 初始化时报 `EPERM`，直接用 Node 启动同一套件后复现 61 项失败和 5 个套件加载错误。Android 初测 app 28 失败，core:data debug 1 失败。各失败命令退出码均为 1。
  - Hub 补齐 v26 快速迁移遗漏的读状态字段。Storage、命名空间 RPC、Socket 缓存、消息幂等与空文件拒绝用例按当前契约断言。关闭 SQLite 后再清理临时数据库。
  - Desktop D4 分别以 Codex 会话和 DSH 显式注册覆盖 `~/.codex`，验证隐式扫描排除、显式注册纳入。Android 校验 SSE 游标与 Bearer 请求头，并将启动配置和对话行为用例迁到当前 Flavor。
  - CLI 在 Bun 执行 SQLite 用例，在 Node 执行 Vitest。保留 Windows 目录链接覆盖，文件符号链接权限不足时显式跳过。修复上传临时文件名超长和 Windows 停止路径的同步强制终止。实际执行了 `rg.exe` 用例。
  - Shared `bun run test:shared` 和 `bun test ./shared/` 均为 284 通过、0 失败，退出码 0。仓库根目录的裸筛选 `bun test shared/` 也会收集 `cli/src/codex/shared/`，用 `./shared/` 限定包路径。
  - Hub `bun run test:hub` 和 `bun test hub/` 均为 1,053 通过、0 失败，109 个文件，退出码 0。Desktop `bun run desktop:test` 为 60 通过、0 失败，当前全部 10 个文件，退出码 0。
  - CLI `bun run --cwd cli test:win` 退出码 0。Bun 1 通过、0 失败。Vitest 1,815 通过、0 失败、22 跳过。跳过项包括原有平台或集成条件及需要 Windows 文件符号链接权限的 2 项。
  - Android `.\gradlew.bat --no-configuration-cache :core:protocol:test :core:data:test :app:testDebugUnitTest` 退出码 0。XML 结果为协议 412、数据 debug 215、数据 release 215、应用 debug 602，均为 0 失败、0 错误、0 跳过。包含两个数据变体各 5 项 `OkHttpSseTransportTest` 和应用的 6 项 `Stage3UxAndUpdateTest`。
  - `bun run verify --fast --fixtures-verified` 通过 10/10 项，三个 TypeScript 包均为 0 错。

---

## Stage 5 · 核心巨石拆解重构、R8 验证与注释治理

- **必读切片**：`PRD.md#fr-stage5`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage5`
- **实施清单**：
  1. 拆离 `cli/src/transports/cdp/cdpDomScripts.ts` + 新增纯函数单测 `cdpDomScripts.test.ts`。
  2. 拆离 `hub/src/web/routes/sessionCatalogs.ts` 并收敛重复路由样板。
  3. 拆离 `cli/src/agy/headless/agyDesktopBridgeController.ts`。
  4. 拆解 Android `ChatScreen.kt` 与 `UnifiedSettingsTab.kt`，收口 `WorkbenchTab`/`DirectoriesTab` 重复 API 调用；删重复 `commonmark` 依赖；补齐 `proguard-rules.pro` 并验证 `:app:assembleRelease`。
  5. 删除 Desktop 废弃 `HubSupervisor`/`RunnerSupervisor` 类；对本轮重构文件执行独立 `/no-comments`（`comment-sicko`）与 `/blast-radius` 复核。
- **Stage Exit Gate**：
  - Stage 4 全套五端测试保持 **0 失败** + `cd android && .\gradlew.bat --no-configuration-cache :app:assembleRelease` 通过；
  - `bun run verify --full --android` 退出码 `0`，本地提交并写 Handoff Snapshot。
- **Handoff Snapshot**
  - 起点为 Stage 4 提交 `cfc8374e`。CDP 新增 4 个脚本行为用例，拆分前解析不到独立模块，Vitest 退出 1。拆分后执行生成的脚本，连同受影响 CLI 套件共 87 通过、0 失败。AGY 通过驱动公开入口核对桌面会话创建、预览增长与去重、原生转写替换同一行、关闭解绑。5 个 DOM 脚本构造器与基线逐体比对一致。
  - Hub HTTP 基线：目录抽离前 3 个已有行为用例通过，独立路由用例因模块缺失退出 1。拆分后 4 个用例通过，响应检查覆盖 JWT、命名空间、休眠、Flavor 与原 RPC 错误。Hub 全量 1,057 通过、0 失败。Desktop 将共用工具收进现役 `HostSupervisor`，生产退避与取消测试通过，全量 60 通过、0 失败。
  - Android 公共会话操作红测在抽离前因缺少新入口退出 1，抽离后三项全通过。拆出聊天 composer、对话内容、浮层，设置偏好、网络诊断与行组件，工作台与目录共用归档及置顶操作。独立注释审查覆盖 Android、CLI、Hub、Desktop，保留 Compose 重组、协议身份、原生历史和观察范围约束。
  - Android 基线 `:app:assembleRelease` 在 `:app:minifyReleaseWithR8` 因 Tink 引用的 4 个静态分析注解退出 1。按缺失类型补精确规则并移除重复 CommonMark 声明。运行 `.\gradlew.bat --no-configuration-cache :core:protocol:test :core:data:test :app:testDebugUnitTest :app:assembleRelease` 退出 0。协议 412、数据 debug 215、数据 release 215、App debug 605，均 0 失败、0 错误、0 跳过。实际生成 Release APK 和 R8 mapping，Math 与 Mermaid 的 JS 回调保留原方法名。
  - Windows 门禁基线 `bun run verify --fast --android` 退出 1，直接启动 `gradlew.bat` 返回 EINVAL。通过 `cmd.exe` 调用后，在隔离 home 实跑 `bun run verify --full --android`，16/16 通过、退出 0，覆盖五端单测、三端类型检查和 Electron 隐藏启动。
  - CLI/Hub/Desktop 整合提交为 `5f08c3d9`、`dc43e980`、`038a88b5`。本阶段日志在 `D:/Tools/AnyHarnessDesktop-Delivery/v0.16.0/evidence`。

---

## Stage 6 · 工程杠杆、`no-prose`、真端到端验活与 `v0.16.0` 本地发版交付

- **必读切片**：`PRD.md#fr-stage6`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage6`
- **实施清单**：
  1. 编写 `scripts/deliver-local.ts`（挂 `"deliver"` / `"deliver:hot"`），自动化 Post-Round Delivery 全步骤。
  2. 按 `no-prose` 瘦身 `AGENTS.md`（删已代码化规则与重复版本履历，保持链接有效）。
  3. 落地 `.agents/skills/verify-anyharness/SKILL.md` + `features/README.md` + 4 份真端到端验活手册，并实跑一遍留证且确认零残留。
  4. 升级双端版本至 `v0.16.0`（`desktop/package.json#version = "0.16.0"`、`android/app/build.gradle.kts` `versionName = "0.16.0"`, `versionCode = 17`），运行 `bun run deliver` 完成本地双端构建、同步 `D:\Tools\AnyHarnessDesktop`、刷新 `Desktop\AnyHarness.lnk`、清理全部中间产物；将 `docs/anyharness/versions/v0.16.0/` 标记为 Read-Only 归档并更新 `README.md`/`ROADMAP.md`/`AGENTS.md`，最终做干净的纯本地提交（严禁 `git push`）。
- **Stage Exit Gate**：
  - `verify-anyharness` 4 项真端到端验活全部 PASS 且退出后无残留进程/临时目录；
  - `bun run verify --full --android` 退出码 `0`；
  - `D:\Tools\AnyHarnessDesktop\AnyHarness.exe`、`D:\Tools\AnyHarnessDesktop\resources\updates\android.apk`、`android/app/build/outputs/apk/debug/app-debug.apk` 与 `Desktop\AnyHarness.lnk` 全部就绪，工作区无冗余产物，本地提交干净。
- **Handoff Snapshot**
  - 起点为 Stage 5 提交 `433a99c2`。版本检查先在 Desktop/Android 0.15.1、Android code 16 上退出 1。升级到两端 0.16.0、Android code 17 后退出 0。
  - 交付回归先因新模块缺失退出 1。实际热更 UI 用例随后复现 ASAR 依赖解析失败，退出 1。修复后热更从已安装 ASAR 保留生产依赖，只替换应用源文件和包清单。交付回归共 5 项通过、0 失败。完整与热更入口的 `--dry-run` 均退出 0。热更实测作用于隔离 ASAR 样本。
  - 首次 `bun run deliver` 完成双端构建后在 Windows 显式完整性标签写入处退出 1，原安装保留。复跑退出 0。安装目录、`AnyHarness.exe` 和 `resources/backend/hapi.exe` 的有效 Medium 完整性均经 Windows 安全描述符读取核对，快捷方式目标为 `D:/Tools/AnyHarnessDesktop/AnyHarness.exe`。
  - Android SDK 从实际 APK 读取包名 `run.hapi.companion`、版本 `0.16.0`、`versionCode=17`，签名验证退出 0。构建 APK、归档 APK 和桌面 OTA 副本的 SHA-256 均为 `4a24db8e5ca08ad6da6bcadf4a6695cdd1e92e2b54d8b9f901b36ab38257d59e`。归档的 Windows 安装包为本地未签名 NSIS 构建。
  - `bun run verify:anyharness` 退出 0。真实隔离 Hub 鉴权与 REST/SSE 命名空间边界通过，会话 SSE 实时事件和断线游标补发通过，Electron CDP 实际点击工作目录并切换页面通过，Android 协议/数据/App JVM 套件通过。验活后核对相关进程和临时目录，无残留。
  - 复制 Windows 成品到临时目录，读取 ASAR 内版本为 `0.16.0`，成品 `--hidden-test` 退出 0。交付后的 `bun run verify --full --android` 退出 0，17/17 通过。门禁确认 `desktop/.runtime`、`desktop/dist`、`cli/dist-exe` 和 `.blockmap` 已清理。
  - `AGENTS.md` 从 8,642 字节缩至 3,300 字节，保留阶段切片、人工判断和跨端约束。新增验活技能通过包结构校验。仓库仅创建本地版本标签并归档三件套。裸标签 `v0.16.0` 仍指向上游历史提交，由 `anyharness/v0.16.0` 定位本次交付。
  - Windows 安装包和 Android APK 已归档至 `D:/Tools/AnyHarnessDesktop-Delivery/v0.16.0`。该目录的 `evidence` 保留两阶段的门禁、交付与产物复核日志。Android 验收覆盖 JVM 测试、构建与产物检查。真机交互留待设备验收。
