# AnyHarness v0.9.0 分阶段执行手册（EXECUTION · 第三轮）

- **文档角色**：`v0.9.0`（三轮演进第 3 轮 · 收官与统一发版）第一实现权威与阶段门禁
- **触发口令**：用户说 **「开始第三轮」** 即直接从本文件首个非 `Done` 的 Stage 起步执行（先核验 `v0.8.0` 归档交接基线）。
- **状态**：Archived · 只读（Stage 0–3 全部签收，v0.5.0–v0.9.0 双端统一打包与部署完成）
- **最近更新**：2026-12-04
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 智能按需全局保活服务、纯本地分级可配置温和提醒（默认无震动 + 快捷审批）与省电白名单引导 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | 深度跨目录全文检索、单手遥控效率增强与日常体验断头路彻底清零 | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2** | Windows 桌面开发者快捷打开、原生托盘通知、可选加密组网网卡放行与 OTA 更新二维码 | [PRD#fr-stage2](PRD.md#fr-stage2) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **Stage 3** | 合并 `v0.5.0`–`v0.9.0` 全仓回归验证、双端统一构建部署（同步桌面 + 产出 APK）与三轮收官归档 | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done |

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
- **Handoff Snapshot**：`2026-12-03 完成 Stage 0：SseEngine 新增 setBackgroundKeepAlive 支撑锁屏/后台切网秒重连（保留真实 visibility 上报）；EndpointRouter 补 reprobeNow，HubGraph 暴露 reprobeNetworkAndReconnect 与 sessionEndedEvents；PushHubAccess 优先复用活跃 HubGraph.session.api 走当前双通道路由；落地 KeepAlivePolicyController（默认 SMART_ON_DEMAND 闲置 15 分钟自动释放，可选 ALWAYS_ON）、NotificationPreferences（三类默认 BANNER_MUTED 零震动）、NotificationChannels 5 档语义组合渠道与系统渠道微调跳转、LocalAlertEngine（前台浏览目标会话静默 + 256 条 LRU 去重 + 审批/完成/异常检测）；重构 TaskWatchService 彻底去除孤立 HubGraph 共享 AppGraph.activeHubGraph 全局保活与灵动岛聚焦，PermissionActionWorker 审批成功后自动取消通知；设置页落地「02 · 灵动岛与保活」（含电池优化/通知/悬浮窗一键体检跳转）与「03 · 提醒与通知」。验证：:core:data:testDebugUnitTest（含 BackgroundKeepAliveAndRoutingTest）及 :app KeepAliveAndLocalAlertTest / TaskWatchRuntimeTest / HarnessPrefsRuntimeTest 全绿。`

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
- **Handoff Snapshot**：`2026-12-03 完成 Stage 1：Hub 新增命名空间隔离的 GET /api/sessions/search（合并元数据与 FTS5 全文，摘录严格 <=160 字符并附 matchStart/matchEnd）与 POST /api/sessions/:id/unarchive；Android 协议/数据层补齐 SessionSearchHit/Response、searchSessions 与 unarchiveSession；落地 QuickPromptPrefs（设置「04 · 外观与排版」可编辑、聊天 + 菜单与灵动岛直发）、WorkbenchSearchMerger（首页下拉刷新、Agent/状态/未读/时间快筛、全部标已读、300ms 防抖全文合并高亮、批量清理与活跃归档确认+Undo+折叠已归档区）、目录详情内搜索、PendingApprovalCard 真实命令预览（复用 formatCommandPreview）与 1/N 计数；聊天页落地 TranscriptExporter（对话内搜索上/下跳转、跳回顶部、直达待审批、导出 .md）、SelectionQuoteContainer 零系统剪贴板覆写划词引用（RL-6）+ 一键复制整条 Markdown、AgentEventBlockView 可展开复制错误卡、ToolReader 固定底部审批栏、显性「插队发送 (Steer)」按钮与聊天内归档；修补 ManualEntryScreen 支持粘贴 hapicompanion://bind?... 与可选局域网地址并去 Web 化文案、ConnectionBanners 点击立即重探重连、TaskCapsule 坐标持久化/开启 Toast/斜杠空列表修复/Codex AllowForSession+Abort 与 CompactChatComposer Steer/队列/限流条。验证：Hub sessions.search.test.ts（2/2）与 hub tsc 0 error；Android :core:protocol:test 与 :app Stage1UxAndSearchTest / KeepAliveAndLocalAlertTest 全绿。`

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
- **Handoff Snapshot**：`2026-12-04 完成 Stage 2：desktop/src/config.cjs 新增 allowOverlayVpn（默认 false）与 desktopNotifications（默认 true）；lan-ingress.cjs 支持设置显式开启后放行 Tailscale/ZeroTier/WireGuard 加密组网网卡（含 100.64/10，默认严格拦截，RL-7）；ipc.cjs/preload.cjs 落地白名单受控 open-in-tool（vscode/antigravity/terminal，校验开放目录白名单、零未转义 shell 拼接）、restart-runner 与 ota-info（读取 ANYHARNESS_UPDATE_DIR 生成 /anyharness/update 二维码与版本摘要）；tray.cjs 支持单击/双击唤起、待批与运行态提示、高频右键菜单（显示二维码/复制连接地址/重启 Runner/防休眠/启停服务）与受控节流 Windows 原生 Toast 通知；workspaces.js/settings.js/index.html/renderer.js 补齐快捷打开/复制路径/展开全部会话、加密组网与原生通知开关及 OTA 二维码展示。验证：desktop 31/31 单测（含 allowOverlayVpn 默认关闭与显式放行测试）及 node desktop/scripts/dev.cjs --hidden-test 全部通过。`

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
- **Handoff Snapshot**：`2026-12-04 完成 Stage 3 并正式封版归档 v0.9.0（三轮收官）：同步升级 desktop/package.json 与 android/app/build.gradle.kts 至 0.9.0 (versionCode=9)；通过 cli/hub tsc --noEmit 0 错、Hub 核心单测（7/7）、Desktop 全部单测（31/31）及 Electron --hidden-test、Android :core:protocol:test / :core:data:testDebugUnitTest / :app Stage 0 & Stage 1 必要单测；成功构建 Android v0.9.0 APK（21.99 MB，SHA-256 958f0565...）与 Windows 桌面包（含 hapi.exe 与 updates/android.apk + manifest.json）；完成 Post-Round Delivery Routine：同步至 D:\Tools\AnyHarnessDesktop，刷新 Medium 完整性桌面快捷方式 C:\Users\11476\Desktop\AnyHarness.lnk，D:\Tools\AnyHarnessDesktop\AnyHarness.exe --hidden-test 自检退出码 0，彻底清理 desktop/.runtime、desktop/dist、cli/dist-exe 与临时构建目录；归档 v0.9.0 三件套只读并同步更新 README/ROADMAP/PRODUCT/AGENTS.md。`
