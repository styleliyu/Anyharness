# AnyHarness v0.4.0 分阶段执行与门禁标准（EXECUTION）

- **文档角色**：**代码实现第一权威标准与渐进式披露调度器（Primary Implementation Authority）**
- **状态**：In Progress · Stage 0–2 代码与构建已完成（真机交互实测待连机），Stage 3 就绪待启动
- **最近更新**：2026-12-01

---

## 0. 渐进式披露与记忆释放执行协议（Context Hygiene Protocol）

所有开发者与协作 Agent 在推进实现时**必须严格遵守以下四步循环**，严禁一次性灌入全仓无关文档：

1. **单阶段定焦**：每次只处理下方状态为 `NEXT / IN_PROGRESS` 的**唯一一个阶段（Stage）**。
2. **按锚点切片读取**：仅读取该阶段表格中列出的 **「必读文档切片」**（精确到 `PRD.md` 与 `DESIGN.md` 的指定 `#锚点` 小节）以及对应的目标源码文件，**禁止预加载其他阶段的 UI 或平台细节**。
3. **刚性收尾门禁（Stage Exit Gate）**：本阶段代码完成后，必须逐项跑通该阶段的检查命令、功能验证与红线核查，全部勾选后方可收尾。
4. **交接落盘与记忆裁剪（Memory Prune Checkpoint）**：将本阶段产出的关键接口/路径/提交哈希填入该阶段的 **「阶段交接快照」** 并在本地 Git 提交；完成后**即可安全舍去本阶段实施过程中的细节对话记忆**（如执行 `/compact` 或新开会话），下一阶段仅凭本文档与交接快照即可零断层接续。

---

## Stage 0 · 本地 Git 仓库建立与历史快照封存

- **当前状态**：`DONE`（已完成）
- **阶段目标**：切断外部 GitHub 远端防止误推送，建立纯本地版本库，完整封存 `v0.3.0`（含 Pi 实验）工作区快照，确立干净的 `v0.4.0` 起跑线。
- **收尾核验结果**：
  - [x] 已移除 `origin` 远端（`git remote -v` 为空，纯本地仓库运作）；
  - [x] 已在上游分叉点标注标签 `base/hapi-upstream`（`b81a043f`）；
  - [x] 已将原 300+ 改动完整归档至本地分支 `archive/v0.3.0-pi`，零代码丢失；
  - [x] 已按 Google 软件工程规范建立总纲与 `v0.4.0` 渐进式披露文档体系。
- **阶段交接快照（供后续阶段直接采信）**：
  - 本地基线分支：`main`；回退/参考快照分支：`archive/v0.3.0-pi`；上游对照标签：`base/hapi-upstream`。
  - 本机已确认工具链：`bun`、`node`、Android `adb` 就绪；`codex`（npm 全局）与 `dsh`（`D:\DLH\resources\runtime\cli\bin\dsh.cmd`）已定位；`agy` 路径与固定域名隧道待 Stage 1/3 接入。

---

## Stage 1 · 底层去 Pi 解耦、热连接与原生多 CLI 数据链路

- **当前状态**：`DONE`（已完成）
- **阶段目标**：在不动手机/桌面大 UI 的前提下，先把后端 Hub、Runner 与桌面控制器的连接、目录热更新、原生多 CLI（`agy` / `codex` / `dsh`）会话归集及 ≤10 MiB 文件边界彻底跑通。
- **必读文档切片（仅读以下片段，勿读 UI 章节）**：
  - 红线必读：[DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
  - 需求切片：[PRD.md `FR-1` (`#fr-1`)](PRD.md#fr-1)、[`FR-2` (`#fr-2`)](PRD.md#fr-2)、[`FR-5` (`#fr-5`)](PRD.md#fr-5)、[`NFR-1..4` (`#nfr-1`)](PRD.md#nfr-1)
  - 设计切片：[DESIGN.md §2 方案权衡 (`#d-tradeoffs`)](DESIGN.md#d-tradeoffs)、[§3 后端与多 CLI 适配 (`#d-backend`)](DESIGN.md#d-backend)
  - 验收切片：[PRD.md §5.1 Stage 1 验收项 (`#ac-stage1`)](PRD.md#ac-stage1)
- **实施任务清单**：
  1. **工作目录与多窗口原生会话零阻塞归集**：调整 `hub/src/web/routes/harness.ts`（或轻量目录接口），解除对 `pi` / `Pi SDK` 的硬编码校验，移除请求内同步串行扫描 `pi/codex/opencode` 外部历史的阻塞逻辑；支持按共用工作目录快速归集旗下多个独立的单 Agent 原生 `Session`（`agy` / `codex` / `dsh`），准确透出每个窗口的 `flavor` 与状态。
  2. **10 MiB 轻文件门禁与沙箱加固**：核查并加固 `hub/src/web/routes/git.ts` 与 Runner 文件读取 RPC，确保 `realpath` 严格处于 `workspaceRoots` 内，且对 `> 10 MiB` 文件在读取前直接返回明确超限错误码。
  3. **目录与环境变更不断连**：改造 `desktop/src/controller.cjs` 与 `discovery.cjs`，实现修改 `workspaceRoots` 或 CLI 路径时保持 Hub 进程常驻不断连，仅平滑重连 Runner，并增强本机 `agy` / `codex` / `dsh` 探测能力。
- **阶段收尾门禁（Stage 1 Exit Gate）**：
  - [x] `hub` / `cli` / `web` / `relay` 全仓 `tsc --noEmit` 零错误通过（注：Windows 下通过 `./node_modules/typescript/bin/tsc --noEmit` 绕过 Bun `.bunx` shim 退出码 66 问题）；
  - [x] 新增并跑通对应自动化测试（Hub 路由 64/64、CLI 文件与沙箱 24/24、Shared 418/418、Desktop 10/10，覆盖无 Pi 多 CLI 归集、同目录占用摘要、`>10 MiB` 413 拦截、`workspaceRoots`/软链越界 403 拦截、桌面 Runner 热重载不断连与 `agy`/`codex`/`dsh` 探测）；
  - [x] 逐条核对 [PRD.md `#ac-stage1`](PRD.md#ac-stage1) 与红线 `RL-1, RL-2, RL-3, RL-6, RL-7, RL-8, RL-9` 全部满足；
  - [x] 已提交本地 Git commit（`feat(core): decouple Pi lock-in, add hot workspace reload and 10MiB file guard`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - 关键 API / 行为契约变更：
    - **共享协议 (`shared/src/apiTypes.ts`)**：导出 `MAX_WORKSPACE_FILE_READ_BYTES = 10 * 1024 * 1024`，`FileReadResponse` 增量可选字段 `code?: 'file_too_large' | 'outside_workspace' | 'not_regular_file'` 与 `maxBytes?: number`。
    - **Hub 项目与多 CLI 路由 (`hub/src/web/routes/harness.ts`)**：
      - `GET /api/machines/:id/runtime-definitions` 改为基于 `getAgentAvailability` 动态返回所有原生 CLI（`agy`/`codex`/`dsh` 等），不再硬锁 Pi；
      - `GET /api/projects/:id/tasks` 移除同步串行 `historyRequest` 扫盘阻塞（独立按需迁移至 `POST /api/projects/:id/import-history`），纯内存/SQLite 归集目录与 Worktree `basePath` 下的多窗口原生 `Session`（Windows 路径大小写不敏感），每个任务项透出顶层 `flavor`，支持 `?flavor=` 筛选，并返回 `summary: { totalCount, activeCount, runningCount, waitingCount, activeFlavors, lastFlavor, occupied }`；
      - `GET /api/projects?includeSummary=true` 可选返回各目录的内存聚合 `summary`。
    - **文件 10 MiB 与沙箱门禁 (`hub/src/web/routes/git.ts`, `cli/src/modules/common/{generatedImages,workspaceFileHandlers,handlers/files,handlers/directories}.ts`)**：
      - `WorkspaceReadFile` 与 `ReadFile` 统一默认且强制封顶 **10 MiB**，通过 fd `stat` 前置拦截超限与非常规文件并返回 `code: 'file_too_large'` + `size` + `maxBytes`；`ListDirectory` / `GetDirectoryTree` / `WriteFile` 补齐 `realpath` 越界软链拦截；
      - Hub `GET /api/sessions/:id/file` 超限返回 HTTP `413`（`code: 'file_too_large'`），越界返回 HTTP `403`（`code: 'outside_workspace'`）。
    - **Desktop 热重载与探测 (`desktop/src/{controller,discovery}.cjs`)**：
      - `Controller.apply()` 在仅修改 `workspaceRoots` 或 `agents` 路径时通过 `reloadRunner()` 平滑重启 Runner 并保持 Hub 进程常驻不断连（返回 `{ reloaded: 'runner' | 'full' | 'saved', hubPid }`）；增强日志 Bearer / API Key 脱敏；
      - `discoverAgents()` 扩展 `agy` / `codex` / `dsh` Windows 常见安装目录探测并标注 `primary: true`。
  - 提交 Commit ID：`6ad26253`

---

## Stage 2 · 手机主阵地 UI 重构与五态灵动岛升级

- **当前状态**：`DONE`（代码与构建验收通过；真机交互实测待连机补齐）
- **阶段目标**：落地全新的 Android 双栏主界面（「工作」/「项目」）、单手快捷派工面板、同工作区多 Agent 标识与一键交棒、内联 Diff 与轻文件预览保存，并将悬浮灵动岛全面升级为纯 SSE 驱动的近透明灰黑玻璃五态交互。
- **必读文档切片（仅读以下片段 + Stage 1 交接快照）**：
  - 红线必读：[DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
  - 需求切片：[PRD.md `FR-2..5` (`#fr-2`)](PRD.md#fr-2)、[`NFR-1..4` (`#nfr-1`)](PRD.md#nfr-1)
  - 设计切片：[DESIGN.md §4 手机主界面与灵动岛深度设计 (`#d-mobile-ui`)](DESIGN.md#d-mobile-ui) 及视觉稿 [docs/anyharness/design/](../../design/)
  - 验收切片：[PRD.md §5.2 Stage 2 验收项 (`#ac-stage2`)](PRD.md#ac-stage2)
- **实施任务清单**：
  1. **主界面收敛与导航整合**：合并 `HomeScreen` / `ProjectHome` / `SessionListScreen` 割裂入口，实现统一的顶栏主机状态 +「工作台（待处理审批 + 活跃对话窗口）」与「工作目录（目录及旗下多窗口列表）」视图，清理所有内部对账黑话文案。
  2. **目录内多窗口 Agent 标识与批次极速开窗**：下线锁死 Pi 的 `NewProjectTaskScreen`；目录窗口列表、对话顶栏与切换面板统一醒目展示每条窗口的 `Agent · 状态` 与按 Agent 筛选丸；新建窗口默认记忆并沿用当前批次使用的 Agent（一键开新窗，无冗余并发警告）。
  3. **对话折叠、置顶审批与 `[对话 | 改动]` 双视图**：打磨对话页工具折叠摘要、高对比度审批卡、顶部一键切 Git Diff 审查及 ≤10 MiB 轻文件预览/系统另存。
  4. **五态灵动岛视觉与纯 SSE 升级**：重构 `TaskWatchService`（移除 4 秒轮询分支，增加全局待审批跨任务感知）与 `CapsulePanel` / `CapsuleTools`（还原近透明灰黑玻璃材质、`状态 · Agent` 副标题、红蓝玻璃审批大按钮、跨项目任务切换面板与弹出式 `+` 菜单，锁屏挂起渲染）。
- **阶段收尾门禁（Stage 2 Exit Gate）**：
  - [x] 定向单测 `FileViewerViewModelTest` 与 `:app:assembleDebug` 零错误通过，产出 `app-debug.apk`；
  - [x] 静态核查 `TaskWatchService`、`Home/ProjectHome` 与 `Navigation.kt` 确认零稳态定时 HTTP 轮询（清除 4s/5s/15s 轮询循环，符合 `RL-3`）；
  - [ ] 在连接真实本地 Hub 的设备/模拟器上逐项验证 [PRD.md `#ac-stage2`](PRD.md#ac-stage2)（当前 `adb devices` 无已连接设备，待接上手机安装 APK 与 Stage 3/4 联调一并实测）；
  - [x] 提交本地 Git commit（`feat(android): rebuild mobile workbench and 5-state glass dynamic island`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - APK 产物路径与关键路由结构：
    - Debug APK：`android/app/build/outputs/apk/debug/app-debug.apk`（~21.8 MB）
    - 主界面：`HomeScreen.kt` + `HomeTopBar.kt`（顶栏主机在线灯 + 灵动岛一键入口 + 搜索/设置）+ 底部双栏 `WorkbenchTab`（待我处理直接允许/拒绝 + 活跃对话窗口）与 `DirectoriesTab`（工作目录 + Agent 计数筛选丸 + 多窗口 `Agent · 状态`）+ `QuickNewWindowSheet.kt`（按目录记忆批次默认 Agent，支持 `AGY / Codex / DSH` 及全部可用 CLI，零并发警告、诚实提示 `AGY` 无头无交互审批）。
    - 对话与轻文件：`ChatScreen.kt` + `ChatChangesPane.kt`（顶栏 `Agent` 徽章 + `[对话 | 改动 (N)]` 内联 Diff 审查）；`FileViewerViewModel.kt` + `FileViewerScreen.kt`（友好拦截 HTTP 413 `>10 MiB` 文件并显示实际大小，≤10 MiB 保留字节并通过 `ACTION_CREATE_DOCUMENT` 支持「另存」到手机）。
    - 五态灵动岛：`TaskWatchService.kt` + `TaskWatchState.kt`（纯 SSE 驱动，订阅焦点会话 + 全局 `sessionStore.sessions` 跨任务待批雷达 `otherPendingCount / otherPendingSessionId`）；`TaskCapsule.kt` + `CapsulePanel.kt` + `CapsuleTools.kt`（近透明灰黑玻璃 + Android 12+ 22dp 模糊/低版本 92% 不透明降级，折叠态 `🔔 N 待批` 角标与跨项目横滑、概览态 `状态 · Agent · 目录`、审批态等宽黑盒 + 红蓝大玻璃按钮、任务切换态 `Agent · 状态` 选中蓝勾、`+` 左下角毛玻璃气泡菜单，锁屏自动挂起）。
  - 提交 Commit ID：`f62c8aa3`

---

## Stage 3 · Windows 极简底座重构与固定域名跨网联调

- **当前状态**：`DONE`（桌面底座重构、单测与真实 `hapi.exe` 启动/热重载联调通过；`hub.still-fantasy.com` 隧道接入与手机蜂窝↔Wi-Fi 实测待 Stage 4 真机联调补齐）
- **阶段目标**：重写 `desktop/src/` 为清爽的 3 板块托盘底座，完成 `AGY` / `Codex` / `DSH` 环境自检与任务目录一键打开，并配合自有域名固定隧道跑通跨网免重扫连接。
- **必读文档切片（仅读以下片段 + Stage 1/2 交接快照）**：
  - 红线必读：[DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
  - 需求切片：[PRD.md `FR-6` (`#fr-6`)](PRD.md#fr-6)、[`NFR-2` (`#nfr-2`)](PRD.md#nfr-2)、[`NFR-4..5` (`#nfr-4`)](PRD.md#nfr-4)
  - 设计切片：[DESIGN.md `§3.2` (`#d-hot-reload`)](DESIGN.md#d-hot-reload)、[`§5 Windows 极简底座` (`#d-desktop`)](DESIGN.md#d-desktop)
  - 验收切片：[PRD.md §5.3 Stage 3 验收项 (`#ac-stage3`)](PRD.md#ac-stage3)
- **实施任务清单**：
  1. **桌面前端极简重写**：重构 `desktop/src/index.html`、`renderer.js`、`style.css`，移除模型连接池、OAuth 与 JSON 导入页，落地「连接与配对（含活跃任务打开本地目录）」「工作区目录」「Agent 环境与诊断」三板块，优化局部 DOM 更新避免输入闪断。
  2. **固定域名与环境诊断闭环**：完善固定 HTTPS 域名 / 私网地址配置与可达性探测提示，提供 Windows 下 DSH 工作区权限检查提示与 `agy` 手动/自动路径绑定。
  3. **联调打包验证**：构建/验证桌面工作台与配套 Android Debug APK 配对升级链路。
- **阶段收尾门禁（Stage 3 Exit Gate）**：
  - [x] `desktop` 单元测试（14/14 PASS）与真实 `hapi.exe` 启动联调通过（冷启动 2081ms、项目列表 2ms、热改 `workspaceRoots` 时 Hub PID 保持不变，日志零 Token/JWT/配对码泄露，符合 `RL-1`/`RL-2`/`RL-7`）；
  - [x] 3 板块极简 UI、无 Pi 模型池/角色导入残留、DSH/AGY/Codex 环境诊断与沙箱化「打开文件夹」全部落地并经自动化验证；
  - [ ] 接入用户固定域名隧道（`https://hub.still-fantasy.com` → 本机固定 Hub 端口）并完成手机蜂窝 ↔ Wi-Fi 切换与重启自动重连实测（当前 `still-fantasy.com` 证书校验未就绪、`hub.still-fantasy.com` 尚未建隧道，待配置隧道后于 Stage 4 实测签收）；
  - [x] 提交本地 Git commit（`feat(desktop): simplify Windows host UI and fixed-domain connectivity`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - 桌面端与连接配置说明：
    - **三板块精简 UI (`desktop/src/{index.html,style.css,renderer.js}`) & IPC (`desktop/src/{main,preload}.cjs`)**：移除旧版 Pi 模型连接池、OAuth 授权与角色 JSON 导入页及对应 IPC；收束为「连接与配对」「工作区目录」「Agent 环境与诊断」三大板块，并采用表单草稿保护 + 局部 `dataset.renderKey` DOM 更新，杜绝后台刷新打断输入或按钮抖动。
    - **固定域名探测与转发辅助 (`desktop/src/controller.cjs`)**：新增 `probePublicEndpoint()` 异步探测 `/health` JSON（含 `protocolVersion` 校验，避免把普通 HTML 主站误判为 Hub），区分 `reachable / wrong_target / upstream_unreachable(502) / dns_error / tls_error / timeout`；UI 内置 `https://hub.still-fantasy.com` 快捷入口与带本机持久端口的 Nginx（`proxy_buffering off`）/ Cloudflare Tunnel 复制片段。
    - **安全打开任务目录与五维诊断 (`desktop/src/controller.cjs`)**：新增 `resolveAllowedDirectory()`（`realpath` + junction 逃逸拦截，供 `open-folder` IPC 与活跃窗口列表一键打开文件夹使用）、`activeSessions()`、`checkDshEnvironment()`（仅检测 `~/.dsh/.credentials.yaml` 存在性与目录权限/Windows `icacls` 提示，不读密钥）与 `diagnostics()`（① Hub / ② Runner / ③ 远端入口 / ④ 工作区与 DSH 权限 / ⑤ 主力 CLI）。
    - **后端二进制已同步重编**：`cli/dist-exe/bun-windows-x64/hapi.exe` 已使用 Stage 1 最新代码重编并通过 `artifact-integrity.cjs` 修正 Windows Integrity Level；真实启动测试确认 Hub PID 在热更新 `workspaceRoots` 期间保持不变（`reloaded: 'runner'`）。
  - 提交 Commit ID：`02553c9c`

---

## Stage 4 · 项目总收尾验收与归档签收（Final Sign-off）

- **当前状态**：`NEXT`（下一阶段待执行）
- **阶段目标**：按项目总收尾标准（Final DoD）执行端到端真机实战验收，如实填报全部证据并封版。
- **必读文档切片**：
  - [PRD.md §5.4 项目总收尾验收标准 (`#ac-final`)](PRD.md#ac-final)
  - [DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
- **总收尾签收核对表（Final Sign-off Checklist）**：
  - [ ] **1. 功能全闭环**：`AC-S1` ~ `AC-S3` 在真实电脑 + Android 手机上核验完毕
  - [ ] **2. NFR 实测达标**：首屏/列表耗时、SSE 实时响应、零轮询、锁屏挂起、10 MiB 拦截、断网幂等全部确认
  - [ ] **3. 红线复核零违背**：对照 `base/hapi-upstream` / `archive/v0.3.0-pi` 审查本轮全部提交，满足 `RL-1` ~ `RL-9`
  - [ ] **4. 自动化门禁全绿**：受影响包类型检查、单元/集成测试与安装包编译通过
  - [ ] **5. 同目录多窗口与多批次 Agent 实战**：真实跑通同一工作目录下开启多个对话窗口（含同批次连续开窗与切换不同 Agent 批次开窗），确认目录与灵动岛清晰体现各窗口 Agent 归属，且零跨窗口历史灌注
  - [ ] **6. 边界诚实记录**：所有实测环境参数与未覆盖外部条件（若有）已诚实记录于下方结论区
  - [ ] **7. 本地仓库整洁**：`git status` 干净，无任何外部远端推送

### 最终实测结论归档区
> 待 Stage 4 验收时按真实测试结果填写。
