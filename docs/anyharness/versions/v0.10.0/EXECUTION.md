# AnyHarness v0.10.0 分阶段执行手册（EXECUTION · 稳态修复与交互重构）

- **文档角色**：`v0.10.0` 第一实现权威与阶段门禁
- **触发口令**：
  - **「开始第一批」** / **「开始 v0.10.0」**：执行 **Batch 1（Stage 0 → Stage 1）**，完成崩溃止血、零黑框、休眠切模型与底座统一，可先打包真机验证；
  - **「开始第二批」**：执行 **Batch 2（Stage 2 → Stage 3 → Stage 4）**，完成手机与电脑端交互重构、信息降噪与 `v0.10.0` 正式双端交付。
- **状态**：Done · 已完工并双端构建交付（Stage 0–4 全部通过验证）
- **最近更新**：2026-12-05
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| 批次 | Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|---|
| **第一批 · 稳态止血** | **Stage 0** | 根治手机发消息闪退与重启死循环、Windows 全链路零黑框、公网探测与真实设备名 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **第一批 · 稳态止血** | **Stage 1** | 休眠会话预切模型与自动恢复、统一状态词表/错误码/默认设置中心、AGY 权限与标题附件收口 | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **第二批 · 体验重构** | **Stage 2** | 手机端灵动岛重构（目录排序/调高度/关闭）、聊天阅读减密与标点修复、图片预览、停止按钮与新建统一 | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |
| **第二批 · 体验重构** | **Stage 3** | 电脑端未配对/已配对双态切换、工作目录可交互工作台、Agent 默认设置与真实自检、降噪去吞错与补单测 | [PRD#fr-stage3](PRD.md#fr-stage3) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage3](DESIGN.md#arch-stage3) | Done |
| **第二批 · 正式发版** | **Stage 4** | 全仓回归验证矩阵、`v0.10.0` 双端统一构建交付（同步桌面 + 清理中间产物 + APK）与文档归档 | [PRD#fr-stage4](PRD.md#fr-stage4) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage4](DESIGN.md#arch-stage4) | Done |

---

## Stage 0 · 崩溃根治、Windows 零黑框与连接稳态（Batch 1）

- **必读切片**：`PRD.md#fr-stage0`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. **Android 防崩与安全模式**：
     - 修复 `TaskWatchService.kt` 所有前台服务启动与早退路径（防止 `ForegroundServiceDidNotStartInTimeException` / `ForegroundServiceStartNotAllowedException` / `SecurityException`），修正 `isForegroundStarted` 置位时机，为 Service 与 `AppGraph` 保活协程补异常捕获；
     - 在 `HapiApp.kt` + `AppDiagnosticsLog.kt` 实现 60 秒连崩 2 次进入安全模式熔断器（停保活与灵动岛、清缓存、顶部可复制崩溃条）；
     - `ChatTranscript.kt` 补 `distinctBy { it.id }` 兜底，清理高危 `!!` 与不安全强转。
  2. **Windows 全链路零黑框**：
     - 新建 `cli/src/utils/safeSpawn.ts`（强制 `windowsHide: true`、解析 `.cmd` 垫片且 `shell: false`），接入 `agyHeadlessDriver.ts`、`spawnHappyCLI.ts`、`AcpStdioTransport.ts`（DSH）、`git.ts`、`worktreeEnv.ts` 与模型探测；
     - 停止未启用非主力 Agent（`claude / opencode / pi / cursor / kimi / grok / copilot`）的后台能力探测；
     - 修复 `desktop/src/main/ipc.cjs` `openDirectoryInTool`（VS Code / Antigravity 改为 `windowsHide: true`、修复异步 `error` 降级循环、补齐终端 `cwd`）。
  3. **连接探测与设备名修复**：
     - `EndpointRouter.kt` 放宽 `PUBLIC_PROBE_TIMEOUT_MS` 至 5000ms，解耦探测结果与「离线」判定；
     - Android 上报真实品牌+机型名与自定义 `User-Agent`，Hub `auth.ts` 拦截 `okhttp/` 等原始库 UA 兜底。
- **Stage Exit Gate**：
  - 单测覆盖：Android 前台服务早退防崩与连崩安全模式、CLI `safeSpawn` 隐藏窗口静态守卫（禁止裸 `spawn`）、Hub `okhttp` UA 过滤与 Desktop `ipc.cjs` 降级循环；
  - `cli` / `hub` `tsc --noEmit`、`desktop` 单测与 Android `:app:testDebugUnitTest` 对应套件全绿。
- **Handoff Snapshot**：`待执行`

---

## Stage 1 · 休眠配置、统一状态词表、标题/附件与默认设置中心（Batch 1）

- **必读切片**：`PRD.md#fr-stage1`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. **Shared 三大底座**：在 `shared/src` 新增 `sessionDisplayStatus.ts`（唯一 5+1 状态词表）、`errorCodes.ts`（结构化 `AppErrorCode`）与 `agentDefaults.ts`（默认模型/权限/执行模式契约），同步协议定义至 Android `:core:protocol`。
  2. **休眠会话预切配置与自动恢复**：
     - Hub 放开 `/sessions/:id/model`、`effort`、`execution-mode`、`sandbox` 的 `requireActive: true` 限制；扩展 `sessionCache.applySessionConfig` 持久化全量偏好，并在 `resumeSessionUnlocked` 带入重启参数（清理 `metadata!` 隐患与挂起超时）；
     - `POST /sessions/:id/messages` 支持对休眠会话服务端自动恢复后幂等投递；落地 `GET/PUT /api/agent-defaults`；
     - 统一 `jsonError` 结构化错误响应并抽取 `resumeErrorStatus`。
  3. **AGY 权限纠偏、存储边界与标题/附件安全**：
     - 校准 AGY 无头模式可用权限项，将 `auto-denied` 转为结构化 `AGY_TOOL_DENIED` 中文操作卡片（支持二次确认切自动执行并重试）；
     - 实测验证无头 CLI 对 `~/.gemini/antigravity` 桌面会话的续聊边界并显式标注；
     - `nativeSessionTitle.ts` 剥离 `@路径` 防止 `hapi-blobs` 污染标题、`attachmentFormatter.ts` 调整附件引用位置；Hub 校验 `attachments[].path` 白名单、CLI 补 7 天 TTL 临时附件清理、`sessionInfo.ts` 兼容 Windows `\` 路径。
- **Stage Exit Gate**：
  - 单测覆盖：休眠会话切模型与恢复带入、服务端自动恢复发消息、附件路径越界拦截、`@路径` 标题归一化、AGY 结构化拒绝事件、`/api/agent-defaults` 及 Android `:core:protocol` 一致性测试；
  - **Batch 1 真机验证检查点**：确认可稳定发消息不闪退、不弹黑框、休眠会话可切模型、标题与权限正常后再推进 Batch 2（或按需先出 Batch 1 内测包）。
- **Handoff Snapshot**：`待执行`

---

## Stage 2 · 手机端灵动岛、阅读减密、图片预览与新建统一（Batch 2）

- **必读切片**：`PRD.md#fr-stage2`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. **灵动岛重构**：仅保留按目录排序、移除顶部冗余「全部任务」切换、过滤空白目录行、规范「自由对话」与长目录名截断、行内展示会话数/运行态；展开默认 45% 屏高并支持拖拽/档位调节、高不透明度背景与滚动提示；清理不可点击假关闭区，顶部 `✕`（≥40dp）明确绑定关闭/隐藏悬浮窗，`∨` 改为清晰收起图标。
  2. **聊天阅读减密与输入框增强**：
     - 修复 `Markdown.kt` 中文标点空隙与行内代码混排，落地设置内「阅读字号档位（紧凑/标准/舒适）」与清晰区分 `I`/`l` 的等宽路径字体；
     - `ToolGroupBlockView` 合并计数连续同名工具并隐藏 `hapi-blobs` 绝对路径；修复系统提示重复 `was auto-denied` 及无说明的孤立 `ⓘ` 图标；
     - `ChatComposer` 增加待发图片点击大图预览（边看边改描述）、运行中常驻明确的「停止」按钮、模型芯片显示实际模型名（替代「默认模型」）、顶部「改动」优化为「文件改动」；
     - `SessionCapabilityController` 模型加载加 15s 超时与重试；`SessionConfigSheet` 全面中文化、清理 `--sandbox`/`--device-auth`/重复「模型」标题、将「刷新当前目录」改为「刷新模型列表」，为 `Always Proceed` 加说明与二次确认。
  3. **新建入口与状态/文案统一**：合并 `NewSessionScreen`、`QuickNewWindowSheet`、`CapsulePanel` 三套新建入口共用 `AgentCatalog` 与 Hub 默认设置，仅展示就绪主力 Agent 并提高选中态高亮对比度，隐藏 `win32 / CLI / CPU·Mem`；全量接入统一状态词表与 `strings.xml`，清理手机设置页开发者术语（`Hub` / `Token 用量` / `hub-images` 等），修复工作台底部 FAB 遮挡。
- **Stage Exit Gate**：
  - Android `:app:testDebugUnitTest`（含灵动岛排序/关闭、模型加载 15s 超时、统一状态词表与图片预览状态单测）及 Debug 编译全绿；
  - 静态检查确认主界面无新增硬编码英文调试文案与裸异常吐出。
- **Handoff Snapshot**：`待执行`

---

## Stage 3 · 电脑端状态驱动重构、降噪与测试补齐（Batch 2）

- **必读切片**：`PRD.md#fr-stage3`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage3`
- **实施清单**：
  1. **纯函数与双态配对**：新增 `desktop/src/ui/logic.js`；改造 `connect.js` 与 `renderer.js` 实现未配对/已配对双态——已配对自动收起并停用二维码轮换，按需点「添加新手机」展开；统一 110s 倒计时并将公网/局域网地址拆行折叠展示；「全部撤销」加二次确认。
  2. **工作目录可交互化**：改造 `workspaces.js` 默认紧凑折叠目录卡片、快捷操作收口为主按钮 + `···` 菜单；会话行支持打开/定位、终止运行中会话与归档清理，接入统一状态词表并移除「未归档」；精简侧栏导航标签防窄窗折行。
  3. **Agent 环境与全局降噪**：修正 `health-monitor.cjs` 假绿灯（按 `level === 'ok'` 汇总双通道与主力 Agent）与侧栏状态点（仅异常时显示并带悬浮原因）；在 Agent 卡片接入 `/api/agent-defaults` 编辑并将「探测来源/本机凭据就绪」改为直白文案；侧栏底部「炭墨黑 / 关闭缩至托盘」改为明显可点击控件，主界面不混排 CLI 内部版本号；删除 `controller.cjs` 重复构造死代码与 8 处空 `catch {}` 吞错；清理英文 eyebrow 与多处重复的端口/PID/协议版本/「多人零配置」文案，统一归口「设置 → 诊断（含一键复制诊断信息）」，高级网络项默认折叠。
  4. **补齐桌面单测**：新增 `ui/logic.test.cjs` 与 `ipc.test.cjs`，覆盖双态配对、设备名净化、真实自检判定与降级启动。
- **Stage Exit Gate**：
  - `desktop` 全部单元测试与 `node desktop/scripts/dev.cjs --hidden-test` 全绿；
  - 核验 `NFR-4`（主界面零重复端口/PID/协议版本/英文 eyebrow）与 `NFR-5`。
- **Handoff Snapshot**：`待执行`

---

## Stage 4 · 全仓回归验证、v0.10.0 双端打包交付与归档（Batch 2）

- **必读切片**：`PRD.md#fr-stage4`、`PRD.md#nfr-all`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage4`
- **实施清单**：
  1. 同步提升 `desktop/package.json` 与 `android/app/build.gradle.kts` 版本号至 `0.10.0`（`versionCode = 10`）。
  2. 执行全仓验证矩阵：`shared` / `cli` / `hub` `tsc --noEmit` & `bun test`、`desktop` 单测 & `--hidden-test`、`android` Gradle 测试套件。
  3. 执行标准 Post-Round Delivery Routine：
     - 构建 Windows 桌面包并同步至 `D:\Tools\AnyHarnessDesktop`，刷新 Medium 完整性桌面快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`；
     - 清理冗余中间产物（`desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`.blockmap` 等）；
     - 构建 Android `v0.10.0` APK 并在回复中提供可点击路径。
  4. 归档 `v0.10.0` 三件套为只读，同步更新 `docs/anyharness/README.md`、`ROADMAP.md` 与 `AGENTS.md`。
- **Stage Exit Gate**：
  - 全仓验证矩阵全绿；
  - `D:\Tools\AnyHarnessDesktop\AnyHarness.exe --hidden-test` 自检通过且 Android APK 产物有效；
  - 本地 Git 工作区无残留构建垃圾。
- **Handoff Snapshot**：`待执行`
