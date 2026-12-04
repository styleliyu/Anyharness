# AnyHarness v0.7.0 分阶段执行手册（EXECUTION · 第一轮）

- **文档角色**：`v0.7.0`（三轮演进第 1 轮 · 地基解耦与可观测）第一实现权威与阶段门禁
- **触发口令**：用户说 **「开始第一轮」** 即直接从本文件首个非 `Done` 的 Stage 起步执行。
- **状态**：Archived · 只读（Stage 0–3 全部签收，双端统一打包留待 `v0.9.0` 末期）
- **最近更新**：2026-12-03
- **三轮总路线提示**：`v0.7.0`（地基解耦/清孤岛/可观测/自由对话）→ `v0.8.0`（CLI 能力与 SSE 提速/Codex Diff/文件传输原子化）→ `v0.9.0`（智能按需保活温和提醒/深度检索/单手效率 + 双端统一构建发版）。
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 死孤岛安全清仓（含内置语音转文字、Scratchlist 残留、旧 Codex 死栈、WriteFile/difftastic、Web Push/APNs 等） | [PRD#fr-stage0](PRD.md#fr-stage0) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | 巨石模块拆解与代码扁平化重构（`syncEngine.ts`、`runner/run.ts`、`ChatViewModel.kt`、`feature/diff/` 数据层统一与去假路由） | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2** | 四端统一可观测与性能指标体系、Windows 防休眠/唤醒自愈/日志抽屉/设备管理与安全守卫、Android 设置中心双通道诊断与假开关修复 | [PRD#sec-1-settings-taxonomy](PRD.md#sec-1-settings-taxonomy) · [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **Stage 3** | 目录一致性 Bug 修复、「自由对话 / 无固定目录」一等公民地基与 `v0.7.0` 全仓回归归档（不含双端出包） | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done |

---

## Stage 0 · 死孤岛安全清仓与冗余链路瘦身

- **必读切片**：`PRD.md#fr-stage0`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 清退冗余内置语音转文字链路（Android `Dictation`/`MediaRecorderDictation` + Hub 语音路由与 WS 代理 + `shared/src/voice*.ts`）。
  2. 清退 `Scratchlist` 后端存储/路由/协议残留及 Android `ScratchlistApi` 死方法。
  3. 清退 CLI 0 调用模块：`WriteFile`、`GetDirectoryTree`、`difftastic`（含嵌入资产）、旧版 `codexRemoteLauncher.ts` 等 ~5000 行旧 Codex 死栈、`AgentRegistry` / `runAgentSession.ts`。
  4. 清退 Hub 去 Web 化残留孤岛：Web Push VAPID、iOS APNs、Telegram、ServerChan、WorkGraph、`codexDesktop.ts` / `piSessions.ts` / `opencodeSessions.ts`。
- **Stage Exit Gate**：
  - `shared` / `cli` / `hub` `tsc --noEmit` 与 `bun test` 全绿；
  - `android` `:core:protocol`（含全部 Golden Fixtures）、`:core:data`、`:app` 编译与单测全绿；
  - 全仓 grep 确认无悬空引用或残留死路由；
  - 满足 `DESIGN.md#arch-stage0` 第 2.2 节兼容性守则（Scratchlist SSE fixture 宽容解码、原生推送链路保留、`workGraph` 能力字段可选、历史 `CodexDiff` 渲染保留）。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 0：清退内置语音转文字（Android Dictation + Hub voice/qwen/gemini WS + shared voice* + providerCredentials）、Scratchlist 后端/协议/Android 死方法（保留 SSE fixture 宽容忽略语义）、CLI WriteFile/GetDirectoryTree/difftastic（含嵌入包与 tools/archives 资产）/旧 Codex 死栈/AgentRegistry/runAgentSession，以及 Hub Web Push VAPID/iOS APNs/Telegram/ServerChan/WorkGraph/codexDesktop/piSessions/opencodeSessions（保留 Android 原生推送链路与 SQLite 升级兼容）。验证：hub/cli tsc 0 error；shared+desktop 391/391；hub 1414 pass（7 个既有 Windows/baseline 项无关）；CLI 3920 pass（仅既有 Windows symlink/POSIX 路径项）；Android :core:protocol/:core:data 全绿、:app 编译全绿且 587 pass（仅既有 Windows DataStore FileStorage renameTo 项）。`

---

## Stage 1 · 巨石模块拆解、扁平重构与数据层统一

- **必读切片**：`PRD.md#fr-stage1`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. 拆分 `hub/src/sync/syncEngine.ts`：提取 `SessionLifecycleService` 与 `ConversationHistoryService`，用早返回消除深层条件嵌套。
  2. 拆分 `cli/src/runner/run.ts`：提取 `RunnerStateStore`、`SessionProcessManager`、`RunnerVersionHandoff`。
  3. 拆分 `android/.../feature/chat/ChatViewModel.kt`：提取 `SessionCapabilityController`、`ChatComposerController`、`ChatQueueController`，收敛硬编码 flavor 分支。
  4. 统一 `feature/diff/` 接入 `FilesGateway` + `FilePreviewCache`，移除重复 Git 拉取逻辑与不可达的旧 `SettingsHubScreen` / `SettingsScreen` 路由。
- **Stage Exit Gate**：
  - 核心拆解后模块边界清晰、无循环依赖、无新增生硬轮询或深层嵌套（验证 `RL-11` 与 `NFR-1.3` 行数/嵌套目标）；
  - `hub` / `cli` `tsc --noEmit` 与单测全绿；
  - Android `:app` 与 `:core:data` 单测及编译全绿。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 1：Hub 拆出 ConversationHistoryService 与 SessionLifecycleService，syncEngine.ts 降至 2,056 行（≤3,000），hub tsc 0 error、sync 567/567 全绿；CLI 拆出 RunnerStateStore、SessionProcessManager、RunnerVersionHandoff，runner/run.ts 降至 296 行（≤900），cli tsc 0 error、runner 单测全绿；Android 拆出 SessionCapabilityController（表驱动能力配置）、ChatComposerController、ChatQueueController 与 ChatUiModels，ChatViewModel.kt 降至 1,149 行（≤1,200）；feature/diff 统一接入 FilesGateway + FilePreviewCache 并新增 SessionDiffModelsTest；清理不可达旧 SettingsHubScreen/SettingsScreen 路由与孤立文件；Android :core:data:test 与 :app Chat/Diff/Files 329 项全绿。`

---

## Stage 2 · 四端统一可观测、电脑稳态与设置中心纠偏

- **必读切片**：`PRD.md#sec-1-settings-taxonomy`、`PRD.md#fr-stage2`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. **Hub 指标与安全守卫**：新增 `DiagnosticsRegistry` 与 `GET /api/diagnostics`（含 `SSEManager` 背压掐断日志/计数、RPC 耗时/错误统计、uptime/RSS、`MachineHealth`）；`AccessDeviceStore` 补型号/别名/`lastUsedAt` 与在线态并新增重命名接口；Manager 路由迁至独立 `127.0.0.1` 管理监听、主监听口不再挂载，鉴权接口加失败限速（`RL-5`）。
  2. **CLI 日志与探测修复**：修复 `cli/src/ui/logger.ts` `debugLargeJson` Bug、增加轮转与脱敏、删死远端 POST；补齐 Windows `dsh` 自动探测并清理 `discovery.cjs` 硬编码开发路径。
  3. **Desktop 稳态与结构化日志抽屉**：落地 `log-ring.cjs`（1000 条脱敏环形缓冲 + 节流 IPC）与平时静默收起的日志抽屉/一键诊断包；落地 `power-guard.cjs`（活跃任务自动防休眠 + 唤醒/切网刷新 `LanIngress` 与重探）；补 Hub/Runner 崩溃自动退避自愈、周期轻心跳、开机静默 `--hidden`、`Cloudflared Token` 域名框、动态版本号与配对手机真实字段/撤销确认。
  4. **Android 设置中心补全与假开关修复**：接入 `EndpointRouter.state` + 主机健康 + 一键双通道测速诊断；补本地脱敏错误/崩溃日志导出；真实接通 `启用灵动岛悬浮窗`、`代码块自动折行` 并在 `ON_RESUME` 刷新悬浮窗权限状态。
- **Stage Exit Gate**：
  - 新增单测覆盖：日志脱敏（`RL-2`）、主监听口（含经隧道 `localhost` 回源的请求）访问 Manager 路由返回 404（`RL-5`）、`DiagnosticsRegistry` 背压与 RPC 计数、Desktop `power-guard` 与退避自愈、Android `codeWrapEnabled`/`islandEnabled` 开关生效；
  - `desktop` 单测与 `node desktop/scripts/dev.cjs --hidden-test` 通过；
  - `hub` / `cli` / `android` 对应类型检查与单测全绿，核验 `NFR-1.1` / `NFR-1.2`（`/api/diagnostics` 响应延迟、日志轮转上限、防休眠释放与自愈退避）。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 2：Hub 落地 DiagnosticsRegistry + GET /api/diagnostics（1ms 响应）、SSE 背压掐断日志/计数与 deviceId 在线态、AccessDeviceStore v37（device_model/last_used_at/重命名）、RL-5 独立 127.0.0.1 Manager 监听（主监听口返回 404）与鉴权失败限速；CLI 修复 logger.ts debugLargeJson 缺失 return 并补 10MiB/5 份轮转与脱敏、Desktop discovery.cjs 清理硬编码开发路径并补 Windows dsh 探测；Desktop 落地 log-ring.cjs（1000 条脱敏+150ms 节流日志抽屉+一键诊断包）、power-guard.cjs（活跃防休眠+唤醒自愈）、Hub/Runner 指数退避自愈、30s 心跳、--hidden 静默托盘、Cloudflared Token 域名框、动态版本号与配对设备真实字段/重命名/撤销确认；Android 落地 AppDiagnosticsLog（200 条+崩溃文件+脱敏导出）、UnifiedSettingsTab 双通道 RTT/主机健康/双通道测速切换/纯黑 OLED 入口/ON_RESUME 权限刷新，并真实接通灵动岛开关与代码块自动折行。验证：Hub diagnosticsAndSecurity 3/3 + tsc 0 error；CLI logger.test.ts 3/3 + tsc 0 error；Desktop 28/28 + --hidden-test 0 退出；Android :core:data:test 与 AppDiagnosticsLogTest/HarnessPrefsRuntimeTest/chat.* BUILD SUCCESSFUL。`

---

## Stage 3 · 目录纠偏、「自由对话」地基与 `v0.7.0` 归档

- **必读切片**：`PRD.md#fr-stage3`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. 修复 Desktop `setWorkspaceVisibility(false)` 同步隐藏 Hub `harness_projects`（消灭手机幽灵目录）；修复 Android `DirectoriesTab` 最长前缀唯一归属与 `/`、空路径 `""` 边界异常。
  2. 落地受控自由工作区（`scratch`）隔离目录（满足 `RL-8`）；打通无 `workspace_uris` 的 AGY 本地对话扫描与同步；在 Desktop 与 Android 目录视图落地独立「自由对话 / 未归类」分组与手机端一键无目录开聊。
  3. 执行 `v0.7.0` 全仓自动化测试回归（`shared` / `cli` / `hub` / `desktop` / `android`），更新交接快照并归档 `v0.7.0` 三件套为只读（双端统一打包留待 `v0.9.0` 末期）。
- **Stage Exit Gate**：
  - 新增单测覆盖：目录隐藏同步、最长前缀唯一归属、无 `workspace_uris` AGY 会话同步、受控 `scratch` 目录隔离校验；
  - 全仓验证全绿、本地 `git diff` 审查无残留脏文件；
  - `v0.7.0` 三件套归档只读，交接就绪进入 `v0.8.0` 立项。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 3 并归档 v0.7.0：Desktop WorkspaceService 新增 syncProjectVisibility（setWorkspaceVisibility 同步 PATCH Hub /api/projects/:id visibility=removed/visible 消除幽灵目录）与受控自由工作区 <home>/scratch（自动入 Runner 白名单、不混入项目卡、严守 RL-8 沙箱）；shared/Android protocol 新增可选 workspaceKind；CLI localAgentSessions.ts、apiMachine.ts 与 Hub localSessionSync.ts 全面打通无 workspace_uris 的 AGY 本地自由对话同步；Desktop workspaces.js 与 Android DirectoriesTab/DirectoryGrouping.kt/TaskStatusLabel.kt 统一最长前缀唯一归属、修复 / 与 "" 边界、落地独立「自由对话 / 未归类」分组，QuickNewWindowSheet 支持一键自由对话。全仓回归验证：hub/cli tsc 0 error；shared+desktop+hub(diagnostics/localSessionSync)+cli(localAgentSessions/logger) 408/408 pass；hub/sync 567/567 pass；cli/runner Vitest 92/92 pass；Desktop --hidden-test 0 退出；Android :core:protocol:test（全量 Golden Fixtures）/:core:data:test/:app:compileDebugKotlin/:app:testDebugUnitTest(home/settings/taskwatch/chat/diff/files) BUILD SUCCESSFUL。v0.7.0 三件套已归档只读，就绪进入第二轮 v0.8.0（双端统一出包留待 v0.9.0 末期）。`
