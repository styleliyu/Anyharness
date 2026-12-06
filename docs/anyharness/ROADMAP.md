# AnyHarness 版本路线与演进治理（ROADMAP）

- **文档角色**：版本边界、演进状态与仓库分支治理（Release & Branch Governance）
- **状态**：Active · Canonical
- **最近更新**：2026-12-06
- **单一事实源声明**：本文仅维护各版本范围边界、Git 基线与暂缓清单；各版本具体实施、红线与收尾签收以对应版本目录（`versions/vX.Y.Z/`）下的 `EXECUTION.md`、`PRD.md`、`DESIGN.md` 为权威标准（封版后即归档只读）。

---

## 1. 本地 Git 仓库与分支治理规则

本项目当前以**纯本地 Git 仓库**运作（已移除外部 GitHub 远端，防止误推送私有工作流与未发布配置）：

| 引用名称 | 类型 | 职责说明 |
|---|---|---|
| `base/hapi-upstream` | Tag | 标记上游 HAPI 基础分叉点（`b81a043f`），用于随时比对底层协议差异。 |
| `archive/v0.3.0-pi` | Branch | 完整封存 `v0.2.0`–`v0.3.0` 期间包含受管 Pi 多模型/多成员实验的工作区快照，确保历史探索零丢失、随时可查。 |
| `anyharness/v0.4.0` | Tag | 标记 `v0.4.0` 基础打透版正式收尾封版快照（含 Stage 0~4 全部代码、双端构建与归档文档）。 |
| `main` | Branch | 当前主开发分支，承载按版本与阶段门禁推进的干净演进历史。 |

**提交与演进铁律**：
- 每完成当前活跃版本 `EXECUTION.md` 中的一个独立阶段并通过该阶段的 `Stage Exit Gate` 验收后，在本地形成清晰的阶段提交，并在 `EXECUTION.md` 写入交接快照，作为下一阶段无状态接续的基线。
- 后续新版本（`v0.5.0+`）文档编写严格沿用同一渐进式披露原则：在 `versions/vX.Y.Z/` 下新建独立的 `PRD.md`、`DESIGN.md`（含刚性红线）与 `EXECUTION.md`（作为第一实现权威），按阶段切片读取并保留阶段交接快照。
- 已发布历史版本目录（`versions/v0.4.0/`、`versions/v0.3.0/`、`versions/v0.2.0/`、`history/`）保持只读归档，不回改历史规格与验收结论。

---

## 2. 版本矩阵（分轮推进路线）

围绕**「电脑原生应用/CLI 是主体与唯一事实源，后台 `hapi host` 严格收敛为门卫/总机/翻译官/缓冲站/闹钟 5 项轻职责，手机端是现代桌面 Agent GUI 的纯正遥控面」**的核心定位，新三轮采用 **「`v0.11.0` 先清债瘦身与修通体验 → `v0.12.0` 薄注册表 + ACP 扩张 + 官方协议桌面直连 → `v0.13.0` 通用 Electron CDP 与 Antigravity 桌面直连」** 的轻量小步快跑路线（已内置红队压测 10 项暗坑防护）：

| 版本 | 核心命题与边界 | 状态 | 权威入口 |
|---|---|---|---|
| **v0.13.0（通用 Electron CDP 桥接与 Antigravity 桌面直连）** | **独立攻克无开放多轮 API 的 Electron 桌面端，避免单一版本过重（3 阶段，含暗坑 #9–#10 防护）**：<br>① **Stage 0**：抽离零重型依赖、仅限 `127.0.0.1` 回环的通用 `ElectronCdpTransport` 积木（默认端口 **`9333`** 避开 `9222` 冲突、`/json/version` Electron 宿主严格校验防误连 Chrome、热更新选择器表 + 唯一性断言 `BRIDGE_UI_MISMATCH` + 目标对话强校验防发错窗口）；<br>② **Stage 1–2**：首批适配 **Antigravity Desktop 2.0** 挂载为 `agy` 连接器 1 号槽位（未开端口自动回落无头 CLI），底座补齐 Windows 单实例锁残留进程检测与一键带参启动（绝不强杀进程）并交付 `v0.11.0`–`v0.13.0` 双端统一发版；模板未来可复用于 Claude Desktop 等同类应用。 | **已发布并归档（Read-Only · `v0.11.0`–`v0.13.0` 双端统一发版完成）** | [EXECUTION（已归档）](versions/v0.13.0/EXECUTION.md) · [PRD（已归档）](versions/v0.13.0/PRD.md) · [DESIGN（已归档）](versions/v0.13.0/DESIGN.md) |
| **v0.12.0（薄连接器注册表、通用 ACP 扩展与官方协议桌面直连）** | **不重复造大轮子：拥抱开放标准 ACP + 先攻最稳的两条官方协议桌面直连（两批四阶段，含暗坑 #6–#8 防护）**：<br>① **第一批（Stage 0–1）**：落地轻量 `ConnectorRegistry`（完整 5 维契约 + 16 项能力标志位矩阵 + 统一健康监控）与 **通用 ACP 配置化扩展口**（复用 `@agentclientprotocol/sdk` 供未来第 4~N 家新 CLI 零代码接入；核心主力保留最强原生协议不降级）；打通 **DeepSeek Harness（DSH Desktop）原生 Cordis 插件直连**（单入口防 `duplicate loader entry id` + Fail-Safe 熔断绝不拖崩桌面 + 更新后巡检与一键救砖）；<br>② **第二批（Stage 2–3）**：补齐 Windows 版 **Codex Desktop** 内置 `codex.exe` 探测与 `daemon version` 单行 JSON 门禁，附着共享 `app-server daemon`（去锁冲突、只读工作区引导、不可用自动回落），完成回归（打包顺延至 `v0.13.0` 后统一出包）。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.13.0` 后统一发版）** | [EXECUTION（已归档）](versions/v0.12.0/EXECUTION.md) · [PRD（已归档）](versions/v0.12.0/PRD.md) · [DESIGN（已归档）](versions/v0.12.0/DESIGN.md) |
| **v0.11.0（彻底清仓、原生归位、体验修通与单进程宿主）** | **纯粹做减法 + 修半成品 + 高频筛选，把先占位的胖 Hub 剥离回 5 项纯粹职责（三批四阶段，含暗坑 #1–#5 防护）**：<br>① **Stage 0（断舍离大清仓）**：先迁出 3 个共用文件并清 `globalSetup.ts` 桩，删 7 个废弃 CLI Agent（3.1 万行）、Hub `cursor/`（2,045 行）、全链路 Firebase/FCM（Hub+Android）、10 张废表（v37→v38，保留 `harness_projects`）与 Pi 多成员死接口（不动 `shared/fixtures/`）；<br>② **Stage 1（原生归位 + 体验修通 + 多选筛选）**：异步原生历史直读（含 AGY `transcript_full.jsonl` 截断展开、确定性 `localId`、保留 `messages` 表存控制面队列/旧存量 + 一键清冗余）+ `LiveStreamBuffer` 零双存 + 双层限时搜索；废 `usage_events`（v38→v39，总表 ≤14）直提原生 Token（含 DSH 余额/今日花费）；机器级能力快照彻底修通休眠/新建窗口模型与思考档位切换、双端接通 `/api/agent-defaults`；**四处统一升级多 Agent 多选胶囊筛选（手机目录/工作台/灵动岛 + 桌面目录）**（修工作台高亮 Bug）；<br>③ **Stage 2–3（单进程宿主与收尾）**：合并 `hapi host`（异步 IO + Git 并发限流 ≤2 + `PATH` 缓存防 Paseo 阻塞 + 崩溃隔离/原生 Agent 独立存活）与底座 `HostSupervisor`（5 层→3 层），版本升至 `0.11.0`。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.13.0` 后统一发版）** | [EXECUTION（已归档）](versions/v0.11.0/EXECUTION.md) · [PRD（已归档）](versions/v0.11.0/PRD.md) · [DESIGN（已归档）](versions/v0.11.0/DESIGN.md) |
| **v0.10.0（稳态修复与交互重构）** | **两批五阶段彻底解决真实使用中的崩溃、黑框、语义撕裂与信息堆砌**：<br>① **第一批（Stage 0–1 · 稳态止血与底座统一）**：根治 `TaskWatchService` 前台服务闪退与重启死循环（加 60s 连崩安全模式）、统一 `safeSpawn` 消除 Windows `cmd.exe` 黑框并停用非主力 Agent 探测、公网探测放宽至 5s 与真实设备名上报（告别 `okhttp/4.12.0`）；`shared` 建立唯一状态词表/结构化错误码/Hub 默认设置中心、放开休眠会话预切模型并服务端自动恢复、AGY 无头权限纠偏与 `@路径` 标题/附件安全治理；<br>② **第二批（Stage 2–4 · 双端交互重构与发版）**：手机端灵动岛重构（仅目录排序/紧凑调高度/明确关闭 `✕`）、聊天排版减密与标点修复、输入框图片预览与常驻停止按钮、合并三套新建入口；电脑端「未配对/已配对」双态切换（已配对停用二维码轮换）、工作目录可交互工作台、真实五维自检与 Agent 默认配置编辑、清理吞错并补桌面单测，最终统一打包 `v0.10.0` 双端交付。 | **已完工并双端构建交付（v0.10.0）** | [EXECUTION](versions/v0.10.0/EXECUTION.md) · [PRD](versions/v0.10.0/PRD.md) · [DESIGN](versions/v0.10.0/DESIGN.md) |
| **v0.9.0（第 3 轮 · 体验收官与统一发版）** | **智能按需锁屏保活、可配置温和提醒、深度检索与单手遥控效率 + `v0.5.0`–`v0.9.0` 统一双端发版**：<br>① **纯本地智能按需保活与分级温和提醒**：重构 `TaskWatchService` 共享活跃 `HubGraph`（走 `EndpointRouter` + `NetworkCallback` 切网秒续），默认智能按需（全闲置 15 分钟释放省电，设置可选全天候常驻）+ 国产 ROM 防杀引导；审批/完成/异常三类独立提醒归位至手机「设置」自定义样式（**默认无震动**），审批带通知栏快捷「允许/拒绝」；<br>② **深度检索与单手遥控效率**：Hub 跨目录全文消息检索 + 手机端跨目录筛选（Agent/状态/未读/时间）/摘录直达/批量归档清理；聊天内搜索、一键复制整条 Markdown 回复与导出 `.md`、设置可编排单手快捷短语、可见 Steer 插队提示、工作台下拉刷新/全部标已读；补齐「归档/删除」死胡同、待审批卡命令摘要、`ToolReader` 审批底栏、剪贴板防覆写、报错展开复制、灵动岛启动提示/坐标记忆/Codex Abort 及手动配对双地址/链接粘贴；<br>③ **桌面便利性**：工作目录一键在 VS Code / Antigravity / 终端打开、Windows 原生审批/完工托盘通知、设置内可选 Tailscale/WireGuard 加密网卡放行与 Android OTA 更新二维码；<br>④ **统一收尾构建发版**：合并 `v0.5.0`–`v0.9.0` 全量变更执行验证与 Windows/Android 双端构建部署。 | **已发布并归档（Read-Only · `v0.5.0`–`v0.9.0` 双端统一发版完成）** | [EXECUTION（已归档）](versions/v0.9.0/EXECUTION.md) · [PRD（已归档）](versions/v0.9.0/PRD.md) · [DESIGN（已归档）](versions/v0.9.0/DESIGN.md) |
| **v0.8.0（第 2 轮 · CLI 提速、审查与传输体系）** | **原生 CLI 深度能力单源驱动与全链路 SSE 提速、Codex 便携式 Diff 审查、文件传输全链路原子化与进度体系**：<br>① **原生 CLI 单源能力与流式提速**：消除 `agy` 攒包到 `isDone` 才吐字与丢弃工具 `ACTIVE` 运行态，压降 `agy` / `codex` / `dsh` → Hub → Android 全链路同步延迟；统一能力契约收口（消灭 19 个碎片模型 RPC）：`agy`（动态模型/5 档 Effort/3 种模式/Sandbox/MCP 与 `gdrive` 插件只读态）、`codex`（动态能力+原生登录态/设备码 + 修 `CodexPatch`/`turn_diff`）、`dsh`（ACP 动态配置项）；修通 `agy`/`dsh` `@` 文件引用；<br>② **Codex 便携式 `[改动]` Diff 审查工作台 + 工具卡片内联 Diff**：基于统一 `FilesGateway` + 缓存，实现 `上一轮`/`未提交` 范围切换、文件树筛选弹层、手风琴展开、默认软换行（设置可调）、行内词级高亮、`N unmodified lines` 原地展开、行级 `+` 批注（支持多条打包发给 Agent 或单条回填）；对话流 `Edit`/`MultiEdit` 卡片复用精简红绿 Diff；<br>③ **文件传输原子化、流式进度与缓存治理**：CLI 上传与 Android 预览缓存全改 `.part`/`.tmp` 原子落盘 + 移出主线程 IO + 启动清扫孤儿文件；上传防 OOM/30s 误超时、文件预览补 `ETag/304`；全链路字节级进度条 + 可取消 + 一键重试 + 生成图/视频/音频保存至手机 + 设置内统一 6 目录缓存清理面板。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.9.0` 末期统一发版）** | [EXECUTION（已归档）](versions/v0.8.0/EXECUTION.md) · [PRD（已归档）](versions/v0.8.0/PRD.md) · [DESIGN（已归档）](versions/v0.8.0/DESIGN.md) |
| **v0.7.0（第 1 轮 · 底座解耦、清孤岛与可观测）** | **巨石文件解耦与代码去嵌套重构、死孤岛安全清仓、四端统一可观测与电脑防休眠、设置归位纠偏及「自由对话」地基**：<br>① **死孤岛清仓（含内置语音转文字清退）**：移除 0 调用死代码与多余安全面——`Scratchlist` 后端/协议残留、`RPC_METHODS.WriteFile` 死写口、`difftastic` 无用资产、~5000 行旧 Codex 死栈、`codexDesktop.ts`、`AgentRegistry`、Web Push/iOS APNs 及冗余内置语音转文字链路（手机输入法已原生覆盖）；<br>② **巨石拆解与扁平重构**：拆分 `hub/src/sync/syncEngine.ts`、`cli/src/runner/run.ts`、`android/.../ChatViewModel.kt`（抽离配置/输入/队列控制器）、合并 `feature/diff/` 与 `FilesGateway` 数据层，系统清理深层嵌套、硬编码 flavor 分支与生硬循环；<br>③ **四端可观测、电脑稳态与设置归位**：Hub `/api/diagnostics` 统一指标 + 修 CLI `logger.ts` 脱敏/轮转/`debugLargeJson` Bug；Windows 周期心跳、Hub/Runner 崩溃自愈、结构化脱敏日志抽屉、**活跃任务自动防休眠（`powerSaveBlocker`）与唤醒刷新网卡**、开机静默托盘 `--hidden`、Cloudflared Token 补域名框、配对设备名/型号/在线态修补与 Manager 路由独立本机回环监听、补 `dsh` 自动探测；Android 在设置中心接入 `EndpointRouter` 通道/RTT 与一键测速诊断、补崩溃/错误日志导出，修复 `启用灵动岛悬浮窗` 与 `代码块自动折行` 两个假开关及悬浮窗授权状态刷新；<br>④ **目录纠偏与「自由对话」地基**：修复 Desktop 隐藏目录幽灵卡片与父子目录重复挂账；正式确立「自由对话 / 无固定目录」一等公民分组（支持展示 AGY 无目录本地对话与手机端一键无目录开聊）。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.9.0` 末期统一发版）** | [EXECUTION（已归档）](versions/v0.7.0/EXECUTION.md) · [PRD（已归档）](versions/v0.7.0/PRD.md) · [DESIGN（已归档）](versions/v0.7.0/DESIGN.md) |
| **v0.6.0（已完成归档）** | **仓库去 Web 化、双端可扩展架构重整、多人零配置多通道网络接入与「5h 限流迷你续跑」小插件**：<br>① **仓库与架构地基（Stage 0）**：彻底移除 `web/`（保留 `shared/fixtures/` 112 份静态样本）与 670+ 上游冗余文件；Windows 底座按 `runtime/` + `network/` + `health/` + `services/` + `main/` + `ui/` 模块化重整并清光死 IPC；Android 清退云端 `Scratchlist`（保留每窗口 `DataStoreChatDrafts`）与老版 `SessionListScreen`，拆分 `ProjectHome.kt` 并独立 `feature/diff/`；<br>② **多人零配置网络接入与健康延迟监测（Stage 1 & Stage 2）**：默认「同 Wi-Fi 局域网直连（`<5ms`）+ 离网自动切内置中继（`tunwg`）」双通道，设置内提供 `cloudflared` 托管自愈隧道与自定义固定域名；配对二维码携带双地址，手机端 `EndpointRouter` 自动 600ms 竞速择优、切 Wi-Fi/5G 无感切换；RTT 延迟四级评级统一汇入 `HealthMonitor`；<br>③ **「5h 限流迷你续跑」小插件（Stage 2）**：复用底层 Hub `scheduledAt` 定时投递，提供 `+` 轻菜单第 5 项入口、限流报错自动浮出微胶囊、超轻预约小卡片（`1h/3h/5h/自定义` + 默认口令 `继续`）与输入栏倒计时一键取消条。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.9.0` 末期统一发版）** | [EXECUTION（已归档）](versions/v0.6.0/EXECUTION.md) · [PRD（已归档）](versions/v0.6.0/PRD.md) · [DESIGN（已归档）](versions/v0.6.0/DESIGN.md) |
| **v0.5.0（第一轮）** | **桌面 Agent GUI 手机化重构、Windows 电脑应用焕新、Claude Editorial 双端视觉精修与性能热修**：本机多 Agent 目录自动发现与本地 CLI/GUI 会话聚合、Windows 四板块沉浸式重构、手机端三层控制归位与文件秒开缓存、五态灵动岛彻底重修，以及桌面非阻塞缓存优化与 Android 窗口第 0 帧直出热修。 | **已完成并归档（Read-Only）** | [EXECUTION（已归档）](versions/v0.5.0/EXECUTION.md) · [PRD（已归档）](versions/v0.5.0/PRD.md) · [DESIGN（已归档）](versions/v0.5.0/DESIGN.md) |
| **v0.4.0** | **回归原生多 CLI 基础闭环与双端 UI 初版重构**：剥离 Pi 强绑定，直连 `Antigravity` / `Codex` / `DSH`；初版移动主界面与五态灵动岛；同目录多窗口识别与 `RL-9` 零跨会话灌注；Windows 3 板块底座与固定域名入口。 | **已发布并归档**（Stage 0–4 正式签收 · Tag `anyharness/v0.4.0`） | [EXECUTION（已归档）](versions/v0.4.0/EXECUTION.md) · [PRD（已归档）](versions/v0.4.0/PRD.md) · [DESIGN（已归档）](versions/v0.4.0/DESIGN.md) |
| **v0.3.0** | 围绕受管 Pi 的首次开工、首发回执恢复、项目内任务续接与胶囊轮询同步。 | 已封存归档（见 `archive/v0.3.0-pi` 分支） | [PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) |
| **v0.2.0** | 电脑模型/角色管理、受管 Pi 主子协作与初版悬浮胶囊探索。 | 已封存归档 | [PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) |
| **首版交付（2026-11-06）** | 早期队列控制、DSH 本机联调与桌面打包验证。 | 已封存归档 | [PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md) |

---

## 3. 明确延后与边界排除清单（Deferred / Non-Goals）

| 延后或排除项 | 原因说明 | 重新开启前提 |
|---|---|---|
| **手机端重度 IDE 化与复杂 Git 提交流** | 研发与提交流主体始终在电脑端，手机是桌面 Agent GUI 的遥控与状态可观测面，小屏堆砌代码编辑或分支/提交流只会徒增复杂度。 | 长期保持边界排除，仅提供清爽可观测的改动/Diff 与轻文件查看。 |
| **全新多步骤任务编排与移动端快捷工作流模板** | 在 `v0.7.0`–`v0.9.0` 三轮（地基解耦、CLI 深度适配与 Diff、锁屏保活与检索）完成前，存在大量更高优先级工作。 | 待 `v0.9.0` 统一发版且核心体验稳固后再独立评估。 |
| **Pi 多模型串流与跨 Harness 上下文串联切换** | 不同模型与 Harness 缓存机制不同，强行兼容或跨 Agent 注入上下文会导致 Prompt Cache 失效与 Token 消费突增。 | 后续仅在确有低成本标准协议或明确单次预算可控场景下再独立评估。 |
| **大体积文件传输与电脑主动推送** | 易造成远程隧道拥塞与手机存储失控，且已有更优外部传输手段。 | 保持 ≤10 MiB 按需拉取（配本地缓存秒开）红线不变。 |
| **桌面 GUI IDE 私有窗口内存/UI 强行劫持** | 严禁非公开进程内存注入或无授权强杀劫持；`v0.12.0` 走官方插件（DSH Cordis）与官方共享守护进程（Codex Daemon），`v0.13.0` 走显式用户授权且仅 `127.0.0.1:9333` 回环的标准 Electron CDP（均默认保留无头 CLI 自动回落）。 | 拆分为 `v0.12.0`（官方协议）与 `v0.13.0`（可选回环 CDP），严禁内存注入与强杀进程红线不变。 |
| **内置语音转文字与云端 STT 代理** | 手机系统输入法均原生内置高准确率离线/在线语音听写，应用内重复维护录音权限、临时音频与云端代理徒增体积与维护负担。 | 永久排除，直接复用手机系统输入法原生语音输入；历史冗余语音链路在 `v0.7.0` 清理。 |
| **iOS 端改版与厂商私有实况岛适配** | 当前聚焦主力 Android + Windows 双端打透，避免战线分散。 | Android + Windows 双端在 `v0.9.0` 完全打磨成熟并统一发版后按需扩展。 |
