# AnyHarness v0.16.0 需求规格说明书（PRD · 全项目架构根治、安全封口、大清仓与工程底座升级）

- **文档角色**：`v0.16.0` 功能与非功能需求单一事实源（按 Stage 切片读取）
- **基线版本**：`v0.15.1`（`main @ b5e24c98`，Windows + Android `versionCode = 16`）
- **最近更新**：2026-12-09
- **归档状态**：Read-Only。Windows 与 Android `v0.16.0` 已本地交付，Android `versionCode = 17`。

---

## 全局非功能与工程硬约束 {#nfr-all}

1. **NFR-1（证据优先 · Prove It Works）**：所有 Bug 修复必须先落失败回归测试再修复；每个 Stage 退出门禁必须有真实命令输出与退出码，绝不接受“仅编译通过”或口头自评。
2. **NFR-2（零向后兼容包袱）**：按仓库总则，不为已删除的 8 个历史 Agent Flavor（`claude`/`gemini`/`cursor`/`opencode`/`grok`/`copilot`/`kimi`/`pi`）或旧协议字段保留兼容壳；清理须在同阶段内一次性迁移调用方并删除旧实现。
3. **NFR-3（安全红线零妥协）**：保持 Socket.IO `/cli` 命名空间隔离（`CLI_API_TOKEN:<namespace>`）、Manager 回环鉴权、`RL-1` 目录沙箱、`RL-2` 零明文令牌暴露、`RL-5` 防暴力破解与 `RL-7` 局域网明文拦截。
4. **NFR-4（纯本地仓库与环境隔离）**：严禁 `git push`；所有自动化验证与桌面冒烟必须运行在隔离临时目录（`ANYHARNESS_DESKTOP_HOME` / `HAPI_HOME`），严禁污染宿主机 `%APPDATA%\AnyHarness` 或运行中的 `D:\Tools\AnyHarnessDesktop`。

---

## Stage 0 · 基建止血与统一校验脚本 {#fr-stage0}

- **FR-0.1**：修复 `shared/tsconfig.json` `tsc --noEmit` 缺失 `@types/node` 与 `bun-types` 的构建失败，使 `shared`/`cli`/`hub` 三包类型检查全部 0 错。
- **FR-0.2**：消除 `bun.lock` 中残留的已删包（`@playwright/test`）与 4 个幽灵 workspace（`hapi-docs`/`hapi-push-relay`/`hapi-web`/`hapi-website`）漂移；删除死文件 `cli/.cursorrules` 与根 `package.json` 未使用的 `react-devtools-core`。
- **FR-0.3**：统一根脚本：`typecheck` 纳入 `shared`，`desktop:test` 纳入 `desktop/src/` 全部 8 个测试文件（不再漏跑 6 个）。
- **FR-0.4**：落地确定性校验脚本 `scripts/verify-repo.ts`（`bun run verify`），一次性覆盖结构检查（无 git remote、双端版本号一致、无残余构建产物、`shared/fixtures/**` 保护、`AGENTS.md` 本地链接可达）+ 动态解析 `tsc` + 跨包测试 + 隔离 Electron `--hidden-test` 冒烟。

---

## Stage 1 · 全栈 P0 安全边界与协议不变量封堵 {#fr-stage1}

- **FR-1.1（Hub RPC 命名空间强隔离）**：任何 `CLI_API_TOKEN:<nsA>` 均无法注册、覆盖或劫持 `<nsB>` 的 `sessionRpc`/`machineRpc` 调用。
- **FR-1.2（Hub 管理与鉴权封口）**：`POST /api/host/reload-config` 必须校验 `manager === true` 并对 `envOverrides` 键做白名单限制；登录失败限流器不得盲信客户端可伪造的 `X-Forwarded-For`；`PUT /api/agent-defaults` 强制 `namespace === 'default'` 且原子 `0o600` 写入；启动日志禁止打印明文 `CLI_API_TOKEN`。
- **FR-1.3（媒体与上传安全）**：`/sessions/:id/generated-images/:imageId` 对 `image/svg+xml` 强制 `Content-Disposition: attachment` + `Content-Security-Policy: sandbox` 且限制响应体积 ≤10 MiB；文件上传在 Hub 边界净化 `filename` 防止路径穿越。
- **FR-1.4（Hub 内存版本单调性）**：`SessionCache.applySessionPatch` 拒收旧版本/等版本 `metadata`/`agentState`/`todos`/`teamState` 覆盖；Socket handler 广播持久化后的 `result.value` 而非原始入参。
- **FR-1.5（Desktop 秘密与沙箱封口）**：`controller.snapshot()` 不向渲染进程暴露明文 `cloudflaredToken`（仅提供布尔标记 `hasCloudflaredToken`）；`setTheme` 走原子 `0o600` 写入；回环控制接口 `/internal/agy-bridge/relaunch` 与 `/internal/hot-swap-backend` 强制执行 `RL-1` 目录沙箱与 `staging/` 路径约束；收紧 `index.html` CSP 与 `escapeHtml`。
- **FR-1.6（Android SSE RL-7 合规）**：`OkHttpSseTransport` 复用 `HubSession.baseClient`（继承 `CleartextLanOnlyInterceptor` 与设备头），并在 `HubGraph.close()` 正确释放连接池与 Dispatcher。

---

## Stage 2 · 全端稳定性、并发竞态、内存泄漏与核心性能根治 {#fr-stage2}

### Stage 2A · Android 稳定性、FGS 解耦与 Compose 性能 {#fr-stage2a}
- **FR-2A.1（v0.15.1 F1/F2 闭环）**：根治 `ChatViewModel.start()` 无限 collector 阻塞 `initJob?.join()` 导致的 `markEntered()` 永久死锁；根治空闲发信在 Hub SSE 回显早于 `messages-consumed` 时消息瞬间从正文流消失的闪烁；消除构造期同步 `buildUiState()` 与 `pipelineDispatcher` 的并发缓存写竞态。
- **FR-2A.2（SSE 订阅引用计数）**：`SseEngine` 对会话订阅实行引用计数与闲置游标回收，关闭或切走 `TaskCapsule` 不得掐断 `ChatScreen` 的活跃 SSE 流。
- **FR-2A.3（FGS 与保活解耦）**：设置页关闭「启用灵动岛悬浮窗」仅卸载悬浮窗，不停止后台保活；`ACTION_STOP` 不强升 FGS；后台拉 FGS 异常不锁死 `lastKeepAliveEdge`；`swapActiveHub` 先落盘 `lastSeenStore` 再关闭旧图；`AndroidNetworkMonitor` 防 OEM 异常；后台暂停 Wi-Fi 探测循环。
- **FR-2A.4（Compose 重组与内存/缓存治理）**：消除 `ChatScreen` 每键入字符触发整棵 `ChatTranscript` 重组的风暴；合并 `DataStoreChatDrafts` 双去抖并移除 `GlobalScope`；`AppCacheInventory.clearAll()` 走 OkHttp `imageCache.evictAll()` 防磁盘缓存损坏 + 启动 TTL 清理；1440px 预览器按目标尺寸精准解码、加缩略图 `LruCache`、缩放为 `1f` 时放行左右翻页；`WorkbenchTab` 补 `releaseDetail()`；`SessionDiffPanel` 全部展开限制并发。

### Stage 2B · CLI `hapi host` 事件循环与三连接器稳态 {#fr-stage2b}
- **FR-2B.1（Host 事件循环解阻与 Win32 合规）**：消除统一单进程 `hapi host` 热路径中的全部 `spawn.sync`（避免 Hub 卡死 200ms–10s）；修复 `isRunnerCommand()` 识别 `hapi host`；热重载白名单补齐 `HAPI_DSH_ACP_ARGS_JSON`、`DSH_HOME`、`HAPI_CODEX_APP_SERVER_BIN`；补全 `worktree.ts` / `isLinkedGitWorktree.ts` 的 `windowsHide: true` 与 `validateWorkspaceDirectory` 尾斜杠 junction 边界处理；补齐 `~\` 展开与优雅关闭超时保护。
- **FR-2B.2（AGY F3/F4/F5 + CDP 并发）**：`runAgy.ts` 消除独立权限闭包覆写，保证桌面端拒绝回滚与桌面→手机状态同步不被后续切模型冲掉；`electronCdpTransport.ts` 清稿失败显式报错保护草稿、读写兼容 `<textarea>`/`.value`、可见输入框数 `!== 1` 严禁假阳性确认；串行化 `connect/disconnect` 防僵尸 Socket；重连挂载 observer 失败禁止谎报 `reconnected`；`agyHeadlessDriver` 保护桌面端主动发起的回合不被闲置休眠误杀。
- **FR-2B.3（ACP / Codex / `apiSession`）**：修复 `AcpSdkBackend.initialize` 失败后死通道锁死与重试不重建，修复 `AcpStdioTransport.onClose` 晚注册漏回调；`codexAppServerClient` 合理化 RPC 超时、补 WS close reject 并接通 `reconcileIndeterminateUserTurn()`；`codex/shared/root.ts` 无限 1s 重连改有界退避 + 归档退出 + 补 Codex 闲置休眠；`apiSession.ts` Win32 改优雅清理退出而非自发 `SIGTERM`，重连先 `refreshMetadata()` 再发 `session-alive`。

### Stage 2C · Hub 存储、内存泄漏与 SSE/同步并发 {#fr-stage2c}
- **FR-2C.1（SQLite v41 与原生优先一致性）**：删除 3 张零调用死表（`events`、`event_links`、`users` + `userStore.ts`/`users.ts`），将 `queue_operations` 纳入 `REQUIRED_TABLES`（总逻辑表降至 13 ≤15）；迁移按步包事务并递增 `user_version`，修 `v26` 双跑与迁移后漏清 FTS5 索引；`addMessage()` `MAX(seq)` 入事务且对原生优先 Agent 跳过 FTS5 污染；`purgeLegacyNonQueuedMessages` 改 SQL/流式防 OOM；`deleted_local_sessions` 加 TTL；原生会话导出走 `NativeTranscriptReader`。
- **FR-2C.2（内存泄漏与热路径死扫描封堵）**：删除已退场 `opencode` 在每次发消息时触发的全表 `sessions` 扫描；为 `LiveStreamBuffer` 接入 `clearSession()` + LRU/TTL；为 `fileUsageCache`、`capabilitiesCache` 设上限与清理；`sessionCache` 删除/合并补清残留 Map；`syncEngine.stop()` 清理全部缓存与定时器。
- **FR-2C.3（SSE 与同步并发）**：确保首次连接 `connection-changed` 必先于实时广播且广播仅序列化一次 JSON；为 `getSessionCapabilities` SWR 刷新加单飞锁；`LocalSessionSynchronizer.syncLocks` 区分同步选项并记录错误；关键静默 `catch {}` 改限频告警 + 诊断计数。

### Stage 2D · Desktop 热更新回滚、Tailscale VPN 与插件修复 {#fr-stage2d}
- **FR-2D.1（热更新与打包回滚安全）**：修复 `hotSwapBackend.cjs` 与 `hot-sync.ts` 的 `.bak` 回滚漏洞，防止替换失败删除 `hapi.exe`/`app.asar`；修复 `controller.hotSwapBackend` 被 `onExit` 清空 `publicUrl`；修复 `hot-sync --ui` 误拷 250MB `electron` 与测试文件、`desktop/package.json` 打包排除 `!src/**/*.test.*`；统一开发/打包态 OTA APK 默认路径。
- **FR-2D.2（Tailscale VPN 与 DSH 插件）**：修复 `allowOverlayVpn`（`100.64/10`）在睡眠唤醒、热切换与 `endpoint-probe.cjs` 的 3 处断链；将 `anyharness-dsh-plugin` 纳入 `extraResources`、补 `existsSync` 校验、修复非托管 `- id:` 重复注入与坏 `package.json` fail-closed。
- **FR-2D.3（工作区缓存与错误处理）**：`projects.cjs` 遇到 `SQLITE_BUSY` 不缓存空数组、限制模块 Map 大小；`workspace-service.cjs` 统一 `fs.realpathSync.native`；关键空 `catch` 补日志或显式反馈。

---

## Stage 3 · 历史包袱大清仓与跨端契约单一事实源 {#fr-stage3}

- **FR-3.1（CLI 巨量死代码与 72MB 废资产清仓）**：删除 42 个 100% 不可达生产文件（−6,314L）+ 非 Windows `ripgrep` 压缩包与未用 `ripgrep.node`（−72MB）+ 废弃 `ios/` / npm / Homebrew 脚本。
- **FR-3.2（锁定决策 D1/D2/D3 落地）**：
  - **D1**：删除 4 个零运行时调用的幽灵连接器抽象（`codexDaemonBridge.ts`、`localPluginBridgeTransport.ts`、`acpGeneric.ts`、未用的 `ConnectorRegistry`，保留被 `agyCdpBridge.ts` 实际使用的 `ConnectorAntiEchoCache`）。
  - **D2**：清退 12 个上游非核心 CLI 命令及 `pingPeer`/`spawnPeer`（−4,458L），只保留 AnyHarness 主力命令。
  - **D3**：移除 Android 半成品多语言切换（`LanguagePrefs`/`LocaleContexts` 及多余 `appcompat` 依赖），统一高质量中文界面。
- **FR-3.3（全栈清退 8 个已退场 Flavor 残留）**：按 `shared → hub/cli → android` 顺序清理死文件与死分支、删 `shared/src/index.ts` 重复导出、删 Android 死 FCM `core/data/push/*`；核查 v0.3.0-pi `HarnessTask`/`/api/harness/*` 无活调用即退场。
- **FR-3.4（跨端契约单源与黄金样本自动化）**：以 `connectorContract.ts` 为能力单一事实源，修 `dsh` 配置声明矛盾与 `SpawnSessionRequestSchema.agent`，移除死能力 `cursor-chat-store-status`；重新生成 `shared/fixtures/catalogs/modes.json` 并关闭 Android `CatalogTest.kt` `TODO(K6)`；补齐 Android `Flavors.kt` / `ConnectorContract.kt` / `SyncEvent.kt` 缺失字段；统一 `APP_ERROR_CODES`（`bridge_ui_mismatch` 小写）并补齐 Socket `/cli` 入口 Zod 校验与 `PROTOCOL_VERSION` 握手检查。

---

## Stage 4 · 五端测试套件全面翻绿 {#fr-stage4}

- **FR-4.1**：全仓 5 个端/包的自动化测试套件全部达到 **0 失败**（`shared`、`hub` 30→0、`desktop` 全部 8 文件 52/52、`cli` `test:win` 86→0、`android` `:core:protocol`/`:core:data`/`:app` 4→0）。
- **FR-4.2（锁定决策 D4）**：保留 `v0.14.0` Stage 2 对 DSH `workspace.json` `explicitWorkspace: true` 的既有产品语义，同时更新 `desktop/src/config.test.cjs` 显式覆盖两条路径（隐式扫描排除 `~/.codex`，DSH 显式注册纳入 `~/.codex`）。

---

## Stage 5 · 核心巨石拆解重构、R8 验证与注释治理 {#fr-stage5}

- **FR-5.1（零行为变更巨石拆解）**：按天然低耦合边界拆解 `electronCdpTransport.ts`（抽 `cdpDomScripts.ts`）、`hub/src/web/routes/sessions.ts`（抽 `routes/sessionCatalogs.ts`）、`agyHeadlessDriver.ts`（抽 `agyDesktopBridgeController.ts`）、Android `ChatScreen.kt` 与 `UnifiedSettingsTab.kt`（收口 `WorkbenchTab`/`DirectoriesTab` 重复 API 逻辑）；删除 Desktop 废弃的 `HubSupervisor`/`RunnerSupervisor` 死类。
- **FR-5.2（Android Release R8 就绪）**：补全 `proguard-rules.pro` 混淆保留规则，清理 `app/build.gradle.kts` 重复 `commonmark` 依赖，验证 `:app:assembleRelease` R8 构建通过。
- **FR-5.3（独立注释审查）**：对本轮重构热点执行独立 `/no-comments`（`comment-sicko`）清理，只删无信息量复述注释，保留协议/红线/Why 注释。

---

## Stage 6 · 工程杠杆、规则瘦身、真端到端验活与本地发版交付 {#fr-stage6}

- **FR-6.1（一键本地交付脚本）**：落地 `scripts/deliver-local.ts`（`bun run deliver` / `deliver:hot`），自动化版本号核验、全量门禁、APK + `hapi.exe` + Electron 打包、同步 `D:\Tools\AnyHarnessDesktop`（Medium 完整性）、刷新 `Desktop\AnyHarness.lnk` 与清理全部中间产物。
- **FR-6.2（`AGENTS.md` `no-prose` 瘦身）**：移除已编码进 `verify-repo.ts` 与 `deliver-local.ts` 的文字约束和重复版本履历，精简 ~50%。
- **FR-6.3（项目真端到端验证技能）**：落地 `.agents/skills/verify-anyharness/SKILL.md` 及 4 份特征手册，实跑一遍隔离 Hub + 隔离 Electron CDP + Android 协议一致性全量验活并确认零进程/文件残留。
- **FR-6.4（收尾交付与归档）**：完成 `v0.16.0`（`versionCode = 17`）双端本地发版交付、清理中间产物、归档 `v0.16.0` 三件套为 Read-Only 并更新 `README.md`/`ROADMAP.md`/`AGENTS.md`（纯本地提交，绝不 `git push`）。
