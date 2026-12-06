# AnyHarness v0.11.0 产品需求规格（PRD · 彻底清仓、原生归位、体验修通与单进程宿主）

- **文档角色**：`v0.11.0` 工程清债范围、功能需求（FR）与非功能验收标准（NFR）
- **三轮演进划界（极度纯粹，避免巨无霸版本）**：
  - **本轮 `v0.11.0`（只做减法 + 修半成品 + 高频筛选）**：清仓 3.8 万行上游历史死债、将先占位的胖 Hub 剥离回「5 项纯粹轻职责（门卫/总机/翻译官/缓冲站/闹钟）」、落地原生存储与原生 Token 归位、彻底修通模型/思考档位切换与默认设置、补齐**多 Agent 多选筛选目录/窗口**、合并本机 Hub + Runner 为单进程宿主；
  - **下轮 `v0.12.0`**：轻量 `ConnectorRegistry`（完整 5 维契约 + 能力矩阵）+ 通用 ACP 新厂商扩展口 + **DSH Desktop（Cordis 插件）与 Codex Desktop（共享 Daemon）** 官方协议桌面直连；
  - **再下轮 `v0.13.0`**：**Antigravity Desktop 2.0 可选回环 CDP 直连** + 通用 Electron CDP 桥接模板（可复用于未来同类桌面应用）。
- **触发口令**：
  - **「开始 v0.11.0」** / **「开始 Stage 0」**：执行 Stage 0（全仓断舍离大清仓）
  - **「开始 Stage 1」**：执行 Stage 1（原生存储/Token 归位 + 模型/思考切换修通 + 多 Agent 多选筛选）
  - **「开始 Stage 2」**：执行 Stage 2–3（单进程宿主 `hapi host` + 全仓回归与 `v0.11.0` 双端发版）
- **状态**：Archived · Read-Only（代码完工，双端打包顺延至 `v0.13.0` 后统一出包）
- **最近更新**：2026-12-05
- **渐进式阅读提示**：按 [EXECUTION.md](EXECUTION.md) 当前 Stage 的锚点索引切片读取，无需一次预载全篇。

---

## 1. 功能需求（按 Stage 切片）

### Stage 0 · 全仓断舍离大清仓（清理 ~3.8 万行死债） {#fr-stage0}

- **FR-0.1 清理 7 个废弃非主力 Agent 运行时代码**
  - 移除 `cli/src/` 下已停用的 7 个 Agent 运行时实现（`claude`、`opencode`、`pi`、`cursor`、`copilot`、`kimi`、`grok`，共 31,059 行 / 148 文件）；
  - **防误杀前置（暗坑 #4）**：先将仍被 `agy` / `codex` / `dsh` / `api` 借用的 3 个共用文件（`registerKillSessionHandler.ts`、`startHappyServer.ts`、`types.ts`）迁至 `cli/src/agent/` 与 `cli/src/api/`；同步清理 `cli/src/test/globalSetup.ts` 中的 `stubClaudePath` 测试桩；**绝不修改或删除 `shared/fixtures/` 黄金夹具及必需的只读线协议解析字段**。
- **FR-0.2 清理 Hub 遗留死模块与 10 张废表**
  - 移除确认 0 活跃引用的死模块：`hub/src/cursor/`（2,045 行）、`hub/src/fcm/`（531 行）、`hub/src/push-native/`（178 行）、`fcmStore.ts`、`fcmDevices.ts`、`routes/devices.ts`、`routes/modelConnections.ts`、`harnessTaskControl.ts`、`harnessRestore.ts`、`harnessConfiguration.ts` 及 0 调用死路由（`/api/model-connections`、`/api/implement-plan` 等）；**保留仍在活跃热路径被 Codex MCP / `sessionHandlers` / `/health` 引用的 `hubSettings.ts`、`teams.ts`、`titleSuggestion.ts` 最小必要接口，不盲删**；
  - Schema 迁移 v37 → v38 幂等清理 10 张 0 活跃引用废表（`session_scratchlist`、`push_subscriptions`、`fcm_devices` 及 Pi 多成员 7 表），**完整保留 `harness_projects`（`/api/projects`）、`access_devices`、`pairing_grants`、`sessions` 等活跃表**。
- **FR-0.3 卸载 Android Firebase/FCM 冗余依赖与 Pi 多成员死接口**
  - 从 Android Gradle 移除 `firebase-messaging:24.1.0` 与 `google-services` 插件，删除 `HapiFirebaseMessagingService`、`RegisterDeviceWorker` 及 Manifest 声明（**完整保留本地通知通道与通知栏快捷审批工作器**）；
  - 清理 `HarnessApi` 中 21/24 个 0 调用 Pi 多成员死方法。

### Stage 1 · 原生存储/Token 归位、模型/思考切换修通与多 Agent 筛选 {#fr-stage1}

- **FR-1.1 原生存储归位与 Hub 内存环形透传（终结全量双存）**
  - 确立「谁产生数据，谁是唯一事实源」：主力 `native-first` 会话（`codex` / `dsh` / `agy`）的过程消息与工具输出只写入 **Hub 内存环形缓冲（`LiveStreamBuffer`，每活跃会话 500 条）**并直推 SSE，不再双份全量写入 Hub SQLite `messages` 及 3 张全文搜索倒排表；
  - **控制面保留落盘**：待投递队列（`deliveryPending` / `queueHeld`）、5h 限流定时续跑（`scheduledAt`）、已读游标继续由 SQLite 持久化，重启零丢失；
  - **边界兜底（暗坑 #3）**：
    - `LiveStreamBuffer` 覆盖整个活跃期及新会话首轮落盘确认宽限期，防止 `nativeSessionId` 尚未写盘时丢消息；
    - 保留 `messages` 表用于控制面待发/定时队列及 `v0.10.0` 旧版只读历史回落（不直接 `DROP`），并在设置页提供**一键「清理旧版冗余历史缓存」**释放磁盘；
    - 历史直读使用确定性 `localId`（`local:<flavor>:<nativeId>:<step>`）与单调 `seq`，防上拉翻页气泡闪跳重复；
    - 跨目录搜索改为双层：**标题/摘要/目录毫秒直出 + 近期活跃原生文件限时（≤ 1.5s）异步流式扫描**（明确提示已搜索范围）。
  - **AGY 截断日志展开（暗坑 #2）**：读取 `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl`（明文 JSON，无需碰 `.pb`），遇到 `truncated_fields` 且用户主动点开工具卡片底部 **「查看完整输出」** 按钮时按需读 `transcript_full.jsonl`；
  - **存储空间页改版（Android `StorageScreen` + 桌面 `settings.js`）**：废除上游 `db / wal / shm` SQLite 饼图，改为清晰直白的「手机本地预览缓存 + 电脑旧版冗余历史缓存（带一键清理释放按钮）」。
- **FR-1.2 原生 Token 计量、DSH 余额卡片与真实上下文窗口直提**
  - 废除旧版 `usageService.ts` 扫 Hub `messages` 表重算机制及 `usage_events` / `usage_scan_state` 两张冗余表（Schema v38 → v39，总表 ≤ 14 张）；
  - 由电脑端异步只读提取各 CLI 自有真实用量并透传手机端（暗坑 #2）：
    - **Codex**：`~/.codex/sessions/**/*.jsonl` `token_count` 与 `model_context_window`；
    - **AGY**：`transcript.jsonl` `PLANNER_RESPONSE` 原生 `model`、`input_tokens`、`cache_read_tokens`、`output_tokens` 及流式上报；
    - **DSH**：**历史总用量、真实人民币余额（`lastBalance`）与今日花费（`todayUsage`）以 `~/.dsh/.dshw-usage.json` 为主**，实时单轮细粒度用量与上下文窗口取自运行中 ACP 流式 `usage` 事件（实测 `session.v4.jsonl.zstd` 不含独立 `usage` 记录）；
  - **Android `UsageScreen` 与 `ContextUsageChip` 适配**：用量页顶部新增 **DSH 真实账户余额（`¥`）与今日花费卡片**，并标明「已聚合电脑原生 + 手机端真实用量」；更新 `ContextUsage.kt` 优先消费 Hub 透传的真实 `contextWindowTokens`（补齐 AGY / DSH），告别手写常量猜测。
- **FR-1.3 彻底修通手机端模型切换、思考程度切换、默认设置与过时 UI 清理**
  - 电脑端按主力 Agent（`agy` / `codex` / `dsh`）维护**机器级实时能力快照**（真实可用模型 + 每模型支持的思考档位 + 可用执行/权限模式），手机端打开**任何窗口（新建 / 休眠 / 本地导入 / 活跃）**第 0 帧即显真实选项；
  - 修复 `SessionCapabilityController.kt` 中休眠会话（尤其是 DSH）被 `changeDisabled` 全灰锁死的 Bug，支持休眠态预选模型与思考档位并温和提示 **「已预选，下次发消息自动生效」**；
  - 真正把 `GET/PUT /api/agent-defaults` 接通到 **Windows 底座（「Agent 环境」卡片内联下拉编辑默认模型/思考档位/模式，同时移除旧「兼容 Agent」7 厂商空壳折叠区）** 与 **Android 手机端（新建窗口自动带入默认值）**；
  - Android 设置诊断页接通 `GET /api/diagnostics`；清理残留英文硬编码（`"Default"` / `"Accept Edits"` / `"Auto"` / `"Plan"` / `"· default"`）、多机冗余 **`RunnerSkewBanner`**、FCM 推送残留文案与新建页 Worktree 表单。
- **FR-1.4 新增「按单个或多个 Agent 筛选目录与窗口」（多选胶囊）**
  - 针对现有盲区（手机目录页 `DirectoriesTab`、灵动岛 `CapsulePanel` 与电脑工作目录页 `workspaces.js` 无筛选；手机工作台 `WorkbenchTab` 仅单选且存在高亮互斥 Bug），统一升级为 **多选 Agent 筛选胶囊**（`全部` / `AGY` / `Codex` / `DSH`，空集表示全部，支持任意单选/多选组合，如同时勾选 `AGY + Codex`）：
    - **目录视图（Android `DirectoriesTab` + 桌面 `workspaces.js`）**：仅展示包含所选 Agent 的目录，且目录展开后仅显示所选 Agent 的窗口，联动目录计数；
    - **工作台视图（Android `WorkbenchTab`）**：按所选 Agent 集合过滤待办/活跃/最近窗口，并**修复点击「运行中/待审批/未读」后 Agent 胶囊高亮熄灭的 Bug**；
    - **灵动岛展开面板（Android `CapsulePanel`）**：增加一行极紧凑的 Agent 快速筛选胶囊，方便多窗口时单手速切；
    - **偏好记忆**：双端本地持久化用户的筛选状态，切页返回不丢失，并提供一键恢复「全部」。

### Stage 2 · 合并本机 Hub + Runner 同进程宿主与性能防阻塞 {#fr-stage2}

- **FR-2.1 单进程统一宿主 `hapi host`（借鉴 `getpaseo/paseo` 单 Daemon 思路）**
  - 新增 `hapi host` 在同一 Bun 进程内运行薄网关（Hub）与本机 Runner，保留独立 `hapi hub` / `hapi runner` 兼容调试与测试；
  - **防事件循环打爆（暗坑 #1，吸取 Paseo `#2753/#8244/#3426/#9191` 教训）**：原生大文件读取与 `.zstd` 解压改为**异步 IO / Worker 池**（禁止主线程 `readFileSync` / `zstdDecompressSync`），Git 状态扫描并发限流（≤ 2）且带 TTL 缓存，启动探测缓存 `PATH` 可执行路径；
  - **崩溃隔离（暗坑 #5）**：`hapi host` 配备顶层异常隔离边界，原生 Agent 子进程保持独立存活，Host 异常自愈重启后不强杀正在运行的会话。
- **FR-2.2 Windows 桌面底座收敛为单一 `HostSupervisor` 与首页单卡适配**
  - 合并 `HubSupervisor` + `RunnerSupervisor` 为统一 `HostSupervisor`，常驻后端子进程数由 2 个减至 **1 个**（整体进程层级由 5 层降至 3 层）；目录变更优先进程内热更新 `workspaceRoots`，不中断手机连接；
  - **连接首页（`connect.js`）与诊断包（`settings.js`）适配**：将原分散的「Hub」与「Runner 执行器」双状态卡合并为 **1 张「后台服务」状态卡** + 「目录与窗口总览」，消除“Runner”工程黑话，诊断包同步输出单进程 `Host` 与内存缓冲命中率。

### Stage 3 · 全仓回归验证、v0.11.0 双端打包交付与归档 {#fr-stage3}

- 升级版本号至 `0.11.0`（`versionCode = 11`），执行全仓验证矩阵与标准 Post-Round Delivery Routine（同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 完整性快捷方式、清理中间产物、交付 Android `v0.11.0` APK），归档 `v0.11.0` 三件套并激活 `v0.12.0`。

---

## 2. 非功能需求与验收标准（NFR，全阶段适用） {#nfr-all}

| 编号 | 要求 | 验收标准 |
|---|---|---|
| **NFR-1** | **代码与包体显著瘦身** | 非测试死代码净减 ≥ 30,000 行；Hub SQLite 由 26 张表精简至 **≤ 14 张**；Android 移除 `firebase-messaging` 后 APK 体积净减；`shared/fixtures/` 112 份黄金样本 100% 通过。 |
| **NFR-2** | **零双份写放大与不阻塞主循环** | `native-first` 会话运行期间对 Hub SQLite `messages` 过程写次数为 **0**；大 `.zstd`/`.jsonl` 解析与并发 Git 刷新不阻塞 SSE 实时推送；切网 `afterSeq` 补帧 < 50ms。 |
| **NFR-3** | **模型/思考切换与筛选立即可用** | 任意窗口（新建/休眠/导入/活跃）第 0 帧即显真实模型与思考档位且可点击生效；四处多选 Agent 筛选响应 < 16ms 且高亮状态正确。 |
| **NFR-4** | **数据安全与单进程零黑框** | 原生文件严格只读；待发队列与 5h 定时续跑重启零丢失；旧版只读历史兼容不丢；Windows 底座常驻后端子进程 **= 1 个** 且全程零意外黑框。 |
| **NFR-5** | **可观测排障** | `/api/diagnostics` 暴露宿主模式、存储模式、缓冲命中与原生解析降级原因，Windows 底座与 Android 手机端均可直观看见。 |
