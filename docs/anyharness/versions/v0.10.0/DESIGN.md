# AnyHarness v0.10.0 技术架构设计（DESIGN · 稳态修复与交互重构）

- **文档角色**：`v0.10.0` 技术架构、协议契约、模块落点与刚性红线
- **触发口令**：**「开始 v0.10.0」**（第一批 Stage 0–1；第二批 Stage 2–4）
- **状态**：Draft · 待执行
- **最近更新**：2026-12-05
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端；不擅自提交** | 所有变更仅保留在本地仓库，未获明确指示不执行 commit / push / release。 |
| **RL-2** | **单一状态词表与唯一默认配置源** | `shared/src` 导出唯一的 `sessionDisplayStatus` 与 `AppErrorCode`；Agent 默认模型/权限/执行模式仅由 Hub 持久化，电脑与手机共同读取，严禁各端自造默认规则或状态文案。 |
| **RL-3** | **前台服务安全启动与连崩熔断兜底** | 任何经 `startForegroundService` 启动的分支必须立即受保护调用 `startForeground` 或根本不走前台启动；`HapiApp` 必须具备 60s 内连崩 2 次进入安全模式的熔断器，杜绝启动死循环。 |
| **RL-4** | **Windows 子进程统一收口与零意外黑框** | 所有后台 CLI / git / 模型探测 / IDE 启动器统一经 `safeSpawn`（强制 `windowsHide: true`、解析 `.cmd` 垫片且 `shell: false`），并配静态/单元测试禁止新增裸 `spawn`/`execFile`；仅「打开终端」允许显示窗口。 |
| **RL-5** | **结构化错误与零敏感/底层信息泄露** | Hub / CLI 统一返回 `{ code, message, detail? }`，双端经错误码映射中文提示与操作按钮；严禁向 UI 暴露原始英文堆栈、`stderr` 原文、CLI 参数、`hapi-blobs` 绝对路径、PID 或凭证。 |
| **RL-6** | **附件路径白名单与标题零污染** | Hub 转发/接收 `attachments[].path` 必须校验位于 `hapi-blobs` 根目录下；标题归一化强制剥离 `@路径` 标记，绝不以临时路径作为会话标题。 |
| **RL-7** | **信息净减与高危操作二次确认** | 界面新增任意元素须同步移除重复/冗余信息；开发者技术细节统一归口「诊断」页；「全部撤销设备」与 `Always Proceed` 等高危操作必须二次确认。 |
| **RL-8** | **不破坏 `shared/fixtures/` 黄金夹具契约** | 若变更涉及线协议字段，必须同步更新 `shared/fixtures/` 与 Android `:core:protocol` / `:core:data` 一致性测试。 |
| **RL-9** | **标准交付收尾不留构建垃圾** | 发版严格执行 Post-Round Delivery Routine：同步 `D:\Tools\AnyHarnessDesktop`、刷新 Medium 权限快捷方式、清理中间产物并交付可点击 Android APK 路径。 |

---

## 2. Stage 0 架构 · 崩溃根治、Windows 零黑框与连接稳态 {#arch-stage0}

### 2.1 Android `TaskWatchService` 防崩修复与连崩安全模式
- **`TaskWatchService.kt`（[TaskWatchService.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/taskwatch/TaskWatchService.kt)）**：
  - `ensureKeepAlive` / `start` 调用 `startForegroundService` 前先校验通知/开关前提，并区分普通 `startService`（用于 `ACTION_SHOW` / `ACTION_STOP` / `ACTION_RELEASE_KEEP_ALIVE`）；
  - `onStartCommand` 若经前台启动，无论后续是否早退均先调用受 `try/catch` 保护的 `ensureForeground()` 再按条件 `stopSelf()`，杜绝 `ForegroundServiceDidNotStartInTimeException`；
  - `ensureForeground()` 仅在 `startForeground()` 成功后才置位 `isForegroundStarted = true`，捕获 `ForegroundServiceStartNotAllowedException` / `SecurityException` 后记录诊断日志并平滑 `stopSelf()`；
  - 为 `TaskWatchService.scope` 与 `AppGraph.startKeepAliveAndLocalAlerts` 补齐 `CoroutineExceptionHandler` 与外层 `try/catch`。
- **连崩安全模式（[HapiApp.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/HapiApp.kt) & [AppDiagnosticsLog.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/settings/AppDiagnosticsLog.kt)）**：
  - 崩溃处理器将时间戳写入轻量 `SharedPreferences` 环缓冲（保留最近 3 次崩溃时间）；
  - `HapiApp.onCreate` 检测 60 秒内崩溃 ≥ 2 次时置位 `SafeModeState.active = true`：跳过 `startKeepAliveAndLocalAlerts()` 与灵动岛恢复、清理易损临时缓存，主界面顶部渲染可一键复制/导出堆栈的「安全模式」提示条，用户点击「恢复正常模式」或冷启无崩后自动解除。
- **Compose 渲染防御**：`ChatTranscript.kt` 列表输入强制 `rows.distinctBy { it.id }`；排查并移除 `ChatViewModel.kt`、`ChatComposerController.kt`、`ComposerAttachments.kt`、`SessionConfigSheet.kt` 中的高危 `!!` 与不安全强转。

### 2.2 Windows 统一 `safeSpawn` 与桌面启动器修复
- **CLI `cli/src/utils/safeSpawn.ts`**：
  - 提供 `spawnHidden`、`execFileHidden`、`execFileSyncHidden`，在 `win32` 下强制 `windowsHide: true`、解析 `.cmd`/`.bat` 垫片至真实目标可执行文件（参考 `codex/utils/codexExecutable.ts`）并保持 `shell: false`；
  - 将 `agyHeadlessDriver.ts:109`、`spawnHappyCLI.ts:186`（改为 win32 无条件隐藏）、`AcpStdioTransport.ts`（`dsh.cmd`）、`git.ts`、`worktreeEnv.ts`、`codex/shared/runtime.ts`、`*Models.ts` 全部接入 `safeSpawn`；
  - 停用非主力 Agent（`claude / opencode / pi / cursor / kimi / grok / copilot`）的自动能力探测，从源头消除多余进程启动与 `opencodeModelVariants.ts` 的 `ps` 报错。
- **Desktop `desktop/src/main/ipc.cjs`**：
  - `openDirectoryInTool` 中 `vscode` / `antigravity` 改为 `windowsHide: true` 且优先 GUI `.exe`（仅 `terminal` 保留 `windowsHide: false` 并补齐 PowerShell / cmd 的 `cwd` 参数）；
  - 修复 `spawnDetached` 同步 `resolve()` 导致异步 `'error'` 无法触发候选列表降级的 Bug：改为监听 `'spawn'` resolve、`'error'` reject。

### 2.3 连接探测与真实设备名
- **`EndpointRouter.kt`**：`PUBLIC_PROBE_TIMEOUT_MS` 由 `2500ms` 提升至 `5000ms`；明确分离 `HubReachability`（手机↔Hub）、`HostPresence`（电脑 Runner 在线）与 `SessionDisplayStatus`（单条会话状态），探测超时仅作延迟提示，不再驱动「离线」标签。
- **真实设备名**：
  - Android 在 `HubSession.kt` 添加 `User-Agent` 拦截器（`AnyHarness-Android/<ver> (<Manufacturer> <Model>)`），并在配对与 `DeviceRegistrar` 请求体显式携带 `deviceModel` / `deviceName`；
  - Hub `hub/src/web/routes/auth.ts` 丢弃匹配 `/^(okhttp|curl|dart)\//i` 的 UA 兜底；`accessDeviceStore.ts` 支持按同设备指纹合并或定期清理已撤销/长期陈旧设备记录。

---

## 3. Stage 1 架构 · 休眠配置、统一状态词表、标题/附件与默认设置中心 {#arch-stage1}

### 3.1 `shared/src` 三大统一底座
1. **统一会话展示状态（`shared/src/sessionDisplayStatus.ts`）**：
   - 导出单一函数 `deriveSessionDisplayStatus(session, hostOnline)`，返回枚举：`running`（运行中）｜`needs_approval`（等待审批）｜`completed`（已完成）｜`dormant`（休眠 · 可续聊）｜`archived`（已归档）｜`host_offline`（电脑未连接）；
   - Hub、Desktop 与 Android（同步至 `:core:protocol`）全部消费同一套状态判定，消除 `WorkbenchTab` 把「本轮结束」归入「正在运行」、Desktop 展示「未归档」与手机展示「已停止/离线」的割裂。
2. **统一结构化错误码（`shared/src/errorCodes.ts`）**：
   - 定义 `AppErrorCode`（如 `SESSION_INACTIVE`、`MACHINE_OFFLINE`、`AGY_TOOL_DENIED`、`AGY_AUTH_REQUIRED`、`AGY_QUOTA_LIMITED`、`MODEL_LOAD_TIMEOUT`、`ATTACHMENT_PATH_INVALID`、`INVALID_BODY` 等）及 `{ code, message, detail? }` 契约；
   - Hub 抽 `jsonError(c, status, code, message, detail?)` 逐步替换 `sessions.ts` / `messages.ts` / `guards.ts` 中的自由文本错误，并抽取 `resumeErrorStatus(code)` 消除三处重复映射。
3. **集中式默认设置契约（`shared/src/agentDefaults.ts`）**：
   - 定义 `AgentDefaultsMap`（按主力 Agent `agy / codex / dsh` 保存 `model`、`permissionMode`、`executionMode`、`sandbox`），由 Hub 持久化并提供 `GET /api/agent-defaults` 与 `PUT /api/agent-defaults`；
   - 电脑端「Agent 环境」页读写该接口，手机端新建会话自动拉取并继承默认值。

### 3.2 休眠会话配置落盘与服务端自动恢复
- **Hub 路由与缓存（[sessions.ts](../../../../hub/src/web/routes/sessions.ts) / [sessionCache.ts](../../../../hub/src/sync/sessionCache.ts) / [sessionLifecycleService.ts](../../../../hub/src/sync/sessionLifecycleService.ts)）**：
  - 放开 `POST /sessions/:id/model`、`model-reasoning-effort`、`execution-mode`、`sandbox` 的 `requireActive: true` 限制（保留 `controlledByUser` 校验）；
  - 扩展 `sessionCache.applySessionConfig` 持久化 `preferredModel`、`preferredEffort`、`preferredExecutionMode`、`preferredSandbox` 至会话元数据；
  - 补全 `resumeSessionUnlocked` 读取上述持久化偏好并传入 CLI 启动参数，同时消除 `session.metadata!` 非空断言隐患与 `resumeTails` 永久挂起超时风险。
- **服务端自动恢复投递**：`POST /sessions/:id/messages` 遇到休眠会话时在 Hub 内部串行执行 `resumeSession` → 幂等投递（复用 `localId`），免去手机端 409 往返竞态。

### 3.3 AGY 权限纠偏、桌面/CLI 存储边界与标题/附件治理
- **AGY 权限与存储边界**：
  - `agyHeadlessDriver.ts` 与前端能力目录对齐：无头 AGY 仅暴露实际生效的执行控制，不再误导性地展示无效 `Request Review`；将 `auto-denied` stderr 捕获转化为结构化 `AGY_TOOL_DENIED` 事件（携带被拒工具名），手机端渲染中文操作卡片（支持二次确认后一键切为 `Always Proceed` 并重试）；
  - 实测验证 `agy --conversation <desktop-uuid>` 能否直接续聊 `~/.gemini/antigravity` 桌面会话：若 CLI 隔离不支持续写，则在 `localSessionSync.ts` 与 UI 明确标示桌面会话为只读/支持「基于此上下文新建续聊」。
- **标题归一化与附件安全**：
  - `cli/src/agent/nativeSessionTitle.ts` 复用/强化 `@路径` 剥离逻辑（兼容含空格 Windows 路径与 `hapi-blobs`），剥离后为空则返回 `null`，由 UI 回退至首句正文或「图片对话」；`attachmentFormatter.ts` 将 `@path` 移至正文之后；
  - `hub/src/sync/messageService.ts` 校验 `attachments[].path` 必须落于 `hapi-blobs` 目录内；`cli/src/modules/common/handlers/uploads.ts` 增加 7 天过期 TTL 启动清扫；`notifications/sessionInfo.ts` 路径拆分兼容 Windows `\` 分隔符。

---

## 4. Stage 2 架构 · 手机端灵动岛、阅读减密与新建入口统一 {#arch-stage2}

### 4.1 灵动岛重构（`TaskCapsule.kt` / `CapsulePanel.kt` / `CapsuleTools.kt`）
- **目录唯一排序**：移除 `CapsuleTools.kt` 状态优先排序与顶部冗余「全部任务」切换，统一复用按目录分组的比较器；在 `DirectoryGrouping.kt` 过滤 `name` 与 `path` 同为空的条目，确保「自由对话」有稳定本地化标题，长目录名采用 2 行或 `TextOverflow.MiddleEllipsis`，并展示「运行中/总会话数」徽标。
- **高度调节与强可读性**：默认展开高度上限由 68% 降至 45% 屏高，支持顶部/底部拖拽手柄或紧凑/半屏/大屏三档切换并持久化至 `HarnessPrefs`；提升面板背景不透明度（≥ 97%）避免壁纸透出干扰文字，补齐滚动指示；清理不可点击的底部 `FLAG_NOT_TOUCHABLE` 假关闭区。
- **明确关闭与收起按钮**：顶部 `✕` 按钮热区 ≥ 40dp，绑定显式 `onHideCapsule`（关闭/隐藏悬浮窗并保持全局保活不受误杀）；将「停止后台服务」保留为独立操作；`∨` 替换为清晰的收起图标与语义提示。

### 4.2 手机端聊天排版减密、图片预览与控制栏修复
- **排版与中文标点修复（[Markdown.kt](../../../../android/app/src/main/kotlin/app/hapi/companion/ui/markdown/Markdown.kt) & `ThemePrefs.kt`）**：
  - 修复行内代码混用 `FontFamily.Monospace` 引起的中文全角标点空隙（行内代码改用比例/CJK 兼容样式与柔和微底色，正文补齐 `LineBreak.Paragraph` 与 `LineHeightStyle` 调优）；
  - `ThemePrefs` 新增阅读字号档位（紧凑 / 标准 / 舒适），全局注入 `CompositionLocal`；文件路径显示使用可区分 `I` 与 `l` 的等宽字体。
- **工具去重、图片预览与控制栏清晰化**：
  - `ToolGroupBlockView.kt` 与 `ChatHost.kt` 对连续同名工具去重合并计数（如 `读取文件 ×4`），路径仅显示文件名/相对路径，隐藏 `hapi-blobs` 绝对路径；修复系统提示重复拼接 `was auto-denied` 及无说明的孤立 `ⓘ` 图标；
  - `ChatComposer.kt` 附件缩略图增加点击回调，弹出全屏/半屏图片预览器（支持手势缩放与底部同步编辑草稿文字）；模型芯片直接显示当前生效模型名（替代笼统「默认模型」）；顶部「改动」按钮优化为「文件改动」并带改动数提示；
  - 修复停止按钮显隐条件：只要 `session.thinking == true` 即始终显示明确的「停止」按钮，不再被 `canSteer && !hasDraft` 隐藏；
  - `SessionCapabilityController.kt` 拉取模型目录外层包裹 `withTimeoutOrNull(15_000L)`，超时转 `Failed` 并提供重试按钮；`SessionConfigSheet.kt` 全面中文化（权限/执行模式）、移除 `--sandbox` / `--device-auth` 文案、合并重复「模型」标题、将「刷新当前目录」改为「刷新模型列表」，为 `Always Proceed` 增加风险说明与确认弹窗。

### 4.3 新建入口合并与字符串收口
- 抽象统一 `AgentCatalog` 与单源新建组件（供 `NewSessionScreen`、`QuickNewWindowSheet`、`CapsulePanel` 复用），仅展示电脑端探测为「就绪」的主力 Agent，提高选中态高亮对比度，自动加载 Hub `GET /api/agent-defaults`；移除主机 `win32 / CLI 版本 / CPU·Mem` 等技术字段及「简单 / 工作树」生涩术语。
- 将 `Home` / `ChatScreen` / `SessionConfigSheet` / `TaskWatchService` / `UnifiedSettingsTab` 中的硬编码中英文字符串系统迁入 `strings.xml`，清理设置页开发者术语（`Hub 存储空间`、`Token 用量`、`Claude Editorial 主题`、`AnyHarness Diagnostics`、`hub-images`、`Hub`），按 `AppErrorCode` 渲染友好中文提示；为工作台列表底部补足 FAB 避让 `contentPadding`。

---

## 5. Stage 3 架构 · 电脑端状态驱动重构、降噪与单测补齐 {#arch-stage3}

### 5.1 纯函数抽离与未配对/已配对双态（`desktop/src/ui/logic.js`）
- 新建无 DOM 依赖的纯函数模块 `desktop/src/ui/logic.js`，集中承载：`pairingMode(devices, showAddQr)`、`deviceDisplayName(dev)`、`healthSummary(items)`、`channelGrade(net)`、`sessionDisplayStatus(session, hostOnline)`、`qrCountdown(expiresAt, now)`，供所有页面复用并直接用 `bun test` 覆盖。
- **连接与设备页（`connect.js` & `renderer.js`）**：
  - 当 `activeDevices.length > 0` 且用户未主动点开「添加新手机」时，自动隐藏二维码卡片并**暂停 `refreshPairing` 轮询与令牌签发**；
  - 统一二维码倒计时文案（110s），将公网/局域网地址拆行独立展示（折叠于「手动连接地址」）并去掉「绝不写入本地日志」文案；「全部撤销」在 `devices.length >= 1` 时可见并弹出二次确认模态框。

### 5.2 工作目录可交互化、真实自检与默认设置中心
- **工作目录与窗口页（`workspaces.js`）**：默认紧凑折叠目录卡片（1–2 主操作 + `···` 菜单），点击目录展开会话；为会话行接通点击定位/打开、终止运行中会话与归档 API；切换统一状态词表并移除「未归档」；精简侧栏导航标签并设 `white-space: nowrap` 防窄窗折行。
- **Agent 环境页（`agents.js` & `health-monitor.cjs`）**：
  - `health-monitor.cjs` 按 `level === 'ok'` 判定总体健康，网络需双通道（若已配公网）均健康才标绿，Agent 需主力均就绪才标绿；精简与其他页面重复的自检项；侧栏状态点仅异常时显示并带悬浮原因；
  - 在 AGY / Codex / DSH 卡片内嵌入「默认模型 / 默认权限 / 执行模式」选择器，读写 Hub `/api/agent-defaults`；将「探测来源：已保存配置」「本机凭据就绪」替换为直白文案，明确 `...` 菜单项名称。
- **全局降噪、控件辨识度与错误可见化**：
  - 侧栏底部「炭墨黑 / 关闭缩至托盘」改为明显可点击按钮/开关样式；主界面不再混排 CLI 内部版本号；
  - 删除 `controller.cjs` 中重复构造的 `HealthMonitor` 与 `WorkspaceService` 死代码；清理 `hub/src/web/routes/guards.ts` 冗余 `instanceof` 与陈旧设备记录定期清理；
  - 清理 `index.html` 12 处英文 eyebrow 及多处重复的 `0.0.0.0:port` / `127.0.0.1:port` / `PID` / `协议 v1` / `100.64/10` 文案，统一收进「设置 → 诊断（含一键复制诊断包）」；设置页拆为高频基础项（展开）+ 高级网络与隧道（默认折叠）；
  - 将 `renderer.js`、`connect.js`、`controller.cjs`、`health-monitor.cjs`、`config.cjs` 中 8 处空 `catch {}` 接入 `logRing` 与顶部轻量「最近异常」提示胶囊。

---

## 6. Stage 4 架构 · 回归验证矩阵与双端交付 {#arch-stage4}

- **自动化验证矩阵**：
  - `shared`：`tsc --noEmit` + `bun test`（覆盖 `sessionDisplayStatus`、`errorCodes`、`agentDefaults`）；
  - `cli`：`tsc --noEmit` + `bun test`（含 `safeSpawn` 隐藏窗口守卫、`@路径` 标题归一化、AGY 结构化拒绝事件、附件 TTL 清理）；
  - `hub`：`tsc --noEmit` + `bun test`（含休眠会话切模型/恢复带入、服务端自动恢复发消息、`attachments[].path` 越界拦截、`okhttp` 设备名过滤、`/api/agent-defaults`）；
  - `desktop`：`bun test`（含新增 `ui/logic.test.cjs` 与 `ipc.test.cjs`）+ `node desktop/scripts/dev.cjs --hidden-test`；
  - `android`：`.\gradlew.bat :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest`（含发消息不崩溃与连崩安全模式单测、灵动岛目录排序与关闭单测、模型加载超时单测）。
- **交付打包**：同步版本号至 `0.10.0`（Android `versionCode=10`），执行标准 Post-Round Delivery Routine 并归档 `v0.10.0` 文档。
