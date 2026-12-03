# AnyHarness 版本路线与演进治理（ROADMAP）

- **文档角色**：版本边界、演进状态与仓库分支治理（Release & Branch Governance）
- **状态**：Active · Canonical
- **最近更新**：2026-12-03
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

围绕**「电脑是研发主体，手机端是现代桌面 Agent GUI（`Antigravity` / `Codex` / `DSH`）纯正手机化适配」**的核心定位，后续工作明确拆分为两轮有序推进，不跨轮混做：

| 版本 | 核心命题与边界 | 状态 | 权威入口 |
|---|---|---|---|
| **v0.7.0（下一轮 · Next Up）** | **原生 CLI 深度能力适配、类 Codex 精细化 Diff 审查、跨网锁屏强提醒、深度会话检索与统一双端构建发布**：<br>① `Antigravity`（`agy`）真实全链路深度验证，以及 `Codex` / `DSH` 模型、推理档位、权限模式与扩展来源的能力目录单源驱动（从 `ChatViewModel` 抽离配置控制器）；<br>② 基于 `v0.6.0` 已独立的 `feature/diff/` 深化类 Codex 桌面端精细化文件差异（Diff）审查界面（统一 Diff 着色、上下文折叠、长按引用片段）；<br>③ 切网与锁屏熄屏长后台场景下的系统级保活与通知栏/震动强提醒闭环；<br>④ 深度跨目录会话检索管理与桌面端结构化实时日志/终端可观测；<br>⑤ **统一收尾发版**：本轮末期与 `v0.5.0` 性能热修、`v0.6.0` 全量架构/网络/限流续跑改动一并执行全仓验证与 Windows/Android 双端构建部署。 | **待启动（Next Up · 新窗口立项）** | [PRODUCT](PRODUCT.md) |
| **v0.6.0（已完成归档）** | **仓库去 Web 化、双端可扩展架构重整、多人零配置多通道网络接入与「5h 限流迷你续跑」小插件**：<br>① **仓库与架构地基（Stage 0）**：彻底移除 `web/`（保留 `shared/fixtures/` 112 份静态样本）与 670+ 上游冗余文件；Windows 底座按 `runtime/` + `network/` + `health/` + `services/` + `main/` + `ui/` 模块化重整并清光死 IPC；Android 清退云端 `Scratchlist`（保留每窗口 `DataStoreChatDrafts`）与老版 `SessionListScreen`，拆分 `ProjectHome.kt` 并独立 `feature/diff/`；<br>② **多人零配置网络接入与健康延迟监测（Stage 1 & Stage 2）**：默认「同 Wi-Fi 局域网直连（`<5ms`）+ 离网自动切内置中继（`tunwg`）」双通道，设置内提供 `cloudflared` 托管自愈隧道与自定义固定域名；配对二维码携带双地址，手机端 `EndpointRouter` 自动 600ms 竞速择优、切 Wi-Fi/5G 无感切换；RTT 延迟四级评级统一汇入 `HealthMonitor`；<br>③ **「5h 限流迷你续跑」小插件（Stage 2）**：复用底层 Hub `scheduledAt` 定时投递，提供 `+` 轻菜单第 5 项入口、限流报错自动浮出微胶囊、超轻预约小卡片（`1h/3h/5h/自定义` + 默认口令 `继续`）与输入栏倒计时一键取消条。 | **代码完工并归档（Read-Only · 双端构建顺延至 `v0.7.0`）** | [EXECUTION（已归档）](versions/v0.6.0/EXECUTION.md) · [PRD（已归档）](versions/v0.6.0/PRD.md) · [DESIGN（已归档）](versions/v0.6.0/DESIGN.md) |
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
| **全新多步骤任务编排与移动端快捷工作流模板** | 在 `v0.7.0` 原生 CLI 深度适配、类 Codex Diff 与跨网锁屏保活完成前，存在大量更高优先级工作。 | 待 `v0.7.0` 核心体验完全稳固并统一发版后再独立评估。 |
| **Pi 多模型串流与跨 Harness 上下文串联切换** | 不同模型与 Harness 缓存机制不同，强行兼容或跨 Agent 注入上下文会导致 Prompt Cache 失效与 Token 消费突增。 | 后续仅在确有低成本标准协议或明确单次预算可控场景下再独立评估。 |
| **大体积文件传输与电脑主动推送** | 易造成远程隧道拥塞与手机存储失控，且已有更优外部传输手段。 | 保持 ≤10 MiB 按需拉取（配本地缓存秒开）红线不变。 |
| **桌面 GUI IDE 私有窗口内存/UI 强行劫持** | 非公开窗口 UI 注入脆弱易碎；应通过读取公开/标准工作区配置与 CLI 原生协议实现同源感知。 | 仅使用稳定的本机 CLI 协议与公开目录元数据扫描。 |
| **iOS 端改版与厂商私有实况岛适配** | 当前聚焦主力 Android + Windows 双端打透，避免战线分散。 | Android + Windows 双端在 `v0.7.0` 完全打磨成熟后按需扩展。 |
