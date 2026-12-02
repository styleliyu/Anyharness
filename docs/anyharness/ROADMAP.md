# AnyHarness 版本路线与演进治理（ROADMAP）

- **文档角色**：版本边界、演进状态与仓库分支治理（Release & Branch Governance）
- **状态**：Active · Canonical
- **最近更新**：2026-12-01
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

## 2. 版本矩阵

| 版本 | 核心命题与边界 | 状态 | 权威入口 |
|---|---|---|---|
| **下一版本（待立项）** | 待与用户讨论确定目标范围后，按同一渐进式披露三件套规范新建版本目录。 | **待规划** | [README](README.md) · [PRODUCT](PRODUCT.md) |
| **v0.4.0** | **回归原生多 CLI 基础闭环与双端 UI 重构**：剥离 Pi 强绑定，直连 `Antigravity` / `Codex` / `DSH`；重做手机主界面与近透明灰黑玻璃五态灵动岛；支持同目录多窗口/多批次 Agent 清晰识别与 `RL-9` 零跨会话灌注；精简 Windows 3 板块底座并落地热更新目录与 Cloudflare Free 固定域名隧道。 | **已发布并归档**（Stage 0–4 正式签收 · Tag `anyharness/v0.4.0`） | [EXECUTION（已归档）](versions/v0.4.0/EXECUTION.md) · [PRD（已归档）](versions/v0.4.0/PRD.md) · [DESIGN（已归档）](versions/v0.4.0/DESIGN.md) |
| **v0.3.0** | 围绕受管 Pi 的首次开工、首发回执恢复、项目内任务续接与胶囊轮询同步。 | 已封存归档（见 `archive/v0.3.0-pi` 分支） | [PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) |
| **v0.2.0** | 电脑模型/角色管理、受管 Pi 主子协作与初版悬浮胶囊探索。 | 已封存归档 | [PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) |
| **首版交付（2026-11-06）** | 早期队列控制、DSH 本机联调与桌面打包验证。 | 已封存归档 | [PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md) |

---

## 3. 明确延后清单（Deferred / Non-Goals for v0.4.0）

| 延后项 | 延后原因 | 重新开启前提 |
|---|---|---|
| **Pi 多模型串流与跨 Harness 上下文串联切换** | 不同模型与 Harness 缓存机制不同，强行兼容或跨 Agent 注入上下文会导致 Prompt Cache 失效与 Token 消费突增，且早期受管层阻塞了基础体验。 | 后续仅在确有低成本标准协议或明确单次预算可控场景下再独立评估。 |
| **大体积文件传输与电脑主动推送** | 易造成远程隧道拥塞与手机存储失控，且已有更优外部传输手段。 | 保持 ≤10 MiB 按需拉取红线不变，不纳入本工具职责。 |
| **桌面 GUI IDE 私有窗口状态劫持** | 非公开协议脆弱易碎；当前已确定以 CLI 为内核、手机为 GUI 主阵地。 | 仅当目标工具官方提供稳定本地 IPC/Server 协议时评估。 |
| **FCM 公网推送 / 厂商私有实况岛 / iOS 端改版** | 当前聚焦个人主力 Android + 自有固定域名闭环，避免战线分散。 | Android 主界面 + 悬浮灵动岛在真机跨网完全验收通过后按需扩展。 |
