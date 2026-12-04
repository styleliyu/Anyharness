# AnyHarness v0.7.0 产品需求文档（PRD · 第一轮）

- **文档角色**：`v0.7.0`（三轮演进第 1 轮 · 地基重整与可观测）功能与体验规格
- **触发口令**：**「开始第一轮」**
- **状态**：Archived · 只读（`v0.7.0` 第一轮已完工并全仓回归归档）
- **最近更新**：2026-12-03
- **三轮衔接声明**：本轮聚焦**清理死孤岛、拆解巨石模块、消除深层嵌套与生硬实现、补齐四端统一可观测与电脑防休眠、修正设置归位及落地「自由对话」地基**；CLI 流式提速 / Codex 便携 Diff / 文件传输原子化归入 **`v0.8.0`**，按需保活温和提醒 / 深度检索 / 单手效率及 **`v0.5.0`–`v0.9.0` 双端统一打包**归入 **`v0.9.0`**（见 [ROADMAP.md](../../ROADMAP.md)）。
- **渐进式阅读提示**：请由 [EXECUTION.md](EXECUTION.md) 按当前活跃 Stage 指定的 `#anchor` 切片查阅，勿预加载后续 Stage。

---

## 1. 版本定位与设置中心归位总纲 {#sec-1-vision}

### 1.1 为什么先做 `v0.7.0` 地基轮
在引入 `v0.8.0` / `v0.9.0` 新能力前，先彻底扫清仓库内历史巨石文件、零调用死孤岛、失效假开关与深层嵌套逻辑，并立起统一的健康/性能/日志可观测底座与「自由对话」目录契约，确保后续两轮开发上下文更干净、改动面更小、缺陷率更低。

### 1.2 双端「设置中心」归位总纲（三轮持续遵循） {#sec-1-settings-taxonomy}
所有低频/全局/偏好类开关必须严格收敛至双端「设置中心」，禁止散落污染工作台或对话主界面：

| 端 | 设置分区 | 归位收纳项（`v0.7.0` 立基，`v0.8.0`/`v0.9.0` 按槽接入） |
|---|---|---|
| **Android 手机端<br>（`UnifiedSettingsTab`）** | `01 · 连接与网络` | 多电脑切换（展示主机名与在线态）、当前活跃通道（局域网直连/公网中继 + 实时 RTT 评级）、一键双通道测速与诊断工具、主机CPU/内存概况 |
| | `02 · 灵动岛与保活` | **启用灵动岛悬浮窗（真实生效）**、应用内自动隐藏、悬浮窗权限实时刷新检测；*(预留 `v0.9.0` 智能按需/全天候保活开关与省电白名单引导)* |
| | `03 · 提醒与通知` | *(预留 `v0.9.0` 审批/完成/异常三类独立提醒级别与样式，默认无震动 + 快捷审批开关 + 系统通知通道直达)* |
| | `04 · 外观与阅读` | 主题与配色（含 OLED 纯黑）、**代码块自动折行（真实生效）**；*(预留 `v0.8.0` Diff 默认软换行、`v0.9.0` 单手快捷短语管理)* |
| | `05 · 存储与诊断` | 缓存占用与清理、本地轻量崩溃/错误日志导出诊断包、应用更新；*(清理已废弃的旧 `SettingsScreen` 孤立路由)* |
| **Windows 电脑端<br>（`04 · 设置`）** | `01 · 网络与通道` | 自动双通道 / Cloudflared（**补齐 Token 模式自定义域名输入框**） / 自定义固定域名、一键双通道测速；*(预留 `v0.9.0` Tailscale/WireGuard 加密网卡可选放行)* |
| | `02 · 运行与电源` | **开机自动静默常驻托盘（真正带 `--hidden` 启动）**、**活跃任务自动防休眠开关（默认开启）**、关闭主窗行为（缩托盘 / 退出） |
| | `03 · 设备与安全` | 已配对手机列表（**真实展示自定义名/型号/最近活跃时间/在线态**，支持重命名与二次确认撤销）；Manager 接口改走独立本机回环监听（后台行为，无需用户开关） |
| | `04 · 诊断与更新` | 一键导出脱敏诊断包；*(预留 `v0.9.0` Android OTA 更新二维码/版本摘要)* |

---

## 2. Stage 0 需求 · 死孤岛安全清仓与冗余链路瘦身 {#fr-stage0}

### FR-0.1 零调用死代码与冗余安全面清理
安全移除以下经代码审计确认 **0 生产 UI/业务调用** 的历史孤岛模块（保留 `shared/fixtures/` 全部 Golden Fixtures 兼容性）：
- **Scratchlist 后端与协议残留**：移除 `hub/src/scratchlistAttachments/*`、`shared/src/scratchlistAttachments.ts`、`hub/src/web/routes/sessions.ts` 内 9 条 Scratchlist 路由、Android `ScratchlistApi.kt` 与 `HapiApi` 7 个孤立方法。
- **多余内置语音转文字链路（手机输入法已原生覆盖）**：移除 Android 端 `Dictation.kt` / `MediaRecorderDictation.kt` 及其麦克风权限/按钮逻辑，移除 Hub 侧网页实时语音 WS 代理（`/api/voice/gemini-ws`、`/api/voice/qwen-ws`）、`voice.ts` 冗余听写与遥测桩代码、`shared/src/voice*.ts`。
- **CLI 无用写口与死栈**：移除 0 调用的 `RPC_METHODS.WriteFile`（非原子写安全面）、`RPC_METHODS.GetDirectoryTree`、`difftastic` 无用处理器与嵌入二进制资产、旧版 `cli/src/codex/codexRemoteLauncher.ts` 等 ~5000 行无调用启动栈、`cli/src/agent/AgentRegistry.ts` 与 `runAgentSession.ts`。
- **Hub 去 Web 化残留孤岛**：移除 `web/` 删除后彻底失效的 Web Push VAPID、无客户端的 iOS APNs、已被统一本地会话同步取代的 `codexDesktop.ts`（~2440 行）/ `piSessions.ts` / `opencodeSessions.ts`、0 客户端调用的 `WorkGraph`，以及 Desktop 已硬关闭且无配置入口的 `Telegram` / `ServerChan` 渠道挂接。
- **明确保留**：Android 原生推送链路（`hub/src/fcm/`、`hub/src/push-native/`、Android `fcm/`）本轮不动，`v0.9.0` 再评估是否被纯本地 SSE 提醒取代；全部 `shared/fixtures/` 保持可解码（Scratchlist SSE 补丁字段改为宽容忽略并同步更新用例）。

---

## 3. Stage 1 需求 · 巨石文件拆解、扁平重构与数据层统一 {#fr-stage1}

### FR-1.1 核心巨石模块边界拆解
在不改变对外业务契约前提下，将三个核心上帝文件按清晰领域拆薄，并同步清理深层 `if/else` 嵌套、生硬循环与跨处复制粘贴：
- **Hub `syncEngine.ts`（5,395 行）**：按单一职责拆出 `SessionLifecycleService`（resume/reopen/archive/handoff）、`ConversationHistoryService`（fork/rewind），并清理 Stage 0 已移除模块对应的残留分支。
- **CLI `runner/run.ts`（2,170 行）**：拆分 `startRunner()`（1,908 行单函数）为 `RunnerStateStore`、`SessionProcessManager`（spawn/stop/webhook）与 `RunnerVersionHandoff`。
- **Android `ChatViewModel.kt`（2,758 行）**：抽离独立的 `SessionCapabilityController`、`ChatComposerController`、`ChatQueueController`，将 `ChatViewModel` 瘦身为清晰的协调层，消除散落各处的硬编码 `flavor == "..."` 分支。

### FR-1.2 跨 Agent 共享数据层收口
- 将 `android/.../feature/diff/`（`SessionDiffModels.kt` / `SessionDiffPanel.kt`）统一接入 `FilesGateway` 与 `FilePreviewCache`，彻底消除与 `FilesViewModel.kt` 重复实现的 Git Status/Numstat/Diff 拉取逻辑（为 `v0.8.0` Codex 便携 Diff 审查打好单一数据源地基）。
- 清理 Android 孤立的旧版 `SettingsHubScreen` / `SettingsScreen` 冗余路由，统一收归 `UnifiedSettingsTab`。

---

## 4. Stage 2 需求 · 四端统一可观测、电脑稳态与设置纠偏 {#fr-stage2}

### FR-2.1 四端统一健康性能指标与日志体系
- **Hub 统一诊断指标口**：新增受权接口 `GET /api/diagnostics`，统一暴露 Hub 运行时长、进程 RSS 内存、活跃 SSE 连接数、SSE 重放 `ok`/`gap` 与背压掐断计数（消除静默掐断盲区）、关键 RPC 耗时/超时/错误统计及已缓存的托管 `MachineHealth`（CPU/内存/uptime）。
- **CLI 日志修复**：修复 `cli/src/ui/logger.ts` 的 `debugLargeJson()` 漏 `return` 性能 Bug、补充日志大小轮转与脱敏、移除失效远端调试 POST 死代码。
- **Windows 桌面结构化实时日志抽屉**：在 `desktop/src/runtime/` 与主控层建立 1000 条结构化脱敏环形日志缓存（含时间戳、来源 `hub`/`runner`/`tunnel`/`cli`、级别 `info`/`warn`/`error`），通过节流 IPC 推送；界面平时静默收起、排障一键呼出，支持来源/级别/关键词过滤、暂停滚屏与一键复制脱敏诊断包（不做交互式终端）。
- **Android 轻量错误与诊断日志**：建立本地受控环形日志与未捕获异常记录器，在设置中心提供一键复制/导出脱敏诊断信息。

### FR-2.2 Windows 电脑稳态、防休眠与设备管理纠偏
- **活跃任务自动防休眠 & 唤醒自愈**：通过 Electron `powerSaveBlocker` 在存在活跃会话时阻止 Windows 进入休眠冻死远程 Agent（可在设置与托盘一键开关）；监听 `powerMonitor.on('resume')` 与网络变更事件，自动刷新 `LanIngress` 局域网 IP、重新探测通道并校验 Hub/Runner 存活性。
- **Hub / Runner 异常自愈与周期心跳**：为 Hub 与 Runner 补充指数退避自动恢复（对齐 `TunnelIngress`）与主进程未捕获异常日志；为 `HealthMonitor` 增加受控周期轻心跳探测并统计 RTT/断连次数。
- **真实开机静默托盘与设置补洞**：修复开机自启补齐 `--hidden` 静默常驻托盘，并在设置中提供「关闭主窗：缩至托盘 / 直接退出」偏好（首次缩托盘给出一次性提示）；修复 `Cloudflared Token` 模式缺失公开域名输入框的 Bug；修正顶栏硬编码版本号改为动态读取 `app.getVersion()`；补齐 `dsh` 在 Windows 下的常见路径自动探测。
- **配对手机识别与 Manager 安全守卫**：在 `AccessDeviceStore` 持久化并更新设备型号/系统、自定义别名与 `lastUsedAt`，关联活跃 SSE 在线态，修复桌面端 `connect.js` 字段错配 Bug 并补充重命名与撤销二次确认；将 `POST /api/manager/auth`、`/api/pairing-grants` 与 `/api/access-devices/*` 迁至 Hub 独立的本机回环管理监听，局域网与隧道入口均不可达（注：隧道客户端从 `localhost` 回源，单纯校验来源 IP 无效），并为鉴权类接口增加失败限速。

### FR-2.3 Android 设置中心双通道诊断与假开关修复
- 在手机 `UnifiedSettingsTab` 接入 `EndpointRouter.state`（展示当前 `局域网直连` / `公网中继` + 实时 RTT 毫秒数与四级评级）及托管主机 CPU/内存概况，提供**一键双通道测速诊断与重新竞速切换**工具。
- 多电脑切换列表展示主机显示名与在线状态（替代裸域名/IP）；`外观与阅读` 分区补齐已有 `ThemeMode.OLED` 纯黑主题的可见入口。
- 彻底修好两个失效假开关：**`启用灵动岛悬浮窗`**（关闭即停止服务并隐藏各入口）与 **`代码块自动折行`**（真正透传至 `CodeBlock` 与 `CliOutputBlockView`）；在 `ON_RESUME` 自动刷新悬浮窗权限状态。

---

## 5. Stage 3 需求 · 目录纠偏与「自由对话」一等公民地基 {#fr-stage3}

### FR-3.1 工作目录一致性 Bug 修复
- **消灭 Desktop 隐藏目录幽灵卡片**：在桌面端隐藏某工作目录时，同步通知 Hub `PATCH /api/projects/:id { visibility: 'removed' }`，确保手机端目录视图同步隐藏、不再出现无法新建的幽灵目录。
- **修复父子目录重复挂账与边界路径**：Android `DirectoriesTab` 采用与 Hub 一致的最长前缀归属算法，不再把子目录窗口同时挂在父目录和子目录两个卡片下；修复 POSIX 根路径与空字符串 `path: ""` 在灵动岛及列表里的空白行异常。

### FR-3.2 「自由对话 / 无固定目录」一等公民承接
- **电脑端托管自由工作区**：为不绑定特定代码仓库的对话定义受控隔离目录（如 `~/.anyharness/scratch`，默认自动纳入托管开放范围，不污染项目列表）。
- **AGY 无目录本地对话透出**：改造本地会话扫描与同步链路，允许无 `workspace_uris` 的 AGY 自由/草稿本地对话同步至 Hub，不再被三层连环丢弃。
- **双端「自由对话 / 未归类」分组与一键开聊**：Desktop 工作目录页与 Android `DirectoriesTab` 均提供独立的 **「自由对话 / 未归类」** 分组承接无固定目录窗口；手机端新建窗口支持「不选项目目录，直接开自由对话」。

---

## 6. 预期性能与非功能性需求（NFR） {#nfr-all}

| 编号 | 维度 | 可验证量化目标 |
|---|---|---|
| **NFR-1.1** | 诊断与日志开销 | Hub `GET /api/diagnostics` 响应 **P95 ≤ 25ms**，指标常驻内存 **≤ 2 MiB**；Desktop 日志环形缓冲硬上限 **1,000 条**、IPC 节流合帧 **150ms**，高频日志下渲染进程 **0 次 >50ms 长帧**；CLI 日志单文件上限 **10 MiB**、最多保留 **5 份**（磁盘硬上限 ≤ 50 MiB），生产态零无意义大对象序列化。 |
| **NFR-1.2** | 电脑自愈与功耗稳态 | 桌面周期轻心跳 **30s** 一次（停服立即销毁），空闲后台 CPU 均值 **≤ 1%**；休眠唤醒或切网后 `LanIngress` 刷新与双通道重探 **≤ 3s** 完成；Hub/Runner 崩溃首次自动拉起 **≤ 2s**（退避 `[2s, 5s, 15s, 30s]`，上限 5 次）；活跃会话归零后 `powerSaveBlocker` **≤ 5s** 内释放。 |
| **NFR-1.3** | 模块瘦身与代码复杂度 | 拆解后无循环依赖：`ChatViewModel.kt` **≤ 1,200 行**、`syncEngine.ts` **≤ 3,000 行**、`runner/run.ts` **≤ 900 行**；核心重构函数嵌套深度 **≤ 3 层**（对应 `RL-11`）。 |
| **NFR-1.4** | 安全与零回归 | 四端日志与诊断导出敏感凭证脱敏率 **100%**；主监听口对 Manager 路由返回 `404` 覆盖率 **100%**；`shared/fixtures/` 全部 Golden Fixtures 通过率 **100%**。 |
| **NFR-1.5** | 本轮交付边界 | 按三轮计划，双端统一构建（Windows + Android APK）延至 `v0.9.0` 末期统一执行；本轮以全仓自动化测试与本地冒烟收口归档。 |
