# AnyHarness v0.11.0 分阶段执行手册（EXECUTION · 彻底清仓、原生归位、体验修通与单进程宿主）

- **文档角色**：`v0.11.0` 第一实现权威与阶段门禁
- **触发口令**：
  - **「开始 v0.11.0」** / **「开始 Stage 0」**：执行 **Stage 0**（全仓断舍离大清仓，~3.8 万行死债）；
  - **「开始 Stage 1」**：执行 **Stage 1**（原生存储/Token 归位 + 模型/思考档位修通 + 多 Agent 多选筛选）；
  - **「开始 Stage 2」**：执行 **Stage 2–3**（单进程宿主 `hapi host` + 全仓回归与 `v0.11.0` 双端发版）。
- **状态**：Archived · Read-Only（Stage 0–3 代码实现与必要测试全部完工；按用户要求本轮暂不打包构建，待三轮 `v0.11.0`–`v0.13.0` 全部完成后统一构建发版）
- **最近更新**：2026-12-05
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| 触发阶段 | Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|---|
| **Stage 0 · 断舍离大清仓** | **Stage 0** | 迁出 3 个共用文件、清仓 7 个废弃 CLI Agent（3.1 万行）、Hub `cursor/`、全链路 FCM/Firebase（Hub+Android）、10 张废表（v37→v38）与 Pi 多成员死接口 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1 · 原生归位与修通** | **Stage 1** | 异步原生历史直读 + `LiveStreamBuffer` 去双存、原生 Token/DSH 余额直提（v38→v39，总表 ≤14）、机器级能力快照彻底修通模型/思考切换与 `/api/agent-defaults`、四处多 Agent 多选筛选（含灵动岛） | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2–3 · 单进程与发版** | **Stage 2** | 合并本机 Hub + Runner 为单进程 `hapi host`（含异步 IO、Git 并发限流 ≤2、PATH 缓存、崩溃隔离）+ 底座单一 `HostSupervisor` 与首页单卡 | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **Stage 2–3 · 单进程与发版** | **Stage 3** | 版本号升至 `0.11.0`（`versionCode = 11`）、必要回归测试、工作区整理、文档归档与本地提交（双端打包顺延至 `v0.13.0` 后统一出包） | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done (Packaging Deferred) |

---

## Stage 0 · 全仓断舍离大清仓

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. **前置共用依赖迁移与活跃文件解耦（防坑 #4）**：将 `registerKillSessionHandler.ts`、`startHappyServer.ts`、`types.ts` 迁出 `cli/src/claude/` 至 `cli/src/agent/` 与 `cli/src/api/`；清理 `cli/src/test/globalSetup.ts` / `setup.ts` 中的 `stubClaudePath`、`cli/src/agent/agentAvailability.ts`、`cli/src/api/apiMachine.ts`、`cli/src/agent/permissionJson.test.ts` 的死引用及 `doctorInlineMedia.ts` 的 Cursor 分支。
  2. **清仓 `cli/src/` 7 个废弃 Agent**：删除 `claude/`、`opencode/`、`pi/`、`cursor/`、`copilot/`、`kimi/`、`grok/` 及对应死命令、死模型探测（不动 `shared/fixtures/`）。
  3. **清仓 `hub/src/` 死模块与 10 张废表（v37 → v38）**：
     - 删除 `hub/src/cursor/`、`hub/src/fcm/`、`hub/src/push-native/`、`fcmStore.ts`、`fcmDevices.ts`、`routes/devices.ts`、`routes/modelConnections.ts`、`harnessTaskControl.ts`、`harnessRestore.ts`、`harnessConfiguration.ts` 与死分支（**保留仍在活跃热路径被 Codex MCP / `sessionHandlers` / `/health` 引用的 `hubSettings.ts`、`teams.ts`、`titleSuggestion.ts` 最小必要接口**）；
     - 精简 `harnessStore.ts` / `routes/harness.ts` 仅保留 `harness_projects` / `/api/projects*`；
     - 在 `hub/src/store/index.ts` 新增 v38 迁移幂等 `DROP` 10 张废表并补旧库升级零丢数测试。
  4. **卸载 `android/` Firebase/FCM 与 Pi 死接口**：移除 `firebase-messaging` 与 `google-services`、`HapiFirebaseMessagingService`、`RegisterDeviceWorker`（**完整保留本地通知与快捷审批工作器**）；清理 `HarnessApi` 0 调用 Pi 多成员方法。
- **Stage Exit Gate**：
  - `shared` / `cli` / `hub` `tsc --noEmit` & `bun test`（含 v37→v38 迁移测试）全绿；
  - `desktop` 单测 & `--hidden-test` 全绿；
  - `android` `:core:protocol:test`、`:core:data:test`、`:app:testDebugUnitTest` 全绿（112 份黄金样本零破坏）。
- **Handoff Snapshot**：`已完成（净删约 8.9 万行代码/测试；迁出 3 个共用文件并清理 7 个废弃 CLI Agent、Hub cursor/fcm/push-native、Android Firebase/FCM 与 10 张废表 v37→v38；shared/fixtures 112 份黄金样本完整未动）`

---

## Stage 1 · 原生存储/Token 归位、模型/思考切换修通与多 Agent 筛选

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. **薄内存透传与写路径去双存（防坑 #3）**：
     - 新建 `hub/src/sync/liveStreamBuffer.ts`（每活跃会话 500 条环形缓冲、落盘宽限期、预埋 `AntiEchoCache`）；
     - 主力 `native-first` 会话过程消息直推 SSE，不再写 `messages` 及 3 张倒排表；保留 `messages` 表存控制面队列/定时续跑与旧版只读存量，新增 `POST /api/storage/purge-legacy-messages` 清理旧冗余缓存。
  2. **异步原生历史直读与双层搜索（防坑 #1/#2/#3）**：
     - 将 `localAgentSessions.ts` 改为异步 IO / 解压（禁止主线程 `readFileSync` / `zstdDecompressSync`）；
     - 新建 `hub/src/sync/nativeTranscriptReader.ts`（确定性 `localId`、mtime LRU 缓存、AGY `truncated_fields` 按需展开 `transcript_full.jsonl`、原生缺失回落旧 SQLite）；废除 `localSessionSync.ts` 全量灌库；
     - 跨目录搜索改为「标题/摘要毫秒出 + 近期原生文件限时 ≤1.5s 异步扫描」。
  3. **原生 Token 计量、DSH 余额卡片与存储页改版（v38 → v39，防坑 #2）**：
     - 迁移 v39 清理 `usage_events` 与 `usage_scan_state`（总表 ≤ 14 张）；
     - 重写 `usageService.ts` 异步直提 Codex `.jsonl`、AGY `transcript.jsonl`、DSH `~/.dsh/.dshw-usage.json`（历史总用量/人民币余额/今日花费）+ ACP 实时流式 `usage` 事件；
     - 更新 Android `UsageScreen.kt` 顶部新增 **DSH 真实账户余额（`¥`）与今日花费卡片**并标注原生+手机聚合口径；`ContextUsage.kt` 消费真实 `contextWindowTokens`；
     - 改造 Android `StorageScreen.kt`（废除 `db/wal/shm` 饼图）与桌面 `settings.js`，提供「清理旧版冗余历史缓存」按钮；聊天工具截断卡补「查看完整输出」按钮，搜索底部补范围轻提示。
  4. **彻底修通模型/思考切换、默认设置与过时 UI 清理**：
     - 新增机器级能力快照 `GET /api/capabilities/catalog`（休眠 `/sessions/:id/capabilities` 直接兜底）；
     - 修复 Android `SessionCapabilityController.kt` 休眠禁用误杀（加「已预选，下次发消息自动生效」提示）、英文硬编码与 AGY 思考档位缺失；
     - 双端接通 `GET/PUT /api/agent-defaults`（桌面 `agents.js` **移除旧「兼容 Agent」空壳折叠区** + 主力卡内联编辑默认配置；Android 新建页自动预填）与 Android `GET /api/diagnostics`；移除 `RunnerSkewBanner`、FCM 推送残留文案与 Worktree 表单。
  5. **四处多 Agent 多选筛选**：
     - Android `WorkbenchTab.kt`（升级 `selectedFlavors: Set` 并修复胶囊高亮互斥 Bug）、Android `DirectoriesTab.kt`、Android `CapsulePanel.kt`（灵动岛展开面板紧凑筛选）与 Windows 底座 `workspaces.js` 统一落地多选 Agent 筛选胶囊（单/多选组合 + 偏好记忆）。
- **Stage Exit Gate**：
  - 单测覆盖：`native-first` 对 SQLite `messages` 过程零写入断言、`LiveStreamBuffer` 补帧/宽限期/溢出、`NativeTranscriptReader` 异步分页与 AGY 截断展开、三端原生 Token 与 DSH 余额提取、休眠预切模型/思考、`/api/agent-defaults` 接线与多选 Agent 筛选逻辑；
  - 全仓类型检查与测试全绿。
- **Handoff Snapshot**：`已完成（LiveStreamBuffer 零 SQLite 双存、NativeTranscriptReader 异步分页/AGY transcript_full.jsonl 展开与双层搜索、Schema v39 废除 usage_events/usage_scan_state 并直提原生 Token 与 DSH 余额/今日花费、POST /api/storage/purge-legacy-messages、机器级 /api/capabilities/catalog 与 /api/agent-defaults 接线、Android 休眠预选/去 RunnerSkewBanner/去 Worktree 表单/DSH 余额卡片/存储页改造、四处多 Agent 多选筛选及工作台高亮 Bug 修复）`

---

## Stage 2 · 合并本机 Hub + Runner 同进程宿主与防阻塞监管

- **必读切片**：`PRD.md#fr-stage2`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. 新建 `cli/src/commands/host.ts`（`hapi host`）：同进程启动 Hub + Runner，支持 `workspaceRoots` 热更新；保留独立 `hapi hub` / `hapi runner` 兼容；
  2. 落地 `ConcurrencyLimiter(2)` 限制 Git 刷新并发、缓存 `PATH` 可执行探测结果（防 Paseo 坑 #1）；补齐顶层崩溃隔离并确保原生 Agent 子进程独立存活（防坑 #5）；
  3. 新建 `desktop/src/runtime/host-supervisor.cjs` 替代 `hub-supervisor.cjs` + `runner-supervisor.cjs`，目录变更走热更新不中断连接；同步将 `desktop/src/ui/pages/connect.js` 原 Hub + Runner 双状态卡合并为单一「后台服务」卡，更新 `settings.js` 脱敏诊断包。
- **Stage Exit Gate**：
  - `hapi host` / `HostSupervisor` / 并发限流单测与 `node desktop/scripts/dev.cjs --hidden-test` 验证正常运行时仅 1 个后端子进程且零黑框。
- **Handoff Snapshot**：`已完成（cli/src/commands/host.ts 单进程统一宿主 + /api/host/reload-config 进程内热更新、ConcurrencyLimiter(2) + PATH 查找缓存 + 顶层崩溃隔离、desktop HostSupervisor 替代双监管器并合并首页「后台服务」单卡；全部 5 套桌面单测 33/33 与 --hidden-test 通过）`

---

## Stage 3 · 全仓回归验证、v0.11.0 双端打包交付与归档

- **必读切片**：`PRD.md#fr-stage3`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. 提升版本号至 `0.11.0`（`versionCode = 11`），执行全仓回归验证矩阵；
  2. 执行标准 Post-Round Delivery Routine：同步 Windows 包至 `D:\Tools\AnyHarnessDesktop`（刷新 Medium 完整性快捷方式）、清理中间产物、交付 `v0.11.0` Android APK；
  3. 归档 `v0.11.0` 三件套为只读，更新索引并激活 `v0.12.0`。
- **Stage Exit Gate**：
  - 全仓测试与打包验证全绿，本地工作区无残留构建垃圾。
- **Handoff Snapshot**：`已完成（desktop/package.json 与 android/app/build.gradle.kts 版本号升至 0.11.0 / versionCode=11；按用户要求本轮仅运行必要测试并跳过 Windows/Android 打包构建，待 v0.12.0–v0.13.0 三轮全部完成后统一出包；工作区已清理并本地提交，已激活 v0.12.0 为下一活跃轮次）`
