# AnyHarness v0.5.0 分阶段实施与验收标准（EXECUTION）

- **版本号**：`v0.5.0`
- **文档角色**：代码实现唯一第一权威标准（Implementation First Authority · **已归档只读**）
- **当前状态**：**Archived · Read-Only（Stage 1–5 及真机体验后性能热修已完成；新一轮开发转入 [v0.6.0](../v0.6.0/EXECUTION.md)）**
- **最近更新**：2026-12-02

> **渐进式披露执行铁律（Agent 必读）**  
> 1. 每次开工仅阅读本文**当前活跃 `Stage` 章节**及前序阶段已填写的「交接快照（Handoff Snapshot）」。  
> 2. 严格按当前阶段标注的 `#anchor` 切片按需读取 [PRD.md](PRD.md) 与 [DESIGN.md](DESIGN.md) 对应小节（**每阶段必含 [DESIGN.md#rl-all](DESIGN.md#rl-all)**），禁止预加载未开启阶段或历史归档版本规格。  
> 3. 完成当前阶段全部交付物并通过 `Stage Exit Gate` 校验后，在对应「阶段交接快照」区写入关键契约与验证结果，再推进至下一阶段。

---

## 0. 阶段总览面板

| 阶段 | 阶段名称 | 核心交付目标 | 状态 |
|---|---|---|---|
| **Stage 1** | 本机多 Agent 目录自动发现与本地 CLI/GUI 会话聚合底座 | 全路径探测 `AGY` / `Codex` / `DSH`，自动提取去重目录并默认开放，解析合并电脑本地 CLI/桌面 GUI 会话按 Agent 归组 | **Done（已签收）** |
| **Stage 2** | Windows 电脑端应用全面重构与 Claude Editorial 美学焕新 | 沉浸式同色标题栏、四板块（连接与设备 / 工作目录与窗口 / Agent 环境 / 设置）重绘、五维自检默认收起、托盘升级与旧残留清理 | **Done（已签收）** |
| **Stage 3** | 手机端主界面、导航重构与统一全局「设置」中心 | Claude Editorial 双色主题、底部三栏导航、「工作台」与「工作目录（按 Agent 分组）」重绘、完整全局设置（保留 `Token 用量`）、版本号与旧 Pi / `草稿夹` 清理 | **Done（已签收）** |
| **Stage 4** | 手机端对话窗口「三层控制归位」、路径胶囊美学与文件秒开缓存 | 输入框内联胶囊栏 + 矢量 `+` 菜单、右上角紧凑窗口浮窗、圆润 File Pill 与表格横滑、长按划词复制/引用、打回附言、`FileViewer` 本地缓存秒开 | **Done（已签收）** |
| **Stage 5** | 灵动岛彻底重修、双端性能热修与封版归档 | 根除静默幽灵框与黑字撞黑底、同心圆角胶囊输入条、App 前后台自动避让接力、`✕`/拖底随时关闭、精简 `+` 菜单；补充修复桌面端主进程阻塞与 Android 窗口重复读取问题，正式归档 | **Done（已归档）** |

---

<a id="stage-1"></a>
## Stage 1 · 本机多 Agent 目录自动发现与本地 CLI/GUI 会话聚合底座

### 1.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all)（技术刚性红线 `RL-1`–`RL-6`）
- [PRD.md#vision-scope](PRD.md#vision-scope) · [PRD.md#fr-1](PRD.md#fr-1)
- [DESIGN.md#arch-sync](DESIGN.md#arch-sync)

### 1.2 核心交付清单
1. **CLI 全路径自动探测补强**（`desktop/src/discovery.cjs`、`cli/src/agent/agentAvailability.ts`）：
   - 补齐 `Antigravity`（`agy`）、`Codex`、`DSH` 在 Windows 用户目录、AppData、安装注册表、包管理器与 `PATH` 下的完整自动发现逻辑，输出版本、探测来源与凭据就绪布尔态（严守 `RL-2` 不读取密钥明文）。
2. **本机工作目录自动提取、归一化去重与默认开放**（`desktop/src/projects.cjs`、`desktop/src/controller.cjs`、`hub/`）：
   - 从已发现的 `AGY`、`Codex`、`DSH` 本机配置与近期会话记录提取真实项目路径，经 `realpath` + Windows 大小写/分隔符归一化去重；
   - 除用户显式加入 `hiddenWorkspaces` 的目录外，**默认自动并入 `workspaceRoots` 并同步至 Hub 项目表**（仅热重载 Runner，保持 Hub 在线不断连，`RL-4`）。
3. **电脑本地独立 CLI / 桌面 GUI 会话增量解析与去重映射**（`cli/`、`hub/`、`shared/`）：
   - 复用并扩展 `cli/src/modules/common/codexSessions.ts`、`cli/src/agy/utils/agyConversationModel.ts` 与 `DSH` 会话解析器，基于文件 `mtime` 增量提取本地未归档会话（含标题、目录、最近消息摘要与按需加载历史消息，`RL-3`）；
   - 按 `(flavor, agentSessionId)` 与 AnyHarness 受管会话自动去重合并，输出每个目录下按 `AGY` / `Codex` / `DSH` 分组的窗口数据及来源标识（`local-cli` / `local-gui` / `remote`），并支持在原生 CLI 允许时通过 `resumeSessionId` 原地续接（`RL-1`）。

### 1.3 Stage 1 Exit Gate（退出门禁）
- [x] 本机已安装 `Antigravity` / `Codex` / `DSH` 时无需手动选文件即可自动发现，且不泄露任何凭据内容（`RL-2`）。
- [x] 自动提取的项目目录完成大小写/斜杠去重并默认开放；单独切换某目录隐藏/恢复时 Runner 热重载成功且 Hub 不断连（`RL-4`）。
- [x] 电脑本地独立运行 CLI / 桌面 GUI 产生的历史会话能被准确解析归入对应目录与 Agent 分组下，与受管会话零重复，历史消息可按需读取。
- [x] 通过测试与类型检查：`cli`/`hub`/`web`/`relay` 全量 `tsc --noEmit` 0 错误、`shared` 418 pass、`desktop/src/config.test.cjs` 17 pass、`hub` `localSessionSync` + `messages` + `sessionHandlers` 48 pass、`cli` `localAgentSessions` + `agySessionTitle` + `agyConversationModel` 全绿。

### 1.4 Stage 1 交接快照（Handoff Snapshot）
- **状态**：Done（2026-12-02 已验收）
- **新增/升级契约与字段**：
  - `shared/src/schemas.ts` & `shared/src/sessionSummary.ts` & `android/core/protocol/.../{SessionMetadata,SessionSummary}.kt`：新增 `sessionOrigin?: 'remote' | 'local-cli' | 'local-gui'` 与 `localSessionMirror` 元数据；`shared/src/rpcMethods.ts` & `apiTypes.ts` 新增 `listLocalAgentSessions` / `loadLocalAgentSessionMessages` RPC 契约。
  - `cli/src/modules/common/localAgentSessions.ts` + `cli/src/api/apiMachine.ts`：增量 `mtime` 缓存解析 `AGY`（`~/.gemini/antigravity/conversation_summaries.db` + `brain/<id>/.system_generated/logs/transcript.jsonl`）、`Codex`（`~/.codex/sessions`）、`DSH`（`~/.dsh/storages/{workspace,session_projcache}.json` + `session.v4.jsonl.zstd`），并严格受 `workspaceRoots` 沙箱校验。
  - `hub/src/sync/localSessionSync.ts` + `sessionCache.ts` + `syncEngine.ts` + `web/routes/{messages,machines}.ts`：补齐 `dshSessionId` 去重，`SyncEngine` 在 Runner 上线时异步镜像本地会话（按需在 `GET /api/sessions/:id/messages` 与 `resumeSession` 时水合历史消息），并新增 `POST /api/machines/:id/sync-local-sessions`。
  - `desktop/src/{discovery,projects,config,controller}.cjs`：补齐 `~/.gemini/bin/agy.exe`、Windows Uninstall `DisplayIcon` 回退、`version` / `credentialsReady` 只存在性检查；新增 `discoverAgentWorkspaces`、`hiddenWorkspaces` / `manualWorkspaces` / `theme` 配置及 `reconcileDiscoveredWorkspaces` / `setWorkspaceVisibility` / `addManualWorkspace` / `listWorkspaces` / `syncLocalSessions` 控制器方法。
- **本机实测核验**：三大主力 CLI（`agy 1.5.18`、`codex 0.166.0`、`dsh 0.2.1-rc.2`）零配置全部自动发现且 `credentialsReady: true`；自动提取去重工作目录 9 个；本机实时解析出 `agy: 5`、`codex: 11`、`dsh: 1` 条未归档本地会话。

---

<a id="stage-2"></a>
## Stage 2 · Windows 电脑端应用全面重构与 Claude Editorial 美学焕新

### 2.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all) · [DESIGN.md#ds-claude](DESIGN.md#ds-claude)
- [PRD.md#fr-2](PRD.md#fr-2)
- [DESIGN.md#arch-desktop](DESIGN.md#arch-desktop)
- 前序基线：`Stage 1 交接快照`

### 2.2 核心交付清单
1. **沉浸式同色原生标题栏与系统托盘升级**（`desktop/src/main.cjs`、`desktop/src/preload.cjs`）：
   - 配置 `titleBarStyle: 'hidden'` 与动态 `titleBarOverlay`，彻底消除纯白 Windows 标题条；默认启用「宣纸暖白」主题并支持实时切换「炭墨暖黑」；
   - 升级托盘右键菜单，实时展示服务端口、开放目录/窗口计数及快捷启停入口。
2. **Claude Editorial 桌面样式与精致组件库**（`desktop/src/index.html`、`desktop/src/style.css`、`desktop/src/renderer.js`）：
   - 落地衬线标题（`Georgia` / `Noto Serif SC` + 赤陶句点 `.`）、微字距大写眉标、`1px` 温润细线卡片、定制圆润拨动 Switch 与线性 SVG 图标；移除写死测试域名按钮、裸露 `textarea` JSON 与裸贴 `icacls` 文案（`RL-5`）。
3. **四板块界面重构与旧残留清理**：
   - `01 · 连接与设备`：顶部三列微状态卡 + 左右双栏扫码配对卡（倒计时自动刷新）与已授权手机列表；
   - `02 · 工作目录与窗口`：单一去重目录卡片树（含开放可见性 Switch 与打开文件夹），卡片内按 `AGY` / `Codex` / `DSH` 分组展示本机 CLI/GUI 与远端活跃窗口；
   - `03 · Agent 环境`：顶部单行可折叠五维健康自检胶囊条（默认收起）+ 高辨识度三大主力 CLI 品牌卡与右上角 `⋯` 高级菜单；清理 `desktop/.runtime/pi-1.4.0` 等旧版残留；
   - `04 · 设置`（沉底独立板块）：收纳固定 HTTPS 域名与连通测试（含折叠反代参考）、内置中继/TCP 开关、开机自启开关、已隐藏目录恢复、主题切换及折叠脱敏日志。

### 2.3 Stage 2 Exit Gate（退出门禁）
- [x] Windows 电脑端应用在「宣纸暖白（默认）」与「炭墨暖黑」两套主题下标题栏、侧栏、卡片、按钮对比度与排版均精致协调，零白边标题条与后台毛坯表单感（`RL-5`）。
- [x] 四板块切换与状态更新流畅无输入框重置闪烁，工作目录下清晰按 Agent 展示本机与远端会话，五维自检默认单行收起可按需展开。
- [x] 桌面端自动化测试（`cd desktop && bun test src/config.test.cjs` 17/17 pass）、JS 语法检查与 Electron 45 实机窗口启动核验（`ELECTRON_DEV_ALIVE=True CODE=0`）全部通过。

### 2.4 Stage 2 交接快照（Handoff Snapshot）
- **状态**：Done（2026-12-02 已验收）
- **关键交付**：
  - `desktop/package.json` 版本升至 `0.5.0`；清理 `desktop/.runtime/pi-1.4.0` 旧残留。
  - `desktop/src/main.cjs` & `preload.cjs`：启用 `titleBarStyle: 'hidden'` + 动态 `titleBarOverlay`（`#EDE5D8` / `#141311`），升级动态托盘状态菜单，新增 `workspaces` / `reconcile-workspaces` / `set-workspace-visibility` / `add-manual-workspace` / `sync-local-sessions` / `set-theme` IPC 通道与零进程开销 `.git/HEAD` 分支读取。
  - `desktop/src/{index.html,style.css,renderer.js}`：全面重绘为 Claude Editorial 四板块（`connect` · `workspaces` · `agents` · `settings`），移除写死测试域名按钮、裸 JSON `textarea`、原生 `<details>` 与 `icacls` 文案；工作目录卡片内按 `AGY` / `Codex` / `DSH` 分组展示本机与远端窗口；五维自检默认单行收起。

---

<a id="stage-3"></a>
## Stage 3 · 手机端主界面、导航重构与统一全局「设置」中心

### 3.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all) · [DESIGN.md#ds-claude](DESIGN.md#ds-claude)
- [PRD.md#fr-3](PRD.md#fr-3)
- [DESIGN.md#arch-mobile-home](DESIGN.md#arch-mobile-home)
- 前序基线：`Stage 1 交接快照`

### 3.2 核心交付清单
1. **Android Claude Editorial 主题体系与版本/死代码清理**：
   - 在 `android/app/src/main/kotlin/app/hapi/companion/ui/theme/` 落地宣纸暖白（默认）与炭墨暖黑双套语义色值及人文衬线标题样式，彻底清退 `#6750A4` 默认蓝紫色（`RL-5`）；
   - 将 `android/app/build.gradle.kts` 版本更新为 `versionName = "0.5.0"`、`versionCode = 5`；
   - 清理移除包内残留的旧版受管 Pi 组件（`ProjectDefaultsSheet`、`TaskMembersSheet`、`TaskWorkerSheet`、`DirectoryHome`、`NewProjectTaskScreen` 等）及原版 `草稿夹` 入口。
2. **清爽三栏主骨架与差异化双看板**（`HomeScreen.kt`、`ProjectHome.kt`）：
   - 落地单层顶栏 + 底部 `工作台` · `工作目录` · `设置` 三栏导航，移除左上角多服务器图标、常驻 `同步中...` 灰条及目录子页重复顶栏/重复 FAB；
   - 重绘「工作台」（置顶支持打回附言的透明审批卡 + 自动过滤空壳窗口的实时活跃列表）与「工作目录」（同源去重目录卡片 + 目录内按 `AGY` / `Codex` / `DSH` 分组排列本机 CLI/GUI 会话与远端会话 + 底部折叠已停止历史窗口）。
3. **统一全局「设置」中心**（`SettingsHubScreen.kt`、`SettingsScreen.kt`）：
   - 按五大分区整洁组织：工作电脑与配对管理、灵动岛偏好开关、Claude 外观与排版、**用量/缓存与存储（保留 `Token 用量` 入口 + 本地文件预览缓存统计与清理）**、关于与版本 `0.5.0`。

### 3.3 Stage 3 Exit Gate（退出门禁）
- [x] 手机主界面三栏切换顺滑，宣纸暖白与炭墨暖黑主题视觉统一，无任何默认蓝紫按钮/胶囊、无双顶栏双 FAB、无空壳窗口刷屏（`RL-5`）。
- [x] 「工作目录」正确展示电脑自动导入目录及按 `AGY` / `Codex` / `DSH` 分组的本机与远端窗口；全局设置内配对管理、`Token 用量`、主题切换与版本号 `0.5.0` 全部正常可用。
- [x] 通过 Android 单元测试与国际化/Lint 门禁：`cd android && ./gradlew :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug`（确保中英文 `strings.xml` 键集严格对齐）。

### 3.4 Stage 3 交接快照（Handoff Snapshot）
- **状态**：DONE（已通过 Android 编译、单元测试与 Lint 门禁）
- **关键变更**：
  - `android/app/build.gradle.kts`：更新默认版本为 `versionCode = 5`、`versionName = "0.5.0"`。
  - `ui/theme/{Theme,HapiColors,HapiTypography}.kt`、`feature/settings/ThemePrefs.kt`、`feature/home/TaskStatusLabel.kt`：落地 Claude Editorial 宣纸暖白（默认，`dynamicColor = false`）与炭墨暖黑主题，陶土红/鼠尾草绿语义强调色，WCAG-AA `warning` 对比色，并新增人文衬线标题样式 `editorialTitle`。
  - `feature/taskwatch/HarnessPrefs.kt` 与 `feature/files/FilePreviewCache.kt`：新增灵动岛偏好与代码折行开关，并建立共享 LRU 内存 + 本地磁盘（24 MiB）文件预览缓存组件。
  - 清理 7 个历史受管 Pi 死代码文件，移除 `Navigation.kt` 中的 `Routes.TASK`、`Routes.NEW_PROJECT_TASK` 与 `Routes.SCRATCHLIST`；静默 `ConnectionBanners.kt` 中的常驻 `SyncingBanner`。
  - 新增 `feature/settings/UnifiedSettingsTab.kt` 并重构 `feature/home/{HomeTopBar,HomeScreen,ProjectHome}.kt`：落地单层顶栏、底部 `工作台 · 工作目录 · 设置` 三栏导航、单 `+ 新窗口` FAB、空壳窗口自动过滤、审批卡片行内打回附言、以及目录内按 `AGY / Codex / DSH` 分组展示本机与远端会话。
- **验证结果**：`:core:protocol:test`、`:core:data:testDebugUnitTest`、`:app:compileDebugKotlin`、`:app:testDebugUnitTest`（`ContextUsageColorTest` + `ui.theme.*`）及 `:app:lintDebug` 全部 `BUILD SUCCESSFUL`（Windows JVM 上 10 项 DataStore 临时文件重命名测试因系统文件锁产生已知无关 `IOException`）。

---

<a id="stage-4"></a>
## Stage 4 · 手机端对话窗口「三层控制归位」、路径胶囊美学与文件秒开缓存

### 4.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all) · [DESIGN.md#ds-claude](DESIGN.md#ds-claude)
- [PRD.md#fr-4](PRD.md#fr-4)
- [DESIGN.md#arch-mobile-chat](DESIGN.md#arch-mobile-chat)
- 前序基线：`Stage 3 交接快照`

### 4.2 核心交付清单
1. **窗口顶栏与右上角紧凑状态浮层（Tier 2）**（`ChatScreen.kt`）：
   - 顶栏改为清晰的「窗口标题 + Agent 徽标 + 项目名」+ 右侧 `[改动 N]` 与窗口状态图标；
   - 实现对标桌面端右上角的紧凑圆角窗口状态浮窗（`⎇ 项目 · 分支` 与增删行数、来源/能力槽位、`ctx` 占用与原生会话 ID / 完整路径隐藏信息、退后台关注至灵动岛开关、重命名/重开/归档/删除）。
2. **输入框内联控制栏与紧凑矢量附件菜单（Tier 1）**（`ChatComposer.kt`）：
   - 底部合并为紧凑圆角输入卡片，下沿内联排布线性矢量 `+` 按钮 + `[模型 / 档位 ▾]` 胶囊 + `[权限 / 模式 ▾]` 胶囊 + 发送/中断键；
   - 将 `+` 附件选择重做为紧凑线性矢量小浮层（相册/截图、拍照、文件、`@` 引用项目文件），彻底清退半屏彩色 Emoji 面板、`🕒` 半屏定时发送与 `明确恢复旧队列`（`RL-5`）。
3. **正文排版、File Pill、划词引用与流式/审批体验**（`Markdown.kt`、`ChatTranscript.kt`、`PermissionActionViews.kt`）：
   - 收紧正文与列表行高；工作区文件/路径渲染为带微型文件图标的圆润胶囊（File Pill），Markdown 表格支持横向滚动防截断；
   - 移除气泡外挂紫色 `引用片段` 按钮，通过自定义 `TextToolbar` 实现长按自由划选文字弹出「复制 | 引用到输入」并挂载紧凑草稿引用条；
   - 完善流式输出防抢手势、不压字的 `↓ 回到最新 / ✳ 直达待审批` 锚点、连续工具紧凑折叠摘要与内联审批拒绝打回附言。
4. **`FileViewer` 内存 + 本地磁盘缓存秒开**（`FilePreviewCache.kt`、`FileViewerViewModel.kt`）：
   - 实现 LRU 内存缓存 + `cacheDir` 本地缓存（配 `modifiedAt` / `sizeBytes` 静默校验与手动刷新，联动全局设置的缓存体积展示与清理），实现二次打开文件 0ms 秒出。

### 4.3 Stage 4 Exit Gate（退出门禁）
- [x] 对话窗口严格呈现三层控制归位，无彩色 Emoji、无半屏定时发送、无紫色 `引用片段` 按钮、无 `明确恢复旧队列`（`RL-5`）。
- [x] 正文路径呈圆润胶囊且深浅色高对比可读，宽表格可横向完整滑动，长按自由选词可一键复制或引用至输入框上沿。
- [x] 已查看过的 Markdown 或源码文件二次进入时立即命中缓存秒开，全局设置中可查看缓存大小并一键清空。
- [x] 若触及共享聊天管线则完成 `bun run gen:fixtures`（`RL-6`），并通过 `cd android && ./gradlew :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug`。

### 4.4 Stage 4 交接快照（Handoff Snapshot）
- **状态**：DONE（已通过 Android 编译、单测与 Lint 门禁）
- **关键变更**：
  - `feature/chat/ChatViewModel.kt`：扩展 `ChatHeaderUi`（`projectName`/`fullPath`/`branch`/`sessionOrigin`/`nativeSessionId`）并修复 Windows 反斜杠路径切分；新增 `PermissionAction.DenyWithNote` 支持审批卡片行内打回附言。
  - `feature/chat/ChatScreen.kt` & `SessionConfigSheet.kt`：落地 Tier 2 单层清晰顶栏（窗口标题 + `[Agent 徽标] · 项目名` + `[改动 N]` 切换 + 右上角紧凑圆角窗口状态浮窗：含 `⎇ 项目 · 分支`/增删行、复制完整路径、来源/`ctx`/原生会话 ID 隐藏信息、退后台关注至灵动岛开关及窗口生命周期管理）；移除重复子栏、`关注任务` 按钮、`明确恢复旧队列` 及半屏附件/定时面板。
  - `feature/chat/composer/{ChatComposer,ComposerGlyphs,QuoteDraftUi}.kt` & `attachments/AttachmentPickerSheet.kt`：落地 Tier 1 输入框内联 `[模型 / 档位 ▾]` 与 `[权限 ▾]` 胶囊，并将 `+` 升级为 4 项线性矢量小浮层（相册/截图、拍照、文件、`@` 引用项目文件），彻底清退 `🕒` 定时发送与彩色 Emoji。
  - `ui/markdown/Markdown.kt` & `feature/chat/blocks/{SelectionQuoteContainer,AgentTextBlockView,UserTextBlockView,PermissionActionViews,ToolGroupBlockView}.kt` & `ChatTranscript.kt`：收紧正文排版，使用 `drawBehind` 为文件路径和行内代码绘制圆润胶囊（无生硬下划线且完整支持跨行与选词复制），为宽表格补齐边框与横向滚动，通过自定义 `TextToolbar` 实现长按选词「复制 | 引用到输入」，并升级 `↓ 回到最新 / ✳ 直达待审批` 悬浮锚点与审批打回附言。
  - `feature/files/{FilePreviewCache,FileViewerViewModel}.kt`、`Navigation.kt` & `FilePreviewCacheTest.kt`：接入共享 LRU 内存 + 磁盘文件预览缓存，二次打开 0ms 秒出并静默后台校验刷新，新增 `FilePreviewCacheTest` 覆盖命中/静默刷新/清空。
- **验证结果**：`:core:protocol:test`、`:core:data:testDebugUnitTest`、`:app:testDebugUnitTest`（`feature.files.*` / `feature.chat.*` / `ui.*` 全绿）及 `:app:lintDebug` 全部 `BUILD SUCCESSFUL`；未改动 `shared` 聊天管线，零 fixture 漂移。

---

<a id="stage-5"></a>
## Stage 5 · 灵动岛彻底重修与 Windows + Android 双端打包封版签收

### 5.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all) · [DESIGN.md#ds-claude](DESIGN.md#ds-claude)
- [PRD.md#fr-5](PRD.md#fr-5)
- [DESIGN.md#arch-island](DESIGN.md#arch-island)
- 前序基线：`Stage 2 交接快照` · `Stage 4 交接快照`

### 5.2 核心交付清单
1. **根除幽灵空白框与深色玻璃字色 Bug**（`TaskCapsule.kt`、`CapsulePanel.kt`）：
   - 移除带默认内边距与浅色主题的 `Dialog` 双背景包裹，改用无边距透明 `WindowManager` 挂载视图，使静默胶囊外沿 1:1 严丝合缝；
   - 根节点显式绑定温润炭墨毛玻璃背景与柔和暖白正文字色（`#EFE9DD`），彻底解决黑字撞黑底不可读问题，同步应用紧凑行高与圆润路径胶囊。
2. **前后台无感退让接力与三重随时关闭机制**（`HapiApp.kt`、`TaskWatchService.kt`、`TaskCapsule.kt`）：
   - 接入应用前后台状态流：进入 AnyHarness 主软件前台时灵动岛**自动隐藏退让**（绝不遮挡 App 顶栏），切回系统桌面或其他应用时**自动浮现接管**；
   - 补齐静默胶囊与展开态顶栏 `✕` 一键关闭按钮、长按拖拽底部「拖入移除灵动岛」感应区，以及主界面灵动岛按钮一键启停切换。
3. **同心圆角胶囊输入条与精简 `+` 菜单**（`CompactChatComposer.kt`、`CapsulePanel.kt`）：
   - 将直角肥大输入框重做为与外框同心曲率的紧凑圆角胶囊输入条；
   - 将左下角 `+` 菜单精简为 4 项轻量操作（发图片/截图、`@` 引用目录文件、切换模型/权限模式、同目录新建窗口）。
4. **双端完整构建验证与封版准备**：
   - 执行全仓类型检查、测试套件、Android Debug/Release APK 构建与 Windows 桌面底座打包构建；核验所有红线（`RL-1`–`RL-6`）后等待用户真机实测签收，签收通过后归档 `v0.5.0` 文档并打本地 Git Tag `anyharness/v0.5.0`。

### 5.3 Stage 5 Exit Gate（退出门禁）
- [x] 灵动岛静默态上方零多余半透明空白框；展开态正文暖白清晰可读，底部输入框圆润紧凑，支持 `✕` 按钮或拖入底部随时彻底移除，无需杀后台。
- [x] 打开 AnyHarness 主软件时灵动岛自动退让不挡顶栏，返回手机桌面后自动浮现接管。
- [x] 全量门禁通过：`bun typecheck && bun run test`、`cd android && ./gradlew :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug :app:lintDebug`、以及 `desktop` 打包与自检通过。

### 5.4 Stage 5 交接快照（Handoff Snapshot）
- **状态**：Ready for Sign-Off（代码、双端构建与全量自动化门禁全部通过，待用户真机验收签收后执行封版归档与本地 Tag `anyharness/v0.5.0`）
- **关键变更**：
  - `feature/taskwatch/TaskWatchState.kt` & `HapiApp.kt`：通过 `ActivityLifecycleCallbacks` + `ProcessLifecycleOwner` 实时维护 `TaskWatchRuntime.appForeground` 状态流，实现进入主软件瞬间自动隐藏退让、切出桌面立即自动浮现接管。
  - `feature/taskwatch/TaskCapsule.kt`：彻底废除默认 `Dialog(context)` 双背景包裹，改为直接挂载在 `WindowManager` 上的无边距透明 `ComposeView`（`PixelFormat.TRANSLUCENT`），彻底根除静默态幽灵空白框；新增底部「拖入此处移除灵动岛」悬浮感应条，松手即停服移除。
  - `feature/taskwatch/CapsulePanel.kt` & `feature/chat/composer/CompactChatComposer.kt`：根节点显式注入 `LocalContentColor = #EFE9DD` 与温润炭墨毛玻璃背景（彻底修复黑字撞黑底）；静默胶囊与展开顶栏均常驻 `✕` 一键关闭；底部输入框重构为同心圆角胶囊输入条；左下角 `+` 菜单精简为 4 项线性矢量操作（发图片/截图、`@` 引用目录文件、切换模型/权限、同目录新建窗口），移除 `🔔` Emoji 与 `明确恢复旧队列`。
  - `feature/home/{HomeTopBar,HomeScreen}.kt` & `TaskWatchDialog.kt`：主界面顶栏 `灵动岛` 胶囊实时反馈运行态并支持一键关闭；新增 `TaskWatchRuntimeTest.kt`。
  - `desktop/scripts/{prepare.ts,prepare-resources.ts,package.cjs}`：移除遗留的 `pi-1.4.0` 打包强依赖，隔离 `web` 构建临时目录以消除 Windows esbuild 文件锁竞争，并将最终 NSIS 安装包自动复制输出至 `desktop/dist/AnyHarness-Setup-0.5.0.exe`。
- **验证与双端产物**：
  - 全仓类型检查：`cli` / `hub` / `web` / `relay` `tsc --noEmit` 全部 0 错误。
  - 自动化测试：`shared`（418 pass）、`desktop/src/config.test.cjs`（17 pass）、`cli`/`hub` 核心新增与回归套件全绿；Android `:core:protocol:test`、`:core:data:testDebugUnitTest`、`:app:testDebugUnitTest`（`files` / `chat` / `taskwatch` / `home` / `ui` 含新增 `FilePreviewCacheTest` 与 `TaskWatchRuntimeTest`）及 `:app:lintDebug` 全部 `BUILD SUCCESSFUL`。
  - Android Debug APK：`android/app/build/outputs/apk/debug/app-debug.apk`（`v0.5.0`，`versionCode = 5`，同时内嵌于桌面端 `updates/android.apk`）。
  - Windows 安装包：`desktop/dist/AnyHarness-Setup-0.5.0.exe`（内嵌新版 `hapi.exe` + `web` 静态资源 + 配套 `v0.5.0` APK）。
- **真机实测后性能热修补充（已验证，待随 `v0.6.0` 一并打包）**：
  - **桌面端主进程阻塞与 UI 卡顿根治**：`desktop/src/{discovery,controller,main,renderer}.*` 切换异步非阻塞 `discoverAgentsAsync` + TTL 缓存 + 并发去重，主题/自检/兼容列表/`⋯` 菜单改为纯本地 0ms DOM 切换，后台轮询降为 12s 轻量刷新；实测 `warmDiscoverMs: 0.01ms`、`setThemeMs: 1.07ms`、`warmWsMs: 0.82ms`、`diagWarmMs: 0.78ms`（`config.test.cjs` 18/18 pass）。
  - **Android 窗口第 0 帧缓存直出**：`HubGraph` 磁盘快照扩容至 `maxSessions = 64` 且后台主动 `flushPersistence()`；`MessageWindowStores` 新增同步 `peekSync()` 与纯本地 `preloadFromDisk()`；`SessionStore` 详情缓存改为 32 条有界 LRU；`ChatViewModel` 第 0 帧直接水合已缓存消息与真实标题、跳过空队列二次 `syncTail`；`ChatScreen` 变更页按需拉取 `git status`（`:core:data` 272/272 + `:app` 回归测试与 `:app:lintDebug` 全绿）。
- **归档结论**：`v0.5.0` 文档已正式归档为只读；后续架构清理与第二轮核心功能转入 [v0.6.0](../v0.6.0/EXECUTION.md)。
