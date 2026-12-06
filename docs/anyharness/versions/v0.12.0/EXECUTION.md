# AnyHarness v0.12.0 分阶段执行手册（EXECUTION · 薄连接器注册表、通用 ACP 扩展与官方协议桌面直连）

- **文档角色**：`v0.12.0` 第一实现权威与阶段门禁（**前置：`v0.11.0` 已收官**）
- **触发口令**：
  - **「开始 v0.12.0」** / **「开始第一批」**：执行 **Batch 1（Stage 0 → Stage 1）**，落地轻量 `ConnectorRegistry` + 通用 ACP 扩展口 + **DSH Desktop 原生 Cordis 插件直连**；
  - **「开始第二批」**：执行 **Batch 2（Stage 2 → Stage 3）**，打通 **Codex Desktop 共享 `app-server daemon` 直连**，完成回归与 `v0.12.0` 双端发版。
- **状态**：Archived · Read-Only（`v0.12.0` 代码与必要回归测试已完工归档，双端打包构建顺延至 `v0.13.0` 收官后统一出包）
- **最近更新**：2026-12-06
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| 批次 | Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|---|
| **第一批 · 统一注册表与 DSH 直连** | **Stage 0** | 轻量 `ConnectorRegistry` + 完整 5 维契约 + 16 项能力标志位 + 通用 ACP 新厂商配置化接入 + 双端同步微标 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **第一批 · 统一注册表与 DSH 直连** | **Stage 1** | `LocalPluginBridgeTransport` + DSH Desktop 原生 Cordis 插件（含 Fail-Safe 熔断、单入口防重、更新巡检与一键救砖） | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **第二批 · Codex 直连与发版** | **Stage 2** | Codex Windows Desktop 内置二进制探测 + 只读验证门禁 + 共享 `app-server daemon` 附着与自动回落 | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **第二批 · Codex 直连与发版** | **Stage 3** | 全仓回归验证矩阵、`v0.12.0` 版本提升与文档归档（双端打包顺延至 `v0.13.0` 后统一出包） | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done（暂不打包） |

---

## Stage 0 · 轻量 `ConnectorRegistry`、5 维契约与通用 ACP 扩展口（Batch 1）

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 新增 `shared/src/connectorContract.ts`（Manifest、HealthSnapshot、16 项能力标志位）与 `SessionMetadataSchema` 可选 `bridgeChannel`/`bridgeTarget`，同步至 Android `:core:protocol`。
  2. 新建 `cli/src/connectors/{types.ts,registry.ts}`，收口 `codex` / `agy` / `dsh` 为标准连接器（有序传输栈 + 500ms 短超时健康巡检 + 统一诊断输出）。
  3. 新建 `cli/src/connectors/acpGeneric.ts`，复用 `AcpSdkBackend` 支持 `~/.anyharness/custom-acp-agents.json` 配置化接入新厂商，并兼容 ACP `usage` 缺失 / `-32603` 限流文案 / `session/load` 状态兜底（防坑 #6；保持 Codex 原生协议不降级）。
  4. 双端 UI 适配：Windows `agents.js` 新增「+ 添加自定义 ACP Agent」入口与直连状态胶囊、`workspaces.js` 补同步微标；Android 筛选胶囊改为动态读取 Manifest、`UsageScreen` 对无用量 ACP 显示「未上报」、聊天顶栏/状态浮层显示「已同步至桌面 / 后台运行」微标及断连一键「转后台 CLI 继续聊」轻提示条。
- **Stage Exit Gate**：
  - 单测覆盖：`ConnectorRegistry` 择优与降级、通用 ACP 配置加载与短板兜底、`shared/fixtures/` 与 Android `:core:protocol` 零回归；全仓 `tsc` 与单测全绿。
- **Handoff Snapshot**：`已完成（2026-12-06）` — 新增 `shared/src/connectorContract.ts`（16 项能力标志位、Manifest/HealthSnapshot/CustomAcp 契约）、`MetadataSchema`/`SessionSummary` 可选 `bridgeChannel`/`bridgeTarget` 与 3 个桥接错误码；落地 `cli/src/connectors/{types,registry,acpGeneric}.ts`、Hub `/api/connectors` 与 `unreportedAgents` 标记；完成 Windows 底座「+ 添加自定义 ACP Agent」入口/直连微标与 Android `:core:protocol` 动态筛选、用量「未上报」、聊天顶栏同步微标与断连转后台 CLI 轻提示条。`shared`/`cli`/`hub`/`desktop` 单测及 Android `:core:protocol:test` 全绿。

---

## Stage 1 · DSH Desktop 原生 Cordis 插件直连（Batch 1）

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. 只读核验本机 `~/.dsh/profiles/desktop/` 加载约定与 Cordis 事件/会话/审批签名。
  2. 实现通用积木 `cli/src/transports/localPluginBridgeTransport.ts` 与 `cli/src/connectors/dsh/anyharness-dsh-plugin/`（仅连 `127.0.0.1`、接入 `LiveStreamBuffer` 零双存与 `AntiEchoCache`、顶层 Fail-Safe 熔断器绝不拖崩 DSH Desktop）。
  3. 实现 `desktop/src/services/dshBridgeInstaller.cjs`（防坑 #7：严格单入口注册 + 重复 ID 冲突阻断 + 时间戳备份 + 底座启动自动巡检更新覆写 + 一键启停与紧急恢复备份救砖按钮）。
- **Stage Exit Gate**：
  - 单测覆盖：防回声、双向审批先到先得、心跳超时 3s 回落 ACP、Fail-Safe 异常静默退让、单入口防重检测与备份还原；
  - 真机联调确认手机 AnyHarness 发消息实时出现在 DSH Desktop 窗口并双向审批。
- **Handoff Snapshot**：`已完成（2026-12-06）` — 已只读核验本机 `~/.dsh/profiles/desktop/{package.json,cordis.yml,cordis.patch.yml}` 真实加载约定与 Cordis `session/event` 签名；实现 `cli/src/transports/localPluginBridgeTransport.ts`（127.0.0.1 回环校验、`CLI_API_TOKEN:<namespace>`、30s `AntiEchoCache`、双向审批先到先得、3s 心跳超时自动回落 ACP）、`cli/src/connectors/dsh/anyharness-dsh-plugin/`（顶层 `FailSafeCircuitBreaker` 绝不拖崩 DSH）与 `desktop/src/services/dshBridgeInstaller.cjs`（严格单入口防重、时间戳备份、更新覆写巡检、一键启停与紧急救砖）。9 项单测全绿（手机↔DSH Desktop 真机联调待 `v0.13.0` 统一打包后执行）。

---

## Stage 2 · Codex Desktop 共享 `app-server daemon` 直连（Batch 2）

- **必读切片**：`PRD.md#fr-stage2`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. **只读验证门禁（防坑 #8）**：补齐 `codexAppServerClient.ts` 的 Windows 版 Codex Desktop 内置 `codex.exe` 探测；解析 `codex app-server daemon version` 单行 JSON 核对 CLI 与 Desktop 版本及控制通道一致性。
  2. 新建 `cli/src/connectors/codex/codexDaemonBridge.ts` 接入 `ConnectorRegistry` 1 号槽位：经 `codex app-server proxy` / 官方控制通道附着共享 daemon，消除 `thread-writer-locks` 冲突；只读检测 `~/.codex/.codex-global-state.json` 工作区登记并温和提示；不可用时自动回落独立 `app-server`。
- **Stage Exit Gate**：
  - 单测覆盖：Windows 内置二进制版本择优、daemon 单行 JSON 探测、附着与断连自动回落、只读工作区提示、`AntiEchoCache` 去重；
  - 联调确认手机 AnyHarness 发消息同步至共享 daemon 线程且零写锁冲突。
- **Handoff Snapshot**：`已完成（2026-12-06）` — 已只读核验本机 Windows MSIX `OpenAI.Codex` 内置 `codex.exe`（`0.174.0-alpha.17`，高于 PATH `0.166.0`）、控制套接字 `app-server-control.sock` 及 `~/.codex/.codex-global-state.json` 键结构；补齐 `codexAppServerClient.ts` Windows 内置二进制择优与 `daemon-proxy` 模式（经 `safeSpawn` 零黑框）；新建 `cli/src/connectors/codex/codexDaemonBridge.ts` 与 `desktop/src/services/codexDaemonProbe.cjs`（`daemon version` 单行 JSON 探测、自动回落独立 `app-server`、只读工作区提示、`AntiEchoCache`）。11 项回归 + 5 项新单测全绿（活体共享 daemon 手机联调待 `v0.13.0` 统一打包后执行）。

---

## Stage 3 · 全仓回归验证、v0.12.0 双端打包交付与归档（Batch 2）

- **必读切片**：`PRD.md#fr-stage3`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. 提升版本号至 `0.12.0`（`versionCode = 12`），执行全仓验证矩阵；
  2. 执行标准 Post-Round Delivery Routine 同步 Windows 包至 `D:\Tools\AnyHarnessDesktop`、清理中间产物并交付 Android `v0.12.0` APK；
  3. 归档 `v0.12.0` 三件套并激活 `v0.13.0`。
- **Stage Exit Gate**：
  - 全仓验证与打包全绿，本地工作区无残留构建垃圾。
- **Handoff Snapshot**：`已完成代码与必要测试（2026-12-06，按指令暂不打包构建）` — 版本号已升至 `0.12.0`（`desktop/package.json` + Android `versionCode = 12 / versionName = 0.12.0`）；`shared`（38 pass）、`cli`（`tsc --noEmit` 0 错误 + Vitest 31 pass）、`hub`（新增 `/api/connectors` + 用量 + 原生直读回归全绿）、`desktop`（41 pass across 7 files）及 Android `:core:protocol:test` 与 `:app:compileDebugKotlin` 全绿；双端打包与真机联调顺延至 `v0.13.0` 完成后三轮统一出包。`v0.12.0` 三件套已归档，`v0.13.0` 已激活为当前活跃版本。
