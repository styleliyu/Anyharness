# AnyHarness v0.14.0 分阶段执行手册（EXECUTION · 全链路稳态加固、干净双向同步与秒级热更新）

- **文档角色**：`v0.14.0` 第一实现权威与阶段门禁（**前置：`v0.13.0` 已发布归档**）
- **触发口令**：**「开始 v0.14.0」**
- **状态**：已发布并归档（Read-Only · `v0.14.0` 双端发版交付完成）
- **最近更新**：2026-12-06
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 前置基线：工作区第一轮现场热修快照（已就位，避免返工） {#baseline-hotfix}

> 以下 14 个未提交修改已在 `v0.13.0` 发版后的现场排障中落地，作为 `v0.14.0` Stage 0 起点保留并在此基础上演进：
> - **AGY CDP 初版对齐**：`cli/src/connectors/agy/{cdpSelectors.ts,agyCdpBridge.ts}`、`cli/src/transports/cdp/electronCdpTransport.ts`、`cli/src/agy/headless/agyHeadlessDriver.ts`（适配 Antigravity 2.38.x `127.0.0.1` target、`/c/<uuid>` 匹配与 `AgyCdpBridge` 接线；注意 Stage 1–2 将进一步加上**桌面身份不可变锁**与**零双存快照替换**）。
> - **DSH `.cmd` Shim 与目录对齐**：`cli/src/utils/safeSpawn.ts`、`cli/src/agent/backends/acp/AcpStdioTransport.ts`、`cli/src/dsh/{utils/dshBackend.ts,dshRemoteLauncher.ts}`、`desktop/src/{config.cjs,controller.cjs}`（保留 Electron-as-Node `ELECTRON_RUN_AS_NODE=1`/`cli.js`、`DSH_HOME` 对齐 `~/.dsh`、允许热重载 `DSH_HOME`）。
> - **Android 错误可见性与崩溃止血**：`android/app/src/main/kotlin/app/hapi/companion/feature/chat/{ChatUiModels.kt,ChatQueueController.kt,ChatScreen.kt,blocks/AgentEventBlockView.kt}`（透传 HTTP 错误详情、移除导致 Compose 崩溃的动态 `maxLines` `SelectionContainer`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 双通道网络稳态（共享连接池 + LAN 自动热升舱）、SSE 20s 心跳、发信单请求原子唤醒与 `localId` 幂等、公网绕行代理诊断 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | 三大 Agent 连接器防呆（AGY 桌面身份锁 + 桌面新建窗口 + 远程重挂 `9333`、DSH ACP 抗噪与自动续接、Codex 断连对账）与宿主 Runner 温控 | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2** | 单一事实源双向同步（AGY 零双存全量快照 + `transcript.jsonl` 增量监听）、AGY/DSH 系统噪音净化、删除墓碑表（`v39→v40`）与 DSH 全窗口补齐 | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **Stage 3** | 秒级增量热更新（Desktop `hot-sync` + 原子回滚、Android 局域网/公网同版指纹 OTA + 进度条）与手机端 UX 收口（步骤卡片、模型胶囊、筛选新建联动、设置页二级折叠） | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done |
| **Stage 4** | 真实场景端到端验活（测试会话自动清零）、`v0.14.0`（`versionCode = 14`）双端发版交付与文档归档 | [PRD#fr-stage4](PRD.md#fr-stage4) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage4](DESIGN.md#arch-stage4) | Done |

---

## Stage 0 · 双通道网络稳态、SSE 心跳与发信幂等

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 改造 `android/core/data/src/main/kotlin/app/hapi/data/net/EndpointRouter.kt`：复用共享 `OkHttpClient` 连接池，新增 Wi-Fi 态低频退避 LAN 自动热升舱（带防抖防乒乓）。
  2. 改造 `android/core/data/src/main/kotlin/app/hapi/data/sse/SseEngine.kt` 及 `HubGraph` 接线：监听 `onRouteSwitched` 平滑重连 SSE 并保留 per-key 游标实现 `resume: ok`。
  3. 调整 `hub/src/sse/sseManager.ts` 默认心跳间隔 `30_000 → 20_000`。
  4. 改造 `hub/src/web/routes/messages.ts`、`SyncEngine` 与 `ChatQueueController.kt`：唤醒后采纳 `resumed.sessionId`、加 per-session single-flight `resumeSession` 锁、强化 `localId` 幂等去重、手机休眠发信合并为单次请求。
  5. 增强 `desktop/src/health/health-monitor.cjs` 与 `endpoint-probe.cjs`：回环/局域网探测绕过系统代理；公网连续 `> 800ms` 时输出 `cloudflared.exe` 直连（Direct）分流诊断建议。
- **Stage Exit Gate**：
  - 定向单测：`EndpointRouter` 连接池复用 + `PUBLIC → LAN` 自动升舱防抖；`messages.ts` 并发休眠唤醒合并 + 新 `sessionId` 路由 + `localId` 幂等去重；`SSEManager` `20s` 心跳；`health-monitor` 高延迟代理提示；
  - 相关包 `tsc --noEmit` 通过。
- **Handoff Snapshot**：
  - 已完成 `EndpointRouter.kt` 共享 `OkHttpClient` 连接池与 `startLanUpgradeLoop`（`30s→60s→120s` 退避 + 2 次连续确认 + `15s` 驻留防抖），并在 `HubGraph.kt` 接线启动；`SseEngine.kt` 新增 `requestReconnectAll()` 保留游标平滑重连。
  - `sseManager.ts` 与 `startHub.ts` 默认心跳调整为 `20_000ms`（支持 `HAPI_SSE_HEARTBEAT_MS` 覆写）。
  - `sessionLifecycleService.ts` 单飞锁按 `${namespace}:${sessionId}` 隔离；`messageService.ts` 对重复 `localId` 严格去重不重复下发 CLI；`messages.ts` 采纳 `resumed.sessionId` 并返回 `{ ok, sessionId, deduplicated? }`；Android `SendMessageResponse` / `ChatQueueController.kt` 无缝迁移被替换会话的乐观行与草稿。
  - `endpoint-probe.cjs` / `hub-client.cjs` 对回环与私有局域网 HTTP 使用 `node:http` 绕过系统代理；`health-monitor.cjs` 连续 2 次公网 RTT `> 800ms` 输出 `cloudflared.exe` Direct 分流提示。
  - 门禁通过：`hub` `tsc --noEmit`、`sseManager.test.ts`、`messages.test.ts`、`aliveEvents.test.ts`、`desktop/src/network.test.cjs`、`:core:data:testDebugUnitTest --tests EndpointRouterTest`。

---

## Stage 1 · 三大 Agent 连接器防呆、宿主温控与远程自救

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. **AGY**：在 `cli/src/agy/headless/agyHeadlessDriver.ts` 落地桌面身份不可变锁（`isDesktopPinnedSession` 断 `9333` 严禁覆写 `agySessionId`，抛出 `AGY_DESKTOP_BRIDGE_OFFLINE`）；在 `cdpClient.ts` / `electronCdpTransport.ts` 增加 WS 自动重连 + target 重发现、修复软拒绝正则、新增经 CDP 新建桌面自由/项目对话并绑定 `/c/<uuid>`。
  2. **远程一键重挂 `9333`**：扩展 `desktop/src/services/antigravityBridge.cjs`、`desktop/src/health/health-monitor.cjs`（仅告警不自动杀进程）、桌面设置开关 `allowRemoteAgyBridgeRelaunch`、Manager 回环端点与 Hub 鉴权路由 `POST /api/machines/:machineId/agy-bridge/relaunch`（强制二次确认 + 活跃回合拦截 + 先温和关闭后启动验活 + 超时二次确认强清卡死托盘）。
  3. **DSH**：在 `cli/src/agent/backends/acp/AcpStdioTransport.ts` 忽略 `initialize` 前非 JSON 启动横幅；在 `cli/src/dsh/dshRemoteLauncher.ts` 实现回合间子进程退出检测与自动重拉起 + `session/load` 续接。
  4. **Codex**：在 `cli/src/codex/codexAppServerClient.ts` 及上层 driver 为 `INDETERMINATE` 传输闪断补齐重连后 `thread/read` 对账，防止重复提交回合。
  5. **宿主温控**：补齐 Hub RPC 假死探针与僵尸句柄清理；Runner 增加可配置闲置休眠回收（默认 `30min`）。
- **Stage Exit Gate**：
  - 定向单测：AGY 桌面会话 `9333` 断开时不改写 UUID 且返回 `409 AGY_DESKTOP_BRIDGE_OFFLINE`；软拒绝正则不误匹配 `"it"`；`relaunchAntigravityWithBridge` 温和关闭/活跃回合拦截/禁 `9222`；DSH 握手前横幅忽略与回合间重连；Codex `INDETERMINATE` `thread/read` 对账；
  - `cli` / `hub` `tsc --noEmit` 与 `desktop` 相关单测通过。
- **Handoff Snapshot**：
  - AGY：`agyHeadlessDriver.ts` 新增 `isDesktopPinnedSession`、`AgyDesktopBridgeOfflineError`（`9333` 离线严禁覆写 `agySessionId` 或回落 `agy.exe`）与精确软拒绝正则 `matchAgySoftDenyTool`；`cdpClient.ts` / `electronCdpTransport.ts` / `agyCdpBridge.ts` 补齐 WS 退避重连（`300ms→1s→3s` + `/json/list` 重发现）与经 CDP 新建桌面自由/项目对话并捕获 `/c/<uuid>`。
  - 远程重挂 `9333`：`antigravityBridge.cjs` 新增 `relaunchAntigravityWithBridge`（强制二次确认、校验 `allowRemoteAgyBridgeRelaunch`、禁 `9222`、活跃回合拦截、先无 `/F` 温和关闭等待 `≤6s`，超时返回 `requiresForceConfirm: true` 仅显式勾选后 `/F /T` 清理再验活）；`health-monitor.cjs` 心跳被动监测仅告警不杀进程；`controller.cjs` 新增 `127.0.0.1` Bearer 鉴权回环控制端点；`machines.ts` 新增 `POST /api/machines/:id/agy-bridge/relaunch`；`messages.ts` + `syncEngine.ts` 在发信前/报错时返回 `409 AGY_DESKTOP_BRIDGE_OFFLINE`。
  - DSH / Codex / 温控：`AcpStdioTransport.ts` 握手前忽略非 JSON 启动横幅（上限 20 行，握手后严格校验，Cursor `agent` 保持严格）；`dshRemoteLauncher.ts` 实现回合间子进程退出检测与自动重连续接；`codexAppServerClient.ts` / `queue.ts` / `root.ts` 补齐 `INDETERMINATE` `thread/read` 对账；`rpcGateway.ts` + `syncEngine.ts` 新增 `1500ms` 假死探针与僵尸会话清理；`runnerLifecycle.ts` 新增 `startIdleSleepMonitor`（默认 `30min`，`HAPI_RUNNER_IDLE_SLEEP_MS=0` 可禁用）并接入 AGY/DSH。
  - 门禁通过：`cli` / `hub` `tsc --noEmit`、`stage1Hardening.test.ts`（9/9）、`agyHeadlessDriver.test.ts`、`agyBridgeRelaunch.test.ts`、`desktop/src/ipc.test.cjs`、`desktop/src/config.test.cjs`。

---

## Stage 2 · 单一事实源双向同步、删除墓碑与 DSH 全窗口补齐

- **必读切片**：`PRD.md#fr-stage2`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. 改造 `electronCdpTransport.ts` / `agyCdpBridge.ts` / `agyHeadlessDriver.ts`：窄域 `MutationObserver`（`[data-testid="conversation-view"]`），剔除 `.sr-only` / 思考计时 / 折叠工具块，仅发送 `live: true` 全量干净快照替换（彻底移除 `prev + delta` 拼接与 `live: false` 落盘）。
  2. 实现 `AgyTranscriptWatcher`：按 byte offset 增量监听 `~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`，实时广播权威完整 Markdown（`PLANNER_RESPONSE`）与 `UPDATE_STEPS` 并替换临时预览。
  3. 抽取共用净化器接入 `hub/src/sync/nativeTranscriptReader.ts` 与 `cli/src/modules/common/localAgentSessions.ts`：剥离 AGY `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` / `@...hapi-blobs...`；过滤 DSH `Current runtime context.` / `<system-reminder>` / `<available_skills>` 系统注入气泡。
  4. Hub SQLite Schema 升级 `v39 → v40`（`hub/src/store/index.ts`），新增 `deleted_local_sessions` 表（14 → 15）与 `migration-v40.test.ts`；删除会话时写入墓碑，`localSessionSync.ts` 跳过命中墓碑且无真实新用户消息的本地会话。
  5. 补齐 DSH 发现：`localAgentSessions.ts` 合并读取 `session_projcache/sessions/*.json`、`session_projcache.json` 与 `.zstd` 回退 `cwd`；桌面工作区发现纳入 `~/.dsh/storages/workspace.json`（涵盖 `.codex` 等项目）。
- **Stage Exit Gate**：
  - 定向单测：`migration-v40.test.ts` + 墓碑防复活（含 mtime 抖动不误复活、真实新用户消息可重现）；AGY/DSH 文本净化器样本覆盖；DSH 分片 `sessions/*.json` + `workspace.json` 发现；AGY CDP 全量快照不重复拼接且零 SQLite 双存；
  - `cli` / `hub` `tsc --noEmit` 通过。
- **Handoff Snapshot**：
  - AGY 零双存同步：`electronCdpTransport.ts` 将 `MutationObserver` 严格锁定 `[data-testid="conversation-view"]`，克隆提取节点移除 `.sr-only` / `worked-for-collapsible` / `tool-group-collapsible` / 思考计时器，输出 `mode: 'replace'` 全量快照；`agyCdpBridge.ts` 与 `agyHeadlessDriver.ts` 移除 `prev + delta` 拼接与 `live: false` SQLite 落盘；新增 `cli/src/connectors/agy/agyTranscriptWatcher.ts` 按 byte offset 增量监听 `transcript.jsonl` 广播权威 Markdown（`PLANNER_RESPONSE`）与 `UPDATE_STEPS`。
  - 文本净化：新增 `shared/src/transcriptSanitizer.ts`（`sanitizeAgyUserText`、`isDshSystemInjectedUserMessage`、`sanitizeDshUserText`）并在 `nativeTranscriptReader.ts`、`localAgentSessions.ts`、`localSessionSync.ts` 共用；顺带修复 `scanSingleAgyHome` 缺少 `await statFingerprint(...)` 的缓存失效问题。
  - 删除墓碑（`v39→v40`）：`hub/src/store/index.ts` 升级 `SCHEMA_VERSION = 40`、`REQUIRED_TABLES`（15 张）新增 `deleted_local_sessions`；`sessions.ts` `deleteSession` 同事务写入墓碑（`nativeModifiedAt` 优先取原生 `localSessionMirror.modifiedAt` 避免被 `updated_at` 抬高）；`localSessionSync.ts` 跳过命中墓碑会话，仅当 `modifiedAt > nativeModifiedAt + 60s` 且新用户消息 SHA-256 变化时复活并清墓碑。
  - DSH 全窗口与工作区：`localAgentSessions.ts` 合并读取 `session_projcache/sessions/*.json`、`session_projcache.json` 与 mtime 缓存 `.zstd` 回退 `cwd`；`desktop/src/services/projects.cjs` 纳入分片缓存并放行 `~/.dsh/storages/workspace.json` 显式注册目录（如 `~/.codex`）。
  - 门禁通过：`cli` / `hub` `tsc --noEmit`、`migration-v40.test.ts`、`migration-v38.test.ts`、`stage2Sync.test.ts`、`agyCdpBridge.test.ts`（12/12）。

---

## Stage 3 · 秒级热更新双端闭环与手机端 UX 收口

- **必读切片**：`PRD.md#fr-stage3`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. **电脑端增量热更**：新建 `desktop/scripts/hot-sync.ts`（`--backend` / `--ui` / `--apk` / `--all`），并在桌面端补齐受控热替换动作（停 `hostSupervisor` → `.bak` 备份 → `.tmp` 原子替换 `hapi.exe` → 验活失败自动回滚 `.bak`）。
  2. **Hub 更新清单**：更新 `hub/src/web/routes/updates.ts` 与 `desktop/scripts/prepare-resources.ts`，补充可选 `builtAt` 与 `notes`（保持 `updateProtocol: 1`）。
  3. **Android 一键 OTA**：改造 `android/app/src/main/kotlin/app/hapi/companion/feature/update/AppUpdatePanel.kt` 与设置页提示：放开 `HubUrls.isPrivateIpv4` 私有局域网 HTTP、读取 `sourceDir` 计算并缓存当前 APK `sha256` 支持同版指纹判新（仍拒收降级与不同签名）、增加下载字节进度条与取消。
  4. **Android 聊天与设置 UX**：
     - 新增 `StepProgressCard.kt` 渲染 AGY `update_steps`；
     - 同步 AGY 真实桌面模型名并格式化 DSH JSON 模型 ID（`DeepSeek-V4-Pro` / `DeepSeek-V4.1-Flash`）；
     - 工作台与工作目录单一筛选态下点击 `+ 新窗口` 自动预选对应 Agent；
     - 重构 `UnifiedSettingsTab.kt` 将 `灵动岛与保活`、`提醒与通知`、`外观与排版` 折叠为摘要入口行 + 二级页面/弹层；
     - `ChatScreen.kt` 消费 `AGY_DESKTOP_BRIDGE_OFFLINE` 渲染确认式「在电脑上重挂调试端口（9333）」自救卡片（含卡死托盘二次确认与草稿保留）。
- **Stage Exit Gate**：
  - 定向校验：`hot-sync` 原子替换与回滚单测；`updates.ts` manifest 校验；Android `:app:compileDebugKotlin` 及更新判新/模型格式化/设置折叠相关单测通过。
- **Handoff Snapshot**：
  - 电脑端增量热更：新增 `desktop/src/services/hotSwapBackend.cjs`（`hotSwapBackendExecutable` 停 `hostSupervisor` → `.tmp` 拷贝 → `.bak` 备份 → 原子替换 → 重启验活 ≤15s → 失败自动回滚 `.bak` 且不碰 `desktop.json`/`hapi.db`；`atomicPublishAndroidUpdate` 原子发布 APK 与 `manifest.json`）与 `desktop/scripts/hot-sync.ts`（`--backend`/`--ui`/`--apk`/`--all`/`--skip-build`/`--notes`）；`controller.cjs` / `ipc.cjs` / `preload.cjs` 新增回环 `POST /internal/hot-swap-backend` 与 IPC `hot-swap-backend`。
  - Hub 清单与 Android OTA：`hub/src/web/routes/updates.ts` 与 `prepare-resources.ts` 扩展可选 `builtAt`/`notes`（保持 `updateProtocol: 1`）；`AppUpdatePanel.kt` 抽出纯策略 `AppUpdatePolicy`（仅放行 HTTPS 与 `HubUrls.isPrivateIpv4` 私有局域网 HTTP、缓存 `sourceDir` SHA-256 支持同 `versionCode` 指纹热更、严禁降级与异签），新增字节下载进度条与取消下载，并由 `UnifiedSettingsTab.kt` 优先传入活跃局域网 `routeState?.activeUrl`。
  - 手机端 UX 收口：新增 `StepProgressCard.kt` 渲染 AGY `update_steps`；`shared/schemas.ts` / `agyHeadlessDriver.ts` / `SessionMetadata.kt` / `SessionCapabilityController.kt` 同步 AGY 桌面模型名（`agySelectedModel`），新增 `ModelLabelFormatter.kt` 美化 DSH JSON 元组模型名（`DeepSeek-V4-Pro` / `DeepSeek-V4.1-Flash`）；`HomeScreen.kt` + `QuickNewWindowSheet.kt` 在单一 Agent 筛选态点击 `+ 新窗口` 自动预选对应 Agent；`UnifiedSettingsTab.kt` 将保活/灵动岛、提醒通知、外观排版折叠为「02 · 偏好与系统行为」摘要行 + 二级 `ModalBottomSheet`；`ChatQueueController.kt` / `ChatViewModel.kt` / `ChatScreen.kt` / `HapiApi.kt` 落地 `AGY_DESKTOP_BRIDGE_OFFLINE` 状态卡 + 确认式「在电脑上重挂调试端口（9333）」及卡死托盘二次确认（草稿全程保留）；同时修复 `HubGraph.kt` `startLanUpgradeLoop` 命名参数。
  - 门禁通过：`cli` / `hub` `tsc --noEmit`、`desktop/src/hot-sync.test.cjs` + `hub/src/web/routes/updates.test.ts`（6/6）、Android `:app:compileDebugKotlin` + `Stage3UxAndUpdateTest`（BUILD SUCCESSFUL）。

---

## Stage 4 · 真实场景端到端验活、`v0.14.0` 双端发版与归档

- **必读切片**：`PRD.md#fr-stage4`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage4`
- **实施清单**：
  1. 提升全仓版本号至 `0.14.0`（Android `versionCode = 14`、`versionName = "0.14.0"`）。
  2. 构建双端包并执行**真实环境端到端实测**（不跑低收益冗长 mock 全量套件）：
     - 局域网/公网探测与自动升舱、SSE `20s` 心跳；
     - AGY 桌面断 `9333` 身份不覆写 + 远程重挂 `9333` + 实发消息零复读/完整 Markdown/`update_steps` 卡片 + 桌面新建窗口；
     - DSH 全窗口（含 `.codex`）发现 + 噪音过滤 + 模型名美化 + ACP 续聊；
     - Codex 真实会话加载与状态同步；
     - 删除会话刷新不复活；
     - `hot-sync --backend` / `--apk` 实测与 Android OTA 清单/局域网下载校验；
     - 筛选态 `+ 新窗口` 预选与设置页二级折叠目视检查。
  3. **实测零残留清理**：删除所有冒烟测试生成的临时会话（`~/.dsh`、`~/.gemini/antigravity*`、`hapi.db` 对应行与墓碑测试项），核对用户会话列表干净。
  4. 执行 `AGENTS.md` Post-Round Delivery Routine：同步至 `D:\Tools\AnyHarnessDesktop`（Medium 完整性刷新 `C:\Users\11476\Desktop\AnyHarness.lnk`）、清理 `desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`.blockmap` 等中间产物，输出可点击 Android APK 路径。
  5. 归档 `v0.14.0` 三件套为只读并更新 `docs/anyharness/README.md`、`docs/anyharness/ROADMAP.md`、`AGENTS.md`。
- **Stage Exit Gate**：
  - 所有真实场景验活通过、临时测试会话 100% 清零、双端交付包就位且无中间构建垃圾残留。
- **Handoff Snapshot**：
  - 版本升级与双端打包：`desktop/package.json` 升至 `0.14.0`、`android/app/build.gradle.kts` 升至 `versionCode = 14` / `versionName = "0.14.0"`；完成 Android Debug APK（`21,330,864 B`，`sha256: 02524e2282f8...`）与 Windows Desktop `v0.14.0`（含内置 `hapi.exe` 与配套 APK/manifest）打包构建。
  - 真实产物端到端冒烟（隔离 `HAPI_HOME` 零污染）：实测编译版 `hapi.exe` `/health`（`protocolVersion=1`）、`/.well-known/anyharness-update.json` 与 `HEAD /anyharness/android.apk`、JWT 鉴权 + SSE 实时 `{"type":"heartbeat"}`、SQLite `PRAGMA user_version = 40` + `deleted_local_sessions`、只读扫描本机 39 条原生会话（`agy: 20, dsh: 9, codex: 10`）零系统噪音泄露、本机 11 个工作目录（含 DSH/Codex）发现、`hot-sync.ts --backend --apk --skip-build` `0.34s` 原子替换与 `.bak` 生成、`node desktop/scripts/dev.cjs --hidden-test` 烟测通过；所有临时冒烟目录 100% 清零（`RL-8`）。
  - 标准交付收尾：已同步 Windows 桌面版至 `D:\Tools\AnyHarnessDesktop`（`versions.json` 与 `updates/manifest.json` 均为 `0.14.0` / `versionCode 14`），刷新 Medium 完整性快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`，清理 `desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/` 与 `%TEMP%\AnyHarness-desktop-package`，保留可点击 Android APK 路径；`v0.14.0` 三件套归档只读并完成本地 Git 提交。
