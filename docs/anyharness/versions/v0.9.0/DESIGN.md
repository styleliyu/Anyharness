# AnyHarness v0.9.0 技术架构设计（DESIGN · 第三轮）

- **文档角色**：`v0.9.0`（三轮演进第 3 轮）技术架构、协议契约与刚性红线
- **触发口令**：**「开始第三轮」**
- **状态**：Archived · 只读（v0.9.0 正式封版）
- **最近更新**：2026-12-04
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端** | 所有变更、阶段提交与封版 Tag 仅保留在本地仓库。 |
| **RL-2** | **零凭证泄露与跨命名空间严格隔离** | 全文检索 `/api/sessions/search` 强制按当前授权命名空间过滤，严禁跨命名空间泄露消息摘要。 |
| **RL-3** | **纯 SSE 实时事件流，零高频 HTTP 轮询** | 全局保活服务严格基于 SSE 长连接与 `Last-Event-ID` 断点续传；仅在握手 `resume: gap` 时允许单次静默补拉。 |
| **RL-4** | **纯本地零云端提醒且严格尊重用户设置** | 后台提醒完全由本地全局 SSE 驱动；审批/完成/异常三类提醒默认均**不震动**，设置变更立即生效且支持跳转系统 NotificationChannel。 |
| **RL-5** | **前台静默防打扰与事件幂等去重** | 正在前台浏览目标会话时不重复弹系统通知；基于事件 ID 的 LRU 去重集避免切网重连重复提醒；通知栏快捷审批必须幂等且走当前活跃 `EndpointRouter`。 |
| **RL-6** | **不破坏系统剪贴板与只读体验边界** | 聊天划词引用改由文本选区回调直接提取字符，严禁通过覆写系统剪贴板曲线实现。 |
| **RL-7** | **明文 HTTP 严格限定 RFC1918 局域网（及显式授权加密组网）** | 公网强制 HTTPS；Tailscale/WireGuard 网卡识别默认关闭、仅在桌面端设置显式开启后生效。 |
| **RL-8** | **设置归位与代码扁平化** | 所有保活、提醒、快捷短语、桌面通知与网卡选项归位至双端设置中心；延续早返回与单一职责。 |
| **RL-9** | **标准交付收尾不留构建垃圾** | 发版阶段严格执行 Post-Round Delivery Routine：同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 权限桌面快捷方式、清光冗余中间产物并核验 APK 可点击路径。 |

---

## 2. Stage 0 架构 · 智能按需全局保活与分级可配提醒 {#arch-stage0}

### 2.1 `TaskWatchService` 演进为全局按需保活引擎
- **共享 `HubGraph` 与全局 SSE**：`TaskWatchService` 不再自行 `new HubGraph(target.hubUrl, ...)`，改为通过 `AppGraph` 绑定当前活跃 `HubGraph`（自动共享 `EndpointRouter` 路由与单一连接池），并订阅 `SseSubscriptionKey.All` 接收全部窗口事件（同时保留可选的灵动岛单窗口聚焦投影）。
- **智能按需状态机（`KeepAlivePolicy`）**：
  - `SMART_ON_DEMAND`（默认）：监听 `SessionStore.sessions` —— 任一会话满足 `thinking == true || pendingRequestsCount > 0` 时进入 `ACTIVE` 并启动/保持前台服务；当全部会话转为闲置时启动 15 分钟 `IDLE_GRACE` 定时任务，期间有新活跃会话立即取消倒计时，到期后自动 `stopSelf()`；
  - `ALWAYS_ON`（设置可选）：配对状态下保持常驻；
  - 接入 `AndroidNetworkMonitor`（`ConnectivityManager.NetworkCallback`），切网瞬间触发 `EndpointRouter.reprobeNow()` + `SseEngine.requestReconnect()`。
- **国产 ROM 防杀体检**：基于 `PowerManager.isIgnoringBatteryOptimizations` 与 `NotificationManagerCompat.areNotificationsEnabled` 在设置内实时呈现状态并提供系统页快捷跳转。

### 2.2 分级可自定义本地通知架构
- **偏好存储（`NotificationPreferences` · DataStore）**：
  - 独立持久化 `approvalStyle`、`completedStyle`、`errorStyle`（枚举 `OFF | SILENT | BANNER_MUTED | SOUND | VIBRATE | SOUND_AND_VIBRATE`，**三者默认均为 `BANNER_MUTED` 无震动**）及 `quickApprovalActionsEnabled: Boolean = true`。
- **Android 8+ 通知渠道映射**：
  - 预注册语义组合渠道（`silent` / `banner_muted` / `sound` / `vibrate` / `sound_vibrate`），发通知时按对应事件当前选定的 `AlertStyle` 动态路由至匹配渠道，并提供 `ACTION_CHANNEL_NOTIFICATION_SETTINGS` 跳转系统微调。
- **去重与快捷审批闭环**：
  - 维护 `AppForegroundTracker.activeSessionId` 与最近 256 条已推送 `(eventKey)` LRU 集合；
  - 审批通知复用 `NotificationActionReceiver` + `PermissionActionWorker`，确认请求经 `HubGraph` 活跃 `EndpointRouter` 发送并带幂等保护，执行成功后自动取消对应通知。

---

## 3. Stage 1 架构 · 深度检索、单手提效与体验闭环 {#arch-stage1}

### 3.1 Hub 全文检索（`/api/sessions/search`）
- 在 `hub/src/store/` 新增只读检索查询（严格附带 `WHERE namespace = ?`，满足 `RL-2`），按 SQLite 索引（或 FTS5 / 索引 `LIKE` 按现有 schema 轻量演进）匹配会话标题/路径/Agent 以及消息正文与工具文本，提取命中前后上下文摘录（截断至 ≤160 字符并附高亮范围）；返回按时间与匹配权重排序的紧凑列表。
- Android 首页搜索栏结合 `SessionListSearch`（本地毫秒级元数据筛选）与 300ms 防抖的 Hub 全文检索结果合并渲染，支持跨目录筛选芯片（Agent / 状态 / 未读 / 时间）与批量归档。

### 3.2 聊天增强、单手短语与日常断头路修补
- **快捷短语**：DataStore 持久化可编辑列表 `QuickPromptPrefs`（默认 4 条高频中文短句），设置页提供增删改排序，聊天 `+` 菜单与灵动岛展开区直接消费。
- **聊天内搜索 & 导出**：在 `ChatScreen` 对当前会话消息流提供关键词定位器（上一处/下一处高亮滚动）；新增 `TranscriptExporter` 生成干净 Markdown 并通过 Android `Intent.ACTION_SEND` / 剪贴板导出。
- **关键体验修补点**：
  - `SelectionQuoteContainer.kt`：改为直接读取 Compose `Selection` / 文本区间提取文字回填 `QuoteDraft`，不再触发 `ClipboardManager` 覆写系统剪贴板（`RL-6`）；
  - 归档/删除闭环：`HomeScreen` 新增可折叠「已归档」分区（调用 `unarchive` / `delete`），活跃会话归档前加确认弹窗并弹 Undo Snackbar，聊天 `WindowStatusPopover` 补「归档」；
  - 审批与报错：`PendingApprovalCard` 复用 `formatCommandPreview` 展示命令/文件与 `1/N` 计数；`ChatHost` `ToolReader` 在会话存在对应待批请求时保留 `PendingPermissionFooter`；`AgentEventBlockView` 支持展开与复制错误全文；
  - 配对与灵动岛：`ManualEntryScreen` 支持解析完整 `hapicompanion://bind?...` 链接与可选 `lanUrl` 字段，移除“网页应用”旧文案；`ConnectionBanners` 点击触发重探重连；`TaskCapsule` 在 `HarnessPrefs` 持久化 `(x, y)` 坐标、开启时弹 Toast 提示、修复斜杠过滤空集与 Codex `Abort`/`AllowForSession`，`CompactChatComposer` 接通 Steer 与队列/限流条。

---

## 4. Stage 2 架构 · Windows 桌面便利性与网络增强 {#arch-stage2}

- **IDE/终端快捷打开**：`desktop/src/main/ipc.cjs` 新增受控白名单打开动作（`vscode` / `antigravity` / `terminal`，校验目标目录在开放工作区内，不拼接未转义 shell 命令）。
- **原生托盘与 Toast**：`desktop/src/main/tray.cjs` 接入 `pendingApprovals` 与服务运行态，支持单击显示主窗与扩展右键快捷菜单；基于 Electron `Notification` 在收到新审批/完工/崩溃事件且开关开启时发送轻量原生通知（内置节流去重）。
- **加密组网网卡可选放行**：`desktop/src/network/lan-ingress.cjs` 增加 `allowOverlayVpn: boolean` 配置参数（默认 `false`），开启时允许识别 `tailscale` / `zerotier` / `wg` 等加密组网接口 IPv4。
- **OTA 更新二维码**：在桌面设置 `04 · 诊断与更新` 读取 `ANYHARNESS_UPDATE_DIR` 下 APK 元数据并生成局域网下载二维码与版本展示。

---

## 5. Stage 3 架构 · 统一发版与收尾交付契约 {#arch-stage3}

- 版本号统一更新：`desktop/package.json`、`android/app/build.gradle.kts` 同步至 `0.9.0`。
- 全仓验收通过后按 `AGENTS.md` Post-Round Delivery Routine 执行：
  1. 构建 Windows 桌面包并同步至 `D:\Tools\AnyHarnessDesktop`，刷新 `C:\Users\11476\Desktop\AnyHarness.lnk`（Medium 权限）；
  2. 构建 Android APK 并记录可点击文件路径；
  3. 清理 `desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`.blockmap` 等冗余中间产物；
  4. 归档 `v0.9.0` 三件套为 Read-Only，更新 `README.md`、`ROADMAP.md` 与 `AGENTS.md`。
