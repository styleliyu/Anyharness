# AnyHarness v0.9.0 分阶段执行手册（EXECUTION · 第三轮）

- **文档角色**：`v0.9.0`（三轮演进第 3 轮 · 收官与统一发版）第一实现权威与阶段门禁
- **触发口令**：用户说 **「开始第三轮」** 即直接从本文件首个非 `Done` 的 Stage 起步执行（先核验 `v0.8.0` 归档交接基线）。
- **状态**：Ready · 待触发执行
- **最近更新**：2026-12-03
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 智能按需全局保活服务、纯本地分级可配置温和提醒（默认无震动 + 快捷审批）与省电白名单引导 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Ready |
| **Stage 1** | 深度跨目录全文检索、单手遥控效率增强与日常体验断头路彻底清零 | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Pending |
| **Stage 2** | Windows 桌面开发者快捷打开、原生托盘通知、可选加密组网网卡放行与 OTA 更新二维码 | [PRD#fr-stage2](PRD.md#fr-stage2) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Pending |
| **Stage 3** | 合并 `v0.5.0`–`v0.9.0` 全仓回归验证、双端统一构建部署（同步桌面 + 产出 APK）与三轮收官归档 | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Pending |

---

## Stage 0 · 智能按需全局保活与可配置温和提醒

- **必读切片**：`PRD.md#fr-stage0`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. 重构 `TaskWatchService` 共享 `AppGraph` 活跃 `HubGraph`（走 `EndpointRouter` + `AndroidNetworkMonitor`）订阅全局 `SseSubscriptionKey.All`。
  2. 实现 `KeepAlivePolicy` 状态机（默认 `SMART_ON_DEMAND` 全闲置 15 分钟自动释放，设置内可选 `ALWAYS_ON`）与国产 ROM 电池优化/通知权限一键引导。
  3. 落地 `NotificationPreferences` 与语义分渠道本地通知：审批/完成/异常三类独立可配且**默认不震动**，设置页可分别定制提醒样式并支持跳转系统通道；审批带通知栏快捷「允许/拒绝」并经活跃路由回传；实现前台会话防打扰与重连事件去重。
- **Stage Exit Gate**：
  - 单测覆盖：智能按需 15 分钟释放状态机、默认无震动策略、事件去重与前台静默、快捷审批路由；
  - 静态审查确认零高频 HTTP 轮询（`RL-3`）与零云端推送强依赖（`RL-4`），核验 `NFR-3.1` / `NFR-3.2`（切网重连 ≤ 1.5s、通知延迟 ≤ 1.0s、15 分钟释放与默认 0 震动）；
  - Android `:core:data` 与 `:app` 单测及编译全绿。
- **Handoff Snapshot**：`（待完成填写）`

---

## Stage 1 · 深度跨目录全文检索、单手提效与日常断头路清零

- **必读切片**：`PRD.md#fr-stage1`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. **Hub & Android 全文检索**：落地命名空间隔离的 `GET /api/sessions/search`（含上下文摘录裁剪）；Android 首页接入跨目录多维筛选（Agent/状态/未读/时间）、全文摘录直达与轻量批量归档清理；目录详情页可呼出搜索。
  2. **单手提效**：落地设置可编辑快捷短语（`QuickPromptPrefs`）并在输入框 `+` 与灵动岛接入；落地聊天内搜索、一键复制整条 Markdown 回复与导出 `.md`、显性 Steer 插队提示、工作台下拉刷新与「全部标已读」。
  3. **断头路闭环**：闭环归档/删除（活跃确认+Undo、聊天内归档、首页折叠「已归档」区）；补待审批卡命令摘要与 `ToolReader` 审批底栏；修复划词引用覆写剪贴板（`RL-6`）、报错 3 行截断、手动配对双地址/链接粘贴与去 Web 化文案、断线横幅点击重连；修复灵动岛开启提示、坐标持久化、斜杠过滤、Codex `Abort`/`AllowForSession` 与 `CompactChatComposer` Steer/队列/限流条。
- **Stage Exit Gate**：
  - Hub `/api/sessions/search` 命名空间隔离、查询耗时（`NFR-3.3` P95 ≤ 150ms）与摘录上限单测通过（`RL-2`）；
  - Android 归档闭环、剪贴板零覆写、快捷短语与全文检索合并单测通过；
  - `hub` 与 `android` 类型检查、编译及单测全绿。
- **Handoff Snapshot**：`（待完成填写）`

---

## Stage 2 · Windows 桌面便利性与网络增强

- **必读切片**：`PRD.md#fr-stage2`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. 工作目录卡片补充白名单受控的「在 VS Code / Antigravity / 终端打开」、复制路径与展开全部会话。
  2. 扩展 `desktop/src/main/tray.cjs` 单击唤起、运行/待批状态提示与高频右键菜单，接入受控 Windows 原生 Toast 通知（设置可开关）。
  3. `lan-ingress.cjs` 增加设置可选的 Tailscale / WireGuard 加密组网网卡放行（默认关闭）。
  4. 桌面「设置 → 诊断与更新」呈现 Android OTA 更新二维码与版本摘要。
- **Stage Exit Gate**：
  - `desktop` 单测（含加密组网网卡开关默认关闭校验）与 `node desktop/scripts/dev.cjs --hidden-test` 通过。
- **Handoff Snapshot**：`（待完成填写）`

---

## Stage 3 · 统一全仓回归、双端构建部署与三轮收官封版

- **必读切片**：`PRD.md#fr-stage3`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. 同步提升 `desktop` 与 `android` 版本号至 `0.9.0`。
  2. 执行全仓验证矩阵：`shared` / `cli` / `hub` `tsc --noEmit` & `bun test`、`desktop` 单测 & Electron `--hidden-test`、`android` 全套 Gradle 测试。
  3. 执行标准 Post-Round Delivery Routine：
     - 构建 Windows 桌面包并自动同步至 `D:\Tools\AnyHarnessDesktop`，刷新桌面快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`（Medium 权限）；
     - 清理冗余中间产物（`desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`.blockmap` 等）；
     - 构建 Android APK 并在最终回复中提供可点击路径。
  4. 归档 `v0.9.0` 三件套为只读，更新 `README.md`、`ROADMAP.md`、`PRODUCT.md` 与 `AGENTS.md` 完成三轮封版。
- **Stage Exit Gate**：
  - 全仓验证矩阵全绿；
  - `D:\Tools\AnyHarnessDesktop\AnyHarness.exe` 启动自检通过（核验 `NFR-3.4` 冷启 ≤ 2.5s / 托盘常驻 ≤ 180 MiB）且桌面快捷方式有效；
  - Android APK 产物存在且校验通过；
  - 本地 Git 工作区干净、无残留中间产物。
- **Handoff Snapshot**：`（待完成填写）`
