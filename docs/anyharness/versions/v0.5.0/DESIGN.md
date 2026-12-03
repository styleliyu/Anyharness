# AnyHarness v0.5.0 技术架构与视觉设计规范（DESIGN）

- **版本号**：`v0.5.0`
- **状态**：**Archived · Read-Only（已完成并归档；当前活跃版本已转入 [v0.6.0](../v0.6.0/EXECUTION.md)）**
- **最近更新**：2026-12-02
- **阅读规范**：请严格遵循 [EXECUTION.md](EXECUTION.md) 当前活跃 `Stage` 所列出的 `#anchor` 切片按需读取（每次必含 `#rl-all`），切勿一次性跨阶段全量加载。

---

<a id="rl-all"></a>
## 1. 技术与体验刚性红线（`#rl-all` · 全阶段必读）

| 红线编号 | 刚性约束 | 违规判定 |
|---|---|---|
| **RL-1 零跨模型上下文灌注** | 本机独立 CLI/GUI 会话解析与同目录多窗口管理必须严格维持原生单会话隔离；续接仅允许通过对应 CLI 原生 `resume` / 会话 ID 执行，严禁跨 Agent 拼装注入历史消息破坏官方 Prompt Cache。 | 任何把 A 模型历史文本塞入 B 模型首条提示词的代码均视为违规。 |
| **RL-2 凭据零复制与日志前置脱敏** | 扫描 `AGY` / `Codex` / `DSH` 安装目录、配置文件与会话日志时，严禁读取、拷贝或向 Hub / 客户端 / 日志输出任何 API Key、OAuth 凭据、JWT 或一次性配对码。 | 日志或接口响应中出现未脱敏密钥或 Token 即判定违规。 |
| **RL-3 纯事件流与非阻塞增量扫描** | 手机端与灵动岛保持纯 SSE 实时事件驱动（零周期性 HTTP 轮询）；电脑端自动提取工作目录与解析本地会话必须基于文件 `mtime` / 体积做增量缓存与条数上限控制，严禁在接口请求线程做全盘递归阻塞扫描。 | 客户端新增 `setInterval` 轮询业务接口，或扫描阻塞主事件循环超过 `100ms` 视为违规。 |
| **RL-4 目录热更新不断连与 ≤10 MiB 边界** | 自动发现默认开放目录或用户切换目录可见性时，仅热更新 Runner 授权范围，Hub 进程必须保持常驻不断开已连手机；文件读取严格校验开放目录边界与 `≤10 MiB` 上限。 | 增删/隐藏目录导致手机 SSE 断连重配对，或越权读取未开放目录文件视为违规。 |
| **RL-5 Claude Editorial 视觉纯洁度红线** | 全端（Windows 电脑应用、Android 主界面、灵动岛）严禁残留原版刺眼默认蓝紫（`#6750A4`）、系统彩色 Emoji 图标（`🖼️📷📄`）、Windows 默认纯白系统标题条、黑字叠深底不可读文本、以及 `明确恢复旧队列` / `草稿夹` / 半屏 `定时发送` 等遗留控件。 | 任意界面截图仍出现上述毛坯遗留物即不过门禁。 |
| **RL-6 协议与黄金夹具零漂移** | 共享契约统一走 `@hapi/protocol`（`shared/src/`）并保持版本化状态校验；凡触及聊天管线或夹具生成输入，必须执行 `bun run gen:fixtures` 并通过双端一致性测试。 | 手改 `shared/fixtures/**` 或导致协议测试失败视为违规。 |

---

<a id="ds-claude"></a>
## 2. Claude Editorial 双端统一视觉系统（`#ds-claude`）

### 2.1 开箱默认主题策略
- **Windows 电脑端应用 & Android 手机端主界面**：默认开箱采用 **「宣纸暖白（Claude Parchment Light）」**，设置中提供一键切换 **「炭墨暖黑（Claude Warm Dark）」** 及「跟随系统」。
- **Android 全局灵动岛**：默认固定采用 **「温润炭墨毛玻璃（Warm Smoked Charcoal Glass）」**，确保悬浮在任意浅色或复杂手机壁纸之上均具备稳定高对比度与柔和边框层次。

### 2.2 核心语义色值矩阵（Color Tokens）

| 语义角色 | 宣纸暖白（Light · 默认） | 炭墨暖黑（Dark） | 灵动岛炭墨毛玻璃（Island） |
|---|---|---|---|
| **页面主底板 `bg`** | `#F5EFE6` | `#191816` | `rgba(26, 24, 22, 0.92)` |
| **侧栏 / 次级底板 `sidebar`** | `#EDE5D8` | `#141311` | `rgba(36, 34, 31, 0.96)` |
| **主卡片容器 `card`** | `#FBF8F3` | `#22201D` | `rgba(255, 255, 255, 0.055)` |
| **内嵌微底 / 胶囊底 `cardAlt`** | `#EFE8DC` | `#2A2723` | `rgba(245, 239, 230, 0.09)` |
| **1px 基础细线 `border`** | `#DDD3C4` | `#34312B` | `rgba(245, 239, 230, 0.16)` |
| **强调描边 `borderStrong`** | `#CBBFA9` | `#46423A` | `rgba(245, 239, 230, 0.26)` |
| **主墨色正文 `ink`** | `#1F2E28`（深林墨绿黑） | `#F2ECE1`（温润羊皮白） | `#F5EFE6` / 正文 `#EFE9DD` |
| **次级说明字 `muted` / `faint`** | `#6E6A61` / `#8D877C` | `#9C9589` / `#787267` | `#A8A095` / `#857E73` |
| **品牌赤陶点缀 `terracotta`** | `#B85C3D`（底 `#F4E4DC` · 边 `#E2BCA9`） | `#D67A59`（底 `#33231D` · 边 `#57382D`） | `#E59A7C`（待审批/高亮强调） |
| **鼠尾草绿正向态 `sage`** | `#5E7763`（底 `#E3ECE4` · 边 `#C1D4C4`） | `#86AB8C`（底 `#212B23` · 边 `#354839`） | `#86AB8C`（在线/运行中/允许） |
| **主操作按钮 `primaryBtn`** | 底 `#1F2E28` · 字 `#F5EFE6` | 底 `#D67A59` · 字 `#191816` | 底 `#D67A59` · 字 `#191816` |

### 2.3 字体排印、圆角与线性图标准则
- **人文衬线标题（Editorial Serif）**：一级页面标题（如 `工作台.`、`工作目录.`、`连接与手机设备.`）采用衬线字体栈（桌面 `"Georgia", "Noto Serif SC", "Source Han Serif SC", serif`；Android `FontFamily.Serif`），句尾搭配赤陶色句点 `.` 或前置 `✳` 星芒符号与大写微字距眉标（`0.14em`）。
- **紧凑易读正文节奏**：
  - Android 对话与文档正文：`15sp` 字号 / `22sp` 行高（列表项间距 `4dp`–`6dp`，修复原版 `24sp+` 叠加大段间距导致的松垮感）；
  - 灵动岛正文：`13.5sp` 字号 / `19.5sp` 行高；等宽代码与命令预览：`12.5sp` / `18sp`。
- **同心圆角与线性图标**：外层大卡片 `16dp–20dp`、内嵌条目与输入胶囊 `10dp–14dp`、文件胶囊 `6dp`；全端统一采用 `1.5dp–1.75dp` 描边的线性矢量图标（Compose `ImageVector` / 桌面内联 SVG），零系统彩色 Emoji。

---

<a id="arch-sync"></a>
## 3. Stage 1 架构切片：本机多 Agent 目录自动发现与本地 CLI/GUI 会话聚合（`#arch-sync`）

### 3.1 CLI 全路径探测补强（`desktop/src/discovery.cjs` & `cli/`）
- 扩展 `Antigravity`（`agy`）、`Codex`、`DSH` 在 Windows 下的自动发现路径：
  - `agy`：覆盖 `%LOCALAPPDATA%\Programs\Antigravity\bin`、`%LOCALAPPDATA%\Programs\Antigravity\resources\app\bin`、`%APPDATA%\npm`、`%USERPROFILE%\.gemini\antigravity`、Windows Uninstall 注册表项及 `where.exe agy` 可执行解析，彻底消除已安装却显示“未发现”的漏检。
  - `codex` / `dsh`：保留并规范化 npm/winget/scoop/用户安装目录探测，输出统一元数据 `{ id, found, executable, version, source, homeDir, credentialsReady }`（仅做文件存在性探测，严守 `RL-2`）。

### 3.2 本机工作目录提取、归一化去重与默认开放
- **目录提取器**：
  - `Codex`：复用并桥接 `cli/src/modules/common/codexSessions.ts` 读取 `~/.codex/sessions` 中近期会话的 `cwd`；
  - `Antigravity`：扫描 `~/.gemini/antigravity/` 下工作区记录与 `brain/<conversation-id>/.system_generated/logs/transcript.jsonl`（首尾轻量解析提取关联工作目录，不读全量大文件）；
  - `DSH`：扫描 `~/.dsh/` 下近期会话元数据中的工作目录。
- **归一化与可见性状态机**：
  - 对所有提取出的存在目录执行 `fs.realpathSync.native` + Windows 盘符大写与反斜杠规范化，生成唯一 `workspaceKey`；
  - 维护 `hiddenWorkspaces: string[]`（用户主动关闭“对手机开放”的目录集合）：凡 `discovered ∪ manualAdded` 中不属于 `hiddenWorkspaces` 的有效目录，**默认自动并入 `workspaceRoots` 并同步至 Hub 项目表**（触发 Runner 平滑热更新，Hub 不断连）。

### 3.3 电脑本地独立 CLI / 桌面 GUI 会话映射与去重归组
- **增量本地会话索引器**：按 `(flavor, nativeSessionId, fileMtime)` 做内存增量缓存（单 Agent 默认扫描最近活跃前 100 条未归档会话）：
  - 若 Hub `sessions` 表已存在相同 `(flavor, agentSessionId)` 的受管会话，直接复用该会话并补齐最新时间/目录归属；
  - 若为电脑本地独立打开 CLI 或桌面 GUI 产生的新会话，在 Hub 侧同步注册/更新轻量镜像会话记录（标记 `origin: 'local-cli' | 'local-gui'`，携带 `path`、`flavor`、`agentSessionId`、标题与最近消息摘要），点开详情时按需加载转换其本地历史消息流，并在用户于手机端发送新消息时走对应 CLI 原生 `resumeSessionId` 无缝接续。

---

<a id="arch-desktop"></a>
## 4. Stage 2 架构切片：Windows 电脑端应用四板块重构（`#arch-desktop`）

### 4.1 沉浸式原生窗口与系统托盘（`desktop/src/main.cjs`）
- `BrowserWindow` 启用 `titleBarStyle: 'hidden'` 与 `titleBarOverlay`（根据当前 `theme: 'light' | 'dark'` 动态调用 `main.setTitleBarOverlay({ color, symbolColor, height: 40 })`，宣纸暖白下为 `#EDE5D8` 底配 `#1F2E28` 按钮图标，炭墨暖黑下为 `#141311` 底配 `#F2ECE1` 图标）。
- 升级 `Tray` 动态菜单模板：显示 `● 服务运行中 (:端口) · N 目录 / M 窗口`、快速「启动 / 停止连接服务」、「打开 AnyHarness 主界面」、「退出底座」，状态变化时即时重建托盘菜单。

### 4.2 四板块视图与组件规范（`desktop/src/index.html`、`style.css`、`renderer.js`）
- **左侧导航栏**：顶部品牌区 `✳ AnyHarness.`，中部 `01 连接与设备` · `02 工作目录与窗口` · `03 Agent 环境`，底部独立沉底 `04 设置` + 主题快捷切换按钮。
- **`01 连接与设备`**：顶部三列微状态卡 + 下方双栏「扫码配对卡（SVG/Canvas 二维码、有效期读秒自动刷新、复制入口按钮）」与「已授权手机设备卡（单台吊销）」；移除原首页全部域名输入框与写死测试域名按钮。
- **`02 工作目录与窗口`**：单一去重目录卡片列表；每张目录卡片头部显示目录名、路径、Git 分支、定制 Switch「对手机开放」与「打开文件夹 ↗」；卡片内部按 `AGY` / `Codex` / `DSH` 分组网格展示活跃及未归档窗口（标明标题、状态点、来源 `本地 CLI/GUI` 或 `手机发起`、相对时间）。
- **`03 Agent 环境`**：顶部单行胶囊折叠条展示五维自检总览（全绿默认收起，有异常项自动展开或点击切换展开）；下方三张现代 CLI 品牌卡（`Antigravity` / `Codex` / `DSH`）+ 折叠兼容 CLI，右上角 `⋯` 弹出轻量配置层（选择可执行文件覆盖、清理绑定、表单化参数开关，彻底移除裸 `textarea` JSON 与裸 `icacls` 段落）；同时清理 `desktop/.runtime/pi-1.4.0` 与无用旧资源。
- **`04 设置`**：标准桌面偏好设置分组列表——远端固定 HTTPS 域名（含连通性测试与可折叠反代配置片段）、内置中继与 TCP 优先 Switch、登录 Windows 自启 Switch、已隐藏目录一键恢复列表、外观主题切换、以及折叠式脱敏运行日志与数据目录入口。

---

<a id="arch-mobile-home"></a>
## 5. Stage 3 架构切片：手机端主导航、双看板与全局「设置」中心（`#arch-mobile-home`）

### 5.1 主题系统与遗留清理（`android/app/src/main/kotlin/app/hapi/companion/`）
- 在 `ui/theme/` 建立 `ClaudeEditorialPalette`（宣纸暖白默认 + 炭墨暖黑深色，替换 `AnyHarnessColors` 与 Material3 默认蓝紫 `#6750A4` 映射），全局禁用动态壁纸撞色导致的紫色回退。
- 同步更新 `android/app/build.gradle.kts` 默认 `versionName = "0.5.0"`、`versionCode = 5`。
- 清理移除包内不再使用的旧版受管 Pi 组件（`ProjectDefaultsSheet.kt`、`ProjectDefaultsViewModel.kt`、`TaskMembersSheet.kt`、`TaskWorkerSheet.kt`、`DirectoryHome.kt`、`NewProjectTaskScreen.kt`、`NewProjectTaskViewModel.kt` 及对应死路由）与 `ChatScreen` 中的 `草稿夹（Scratchlist）` 入口。

### 5.2 主界面三栏骨架与双看板（`HomeScreen.kt`、`ProjectHome.kt`）
- **单层清爽顶栏 + 底部三栏导航（`工作台` · `工作目录` · `设置`）**：消除顶栏下常驻 `同步中...` 灰条（仅在断线超过宽限期时以克制赤陶微胶囊提示重连），消除进入目录页后的双层顶栏与重复 FAB。
- **工作台（`WorkbenchTab`）**：
  - 置顶「待审批卡片」：展示项目名、Agent 徽标、等宽命令/路径预览、可选单行「拒绝/打回说明」输入框，以及「打回 / 允许执行」双按钮；
  - 「正在运行与近期活跃」列表：自动过滤 `!hasConversationContent && !active && pendingRequestsCount == 0` 的空壳窗口；卡片呈现清晰窗口标题、最新进展摘要、所属目录与 Agent 徽标。
- **工作目录（`DirectoriesTab`）**：同源消费去重目录与本地+远端会话；每个目录卡片内**按 `AGY` / `Codex` / `DSH` 分组排列未归档窗口**（标注本地桌面/CLI 来源），已停止历史窗口收拢在底部可折叠抽屉，目录内提供单一干净的「+ 新窗口」入口。

### 5.3 统一全局「设置」页（`SettingsHubScreen.kt`、`SettingsScreen.kt`）
- 重构为统一的分组卡片式设置页（替代原散乱裸露 UUID 文本与首页左上角服务器切换菜单）：
  1. **工作电脑与配对管理**（在线状态、切换/扫码新增电脑、当前设备 ID 与断开配对）；
  2. **灵动岛偏好**（启用开关、进本软件前台自动隐藏退让开关、悬浮窗权限引导）；
  3. **外观与阅读排版**（宣纸暖白 / 炭墨暖黑 / 跟随系统、代码折行开关、语言切换）；
  4. **用量、缓存与存储**（保留 `Token 用量` 入口、展示本地文件预览缓存条数/体积并提供「一键清理缓存」、保留 Hub 存储空间入口）；
  5. **应用更新与关于**（展示 `v0.5.0`、协议版本与配套安装包检查）。

---

<a id="arch-mobile-chat"></a>
## 6. Stage 4 架构切片：对话窗口「三层控制归位」、路径胶囊与文件缓存（`#arch-mobile-chat`）

### 6.1 窗口顶栏与右上角紧凑状态浮层（Tier 2 · `ChatScreen.kt`）
- 顶栏左侧：`←` + **窗口标题**（副行：`[Agent 徽标] · 项目名`）；右侧：`[改动 N]` 轻量按钮 + **窗口状态浮窗按钮**。
- 点击窗口状态按钮弹出紧凑圆角 `DropdownMenu / Popover`（宽度 `268dp–296dp`，非全屏大表单）：
  - **工作区与分支**：`⎇ 项目名 · 分支` + 增删统计 + 完整目录路径（可点复制）；
  - **窗口隐藏元数据**：`ctx` 上下文占用比例、文件缓存命中状态、原生会话 ID 与来源（本地 CLI/GUI 或远端）；
  - **窗口操作**：退后台关注至灵动岛 Switch、重命名窗口、重新打开/归档/删除窗口。

### 6.2 输入框内联控制栏与紧凑矢量附件菜单（Tier 1 · `ChatComposer.kt`）
- 输入容器合并为单层紧凑圆角卡片：上沿仅在存在待发附件或划词引用时显示紧凑横条；下沿左侧排列 **`+` 按钮** + **`[模型 / 档位 ▾]` 胶囊** + **`[权限 / 模式 ▾]` 胶囊**，右侧排列 **发送 `↑` / 中断 `■`**。
- 点击 `+` 弹出紧凑线性矢量图标小浮层（相册与最新截图、拍照、本地文件、`@` 引用项目文件），替换原半屏彩色 Emoji `AttachmentPickerSheet`；移除 `🕒` 定时发送入口与 `明确恢复旧队列` 按钮。
- 内联审批打回附言：在审批拒绝通道透传用户填写的打回原因（若底层协议仅支持布尔拒绝并允许附言或后续消息反馈，按当前 CLI 能力安全送达原因说明，不丢失用户输入）。

### 6.3 路径圆润胶囊、表格横滑与长按自由划词引用（`Markdown.kt`、`ChatBlockCard.kt`）
- **File Pill 渲染**：在 `Markdown.kt` 中区分「工作区文件/路径引用」与「普通行内代码」——文件路径渲染为圆角胶囊底色（宣纸暖白下 `#EFE8DC` 配 `#DCD1C0` 细边，炭墨暖黑下 `#2B2925` 配 `#3E3A34` 细边，去除刺眼下划线，支持路径自然折行不断裂视觉感）；Markdown 表格外层包裹 `horizontalScroll(rememberScrollState())` 确保宽表完整可读。
- **长按划词「复制 | 引用到输入」**：移除 `UserTextBlockView` 与 `AgentTextBlockView` 下方常驻的紫色 `引用片段` 按钮；通过自定义 `TextToolbar` 在用户长按拖拽选中局部文本时提供原生悬浮操作项 `复制` 与 `引用到输入`（点击即将选中文本直接推入 `model.addQuote`，挂在输入框上沿）。

### 6.4 `FileViewer` 内存 + 本地磁盘缓存架构（`FileViewerCache.kt`、`FileViewerViewModel.kt`）
- 新增 `FilePreviewCache`（位于 `feature/files/` 或 `:core:data`）：
  - **一级缓存**：进程内 LRU 内存缓存（容量上限 `32` 个文件或 `16 MiB`）；
  - **二级缓存**：应用私有 `cacheDir/file_previews/` 轻量磁盘缓存（上限 `50 MiB`，超限按 LRU 淘汰，可在全局「设置 → 用量、缓存与存储」中统计体积并一键清空）；
  - **命中与静默校验策略**：打开 `FileViewerScreen` 时若命中缓存，**0ms 立即渲染缓存文本/Markdown/Diff**，同时后台轻量核对最新 `modifiedAt` / `sizeBytes`（或用户点击右上角 `↻` 强制重拉），若文件未改动则不重复下载解码。

---

<a id="arch-island"></a>
## 7. Stage 5 架构切片：灵动岛底层窗口重修与前后台接力（`#arch-island`）

### 7.1 根除幽灵空白框与黑字撞黑底（`TaskCapsule.kt`、`CapsulePanel.kt`）
- **废除默认 `Dialog` 双背景包裹**：将 `TaskCapsule` 由系统带默认 Decor 边距与浅色主题的 `Dialog(context)` 改为直接挂载在 `WindowManager` 上的透明无边距 `ComposeView`（`PixelFormat.TRANSLUCENT`，`WRAP_CONTENT`，外层窗口零自带背景色），仅由 `CapsulePanel` 单一圆角容器绘制温润炭墨毛玻璃（`rgba(26, 24, 22, 0.92)` + `1dp` 暖白细边），彻底根除静默态头顶的半透明幽灵空白框。
- **显式注入高对比暖白前景**：在 `CapsulePanel` 根节点通过 `CompositionLocalProvider(LocalContentColor provides Color(0xFFEFE9DD))` 与专属深色 Markdown/代码色阶绑定文字颜色，确保普通正文、列表与行内代码在深色毛玻璃上均清晰柔和可读。

### 7.2 应用前后台无感退让与随时关闭通道（`TaskWatchService.kt`、`TaskCapsule.kt`）
- **前后台自动退让接力**：在 `HapiApp` 注册 `ActivityLifecycleCallbacks` 维护全局 `isMainAppForeground: StateFlow<Boolean>`；`TaskCapsule.visibility()` 订阅该状态——当 `MainActivity` 处于 `STARTED/RESUMED` 前台时自动隐藏悬浮窗（不停止后台 SSE 监听），当用户按 Home/切到其他应用时自动恢复显示悬浮窗。
- **三重随时关闭机制**：
  1. 静默胶囊右侧与展开态顶栏右上角均常驻 `✕` 按钮，点击直接触发 `TaskWatchService.stop(context)` 彻底移除灵动岛与前台通知；
  2. 长按拖拽胶囊时，屏幕底部浮现半透明「拖入此处移除灵动岛」感应条，松手落入即停止服务；
  3. 手机主界面顶栏 `灵动岛` 胶囊支持显式开/关状态反馈与一键关闭。

### 7.3 同心圆角胶囊输入框与精简 `+` 菜单（`CompactChatComposer.kt`、`CapsulePanel.kt`）
- 重写 `CompactChatComposer`：使用定制 `BasicTextField` + 圆润胶囊容器（高度紧凑在 `38dp–42dp`，多行平滑自适应至 `96dp`），内联展示当前模式微标签与圆润发送/中断键。
- 重整灵动岛左下角 `+` 弹出菜单为 4 项紧凑矢量行：① 发送相册图片/截图、② `@` 引用当前目录文件、③ 切换模型/权限模式、④ 在当前目录新建窗口（清退旧 `AgentMenu`、`迷你文件抽屉` 与深埋的关闭项）。
