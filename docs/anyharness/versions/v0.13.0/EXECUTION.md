# AnyHarness v0.13.0 分阶段执行手册（EXECUTION · 通用 Electron CDP 桥接与 Antigravity 桌面直连）

- **文档角色**：`v0.13.0` 第一实现权威与阶段门禁（**前置：`v0.11.0` 与 `v0.12.0` 已收官**）
- **触发口令**：**「开始 v0.13.0」**
- **状态**：已发布并归档（Read-Only · `v0.11.0`–`v0.13.0` 双端统一发版完成）
- **最近更新**：2026-12-06
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 构建通用 `ElectronCdpTransport` 积木（默认端口 `9333`、严格 `127.0.0.1` + Electron 宿主校验、热更新选择器表、防误触与防发错窗口断言） | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | 适配 Antigravity Desktop 2.0 接入 `agy` 连接器 1 号槽位 + Windows 底座单实例锁检测与一键带参启动 | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2** | 全仓回归验证矩阵、`v0.13.0` 双端统一构建交付与文档归档 | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |

---

## Stage 0 · 通用 `ElectronCdpTransport` 积木

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 新建 `cli/src/transports/cdp/cdpClient.ts`（复用 `ws`，硬编码拒绝非 `127.0.0.1`，默认端口 `9333` 避开 `9222`，校验 `/json/version` Electron 宿主杜绝误连 Chrome）。
  2. 新建 `selectorSchema.ts`（支持 `~/.anyharness/cdp-selectors/<vendor>.json` 热覆盖）与 `electronCdpTransport.ts`（唯一可见性断言 + 目标对话 ID/标题强校验 + `Input.insertText` 注入 + 120ms 节流 `MutationObserver` 回读 + `BRIDGE_UI_MISMATCH` 报错）。
- **Stage Exit Gate**：
  - 单测覆盖：非回环地址拒绝、Chrome vs Electron target 过滤、选择器缺失/多匹配返回 `BRIDGE_UI_MISMATCH` 零误触、目标对话不匹配拒发、热覆盖配置加载。
- **Handoff Snapshot**：`已完成（2026-12-06）：新建 cli/src/transports/cdp/{cdpClient.ts,selectorSchema.ts,electronCdpTransport.ts,index.ts,electronCdpTransport.test.ts}，严格强制 127.0.0.1 回环与默认 9333 端口、/json/version Electron 宿主识别、热覆盖选择器、matches.length===1 断言与目标对话强校验、Input.insertText 无剪贴板注入与 120ms MutationObserver；6/6 Vitest 与 cli tsc 全绿。`

---

## Stage 1 · Antigravity Desktop 2.0 适配与底座一键引导

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. 新增 `cli/src/connectors/agy/{cdpSelectors.ts,agyCdpBridge.ts}`，挂载至 `agy` 连接器 1 号槽位（未开端口自动回落 `agy` 无头 CLI），接入 `LiveStreamBuffer` 零双存与 `AntiEchoCache`，如实声明能力标志位。
  2. 双端 UI 适配：改造 `desktop/src/main/ipc.cjs`、`agents.js` 与 `workspaces.js` 目录快捷按钮，增加「以直连模式启动 Antigravity（默认端口 `9333`，支持自定义端口与可选 `--disable-renderer-backgrounding`）」、单实例锁残留进程退出引导弹窗与启动后 2s 端口验活；Android 收到 `BRIDGE_UI_MISMATCH` 或目标对话与桌面激活窗口不匹配时，弹出清晰中文提示阻止误发并支持一键转后台 CLI。
- **Stage Exit Gate**：
  - `desktop` `ipc.test.cjs` 覆盖单实例锁检测与带参启动校验；
  - 联调确认带参启动 Antigravity Desktop 后，手机 AnyHarness 发消息实时注入正确窗口并流式回传；未开调试端口自动回落无头 CLI。
- **Handoff Snapshot**：`已完成（2026-12-06）：新增 cli/src/connectors/agy/{cdpSelectors.ts,agyCdpBridge.ts,agyCdpBridge.test.ts} 挂载至 agy 1 号槽位（未开 9333 端口自动回落 stream-json-cli）；新增 desktop/src/services/antigravityBridge.cjs 与 ipc.cjs/preload.cjs/agents.js/workspaces.js/renderer.js 单实例锁防护（零 taskkill）与一键带参启动（ipc.test.cjs + 全部 45 项桌面单测通过）；Hub 透传 BRIDGE_UI_MISMATCH，Android 实现防误发拦截、保留草稿与一键「转后台 CLI 继续聊」（ChatViewModelInteractionTest 通过）。注：本机真实运行中 Antigravity Desktop 桌面窗口端到端人工联调需在发版后用户本机退出托盘并点「以直连模式启动」体验验证。`

---

## Stage 2 · 全仓回归验证、v0.13.0 双端打包交付与归档

- **必读切片**：`PRD.md#fr-stage2`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. 提升版本号至 `0.13.0`（`versionCode = 13`），执行全仓回归矩阵；
  2. 执行标准 Post-Round Delivery Routine 同步 Windows 包至 `D:\Tools\AnyHarnessDesktop`、清理中间产物并交付 Android `v0.13.0` APK；
  3. 归档 `v0.13.0` 三件套并更新 `README.md` / `ROADMAP.md` / `AGENTS.md`。
- **Stage Exit Gate**：
  - 全仓验证与打包全绿，本地工作区无残留构建垃圾。
- **Handoff Snapshot**：`已完成并归档（2026-12-06）：版本号提升至 0.13.0（Android versionCode=13）；完成 shared 全量、desktop 45 项 + Electron --hidden-test 冒烟、cli transports/connectors/agy 13 套件 + tsc、hub BRIDGE_UI_MISMATCH 409 透传测试与 Android :core:protocol / :core:data / :app Chat* 回归；成功构建 v0.13.0 双端交付包（Android app-debug.apk 21.27 MB 内嵌至 Windows 底座并同步至 D:\Tools\AnyHarnessDesktop，以 Medium 完整性刷新桌面快捷方式 C:\Users\11476\Desktop\AnyHarness.lnk），并清理 desktop/.runtime、desktop/dist、cli/dist-exe 及临时打包目录。`
