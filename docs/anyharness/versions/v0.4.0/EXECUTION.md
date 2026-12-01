# AnyHarness v0.4.0 分阶段执行与门禁标准（EXECUTION）

- **文档角色**：**代码实现第一权威标准与渐进式披露调度器（Primary Implementation Authority）**
- **状态**：Active · Stage 0 已完成，待手机 UI 终审后启动 Stage 1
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

- **当前状态**：`PENDING`（待手机 UI 讨论确认后启动）
- **阶段目标**：在不动手机/桌面大 UI 的前提下，先把后端 Hub、Runner 与桌面控制器的连接、目录热更新、原生多 CLI（`agy` / `codex` / `dsh`）会话归集及 ≤10 MiB 文件边界彻底跑通。
- **必读文档切片（仅读以下片段，勿读 UI 章节）**：
  - 红线必读：[DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
  - 需求切片：[PRD.md `FR-1` (`#fr-1`)](PRD.md#fr-1)、[`FR-2` (`#fr-2`)](PRD.md#fr-2)、[`FR-5` (`#fr-5`)](PRD.md#fr-5)、[`NFR-1..4` (`#nfr-1`)](PRD.md#nfr-1)
  - 设计切片：[DESIGN.md §2 方案权衡 (`#d-tradeoffs`)](DESIGN.md#d-tradeoffs)、[§3 后端与多 CLI 适配 (`#d-backend`)](DESIGN.md#d-backend)
  - 验收切片：[PRD.md §5.1 Stage 1 验收项 (`#ac-stage1`)](PRD.md#ac-stage1)
- **实施任务清单**：
  1. **工作目录与多 Agent 原生会话零阻塞归集**：调整 `hub/src/web/routes/harness.ts`（或轻量目录接口），解除对 `pi` / `Pi SDK` 的硬编码校验，移除请求内同步串行扫描 `pi/codex/opencode` 外部历史的阻塞逻辑；支持按共用工作目录快速归集各 Agent（`agy` / `codex` / `dsh`）的独立原生 `Session` 并返回同目录活跃运行占用状态（严格遵守 `RL-9` 零跨会话历史互灌）。
  2. **10 MiB 轻文件门禁与沙箱加固**：核查并加固 `hub/src/web/routes/git.ts` 与 Runner 文件读取 RPC，确保 `realpath` 严格处于 `workspaceRoots` 内，且对 `> 10 MiB` 文件在读取前直接返回明确超限错误码。
  3. **目录与环境变更不断连**：改造 `desktop/src/controller.cjs` 与 `discovery.cjs`，实现修改 `workspaceRoots` 或 CLI 路径时保持 Hub 进程常驻不断连，仅平滑重连 Runner，并增强本机 `agy` / `codex` / `dsh` 探测能力。
- **阶段收尾门禁（Stage 1 Exit Gate）**：
  - [ ] `bun run typecheck:hub` 与 `bun run typecheck:cli` 零错误通过；
  - [ ] 新增/更新并跑通对应自动化测试（覆盖：无 Pi 环境下多 CLI 项目会话归集、同目录占用检测、`>10 MiB` 文件拦截、`workspaceRoots` 越界拦截、桌面配置热更新）；
  - [ ] 逐条核对 [PRD.md `#ac-stage1`](PRD.md#ac-stage1) 与红线 `RL-1, RL-2, RL-3, RL-6, RL-7` 全部满足；
  - [ ] 提交本地 Git commit（`feat(core): decouple Pi lock-in, add hot workspace reload and 10MiB file guard`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - 关键 API / 行为契约变更：`[待填写]`
  - 提交 Commit ID：`[待填写]`

---

## Stage 2 · 手机主阵地 UI 重构与五态灵动岛升级

- **当前状态**：`PENDING`
- **阶段目标**：落地全新的 Android 双栏主界面（「工作」/「项目」）、单手快捷派工面板、同工作区多 Agent 标识与一键交棒、内联 Diff 与轻文件预览保存，并将悬浮灵动岛全面升级为纯 SSE 驱动的近透明灰黑玻璃五态交互。
- **必读文档切片（仅读以下片段 + Stage 1 交接快照）**：
  - 红线必读：[DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
  - 需求切片：[PRD.md `FR-2..5` (`#fr-2`)](PRD.md#fr-2)、[`NFR-1..4` (`#nfr-1`)](PRD.md#nfr-1)
  - 设计切片：[DESIGN.md §4 手机主界面与灵动岛深度设计 (`#d-mobile-ui`)](DESIGN.md#d-mobile-ui) 及视觉稿 [docs/anyharness/design/](../../design/)
  - 验收切片：[PRD.md §5.2 Stage 2 验收项 (`#ac-stage2`)](PRD.md#ac-stage2)
- **实施任务清单**：
  1. **主界面收敛与导航整合**：合并 `HomeScreen` / `ProjectHome` / `SessionListScreen` 割裂入口，实现统一的顶栏主机状态 +「工作台（待处理审批 + 活跃工作目录）」与「全部目录」视图，清理所有内部对账黑话文案。
  2. **共用目录级多 Agent 对话流**：下线锁死 Pi 的 `NewProjectTaskScreen`；在工作目录对话页按轮次归并展示该目录下 `AGY / Codex / DSH` 的工作段落与身份头标，底部输入栏提供发言目标 Agent 选择丸、同目录并发运行提醒、单 Agent 筛选及单 Agent 独立新开上下文能力（零跨会话文本拼接，保护各自原生缓存）。
  3. **对话折叠、置顶审批与 `[对话 | 改动]` 双视图**：打磨对话页工具折叠摘要、高对比度审批卡、顶部一键切 Git Diff 审查及 ≤10 MiB 轻文件预览/系统另存。
  4. **五态灵动岛视觉与纯 SSE 升级**：重构 `TaskWatchService`（移除 4 秒轮询分支，增加全局待审批跨任务感知）与 `CapsulePanel` / `CapsuleTools`（还原近透明灰黑玻璃材质、`状态 · Agent` 副标题、红蓝玻璃审批大按钮、跨项目任务切换面板与弹出式 `+` 菜单，锁屏挂起渲染）。
- **阶段收尾门禁（Stage 2 Exit Gate）**：
  - [ ] Android 单元测试通过，`:app:assembleDebug` 构建零错误通过；
  - [ ] 核查 `TaskWatchService` 与 `ProjectStore` 代码，确认零稳态定时 HTTP 轮询（符合 `RL-3`）；
  - [ ] 在连接真实本地 Hub 的设备/模拟器上逐项验证 [PRD.md `#ac-stage2`](PRD.md#ac-stage2)（含主界面双栏、多 Agent 徽章、交棒草稿、Diff 切换、灵动岛五态与键盘/锁屏表现）；
  - [ ] 提交本地 Git commit（`feat(android): rebuild mobile workbench and 5-state glass dynamic island`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - APK 产物路径与关键路由结构：`[待填写]`
  - 提交 Commit ID：`[待填写]`

---

## Stage 3 · Windows 极简底座重构与固定域名跨网联调

- **当前状态**：`PENDING`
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
  - [ ] `desktop` 单元测试与启动联调通过，日志脱敏检查通过（符合 `RL-2`）；
  - [ ] 逐项验证 [PRD.md `#ac-stage3`](PRD.md#ac-stage3)（3 板块操作、热改目录不断连、一键打开活跃任务所在文件夹、固定入口配对重连）；
  - [ ] 提交本地 Git commit（`feat(desktop): simplify Windows host UI and fixed-domain connectivity`）。
- **阶段交接快照（收尾时填写，填后可释放本阶段过程记忆）**：
  - 桌面端与连接配置说明：`[待填写]`
  - 提交 Commit ID：`[待填写]`

---

## Stage 4 · 项目总收尾验收与归档签收（Final Sign-off）

- **当前状态**：`PENDING`
- **阶段目标**：按项目总收尾标准（Final DoD）执行端到端真机实战验收，如实填报全部证据并封版。
- **必读文档切片**：
  - [PRD.md §5.4 项目总收尾验收标准 (`#ac-final`)](PRD.md#ac-final)
  - [DESIGN.md §1 技术设计红线 (`#rl-all`)](DESIGN.md#rl-all)
- **总收尾签收核对表（Final Sign-off Checklist）**：
  - [ ] **1. 功能全闭环**：`AC-S1` ~ `AC-S3` 在真实电脑 + Android 手机上核验完毕
  - [ ] **2. NFR 实测达标**：首屏/列表耗时、SSE 实时响应、零轮询、锁屏挂起、10 MiB 拦截、断网幂等全部确认
  - [ ] **3. 红线复核零违背**：对照 `base/hapi-upstream` / `archive/v0.3.0-pi` 审查本轮全部提交，满足 `RL-1` ~ `RL-9`
  - [ ] **4. 自动化门禁全绿**：受影响包类型检查、单元/集成测试与安装包编译通过
  - [ ] **5. 同目录多 Agent 无串流协作实战**：真实跑通一次同一工作目录下先发给 Agent A 修改、再切 Agent B 检查/推进（流内清晰体现各自工作段落，且抓包确认零跨会话上下文灌注）
  - [ ] **6. 边界诚实记录**：所有实测环境参数与未覆盖外部条件（若有）已诚实记录于下方结论区
  - [ ] **7. 本地仓库整洁**：`git status` 干净，无任何外部远端推送

### 最终实测结论归档区
> 待 Stage 4 验收时按真实测试结果填写。
