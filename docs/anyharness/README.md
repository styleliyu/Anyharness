# AnyHarness 文档中心（README）

- **最近更新**：2026-12-02
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线，`anyharness/v0.4.0` 为 `v0.4.0` 正式封版基线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目按 **「长期总领文档 + 分版本三件套（`PRD.md` / `DESIGN.md` / `EXECUTION.md`）」** 组织。  
> **当前活跃版本为 `v0.5.0`**：任何代码实施必须以 [v0.5.0 EXECUTION.md](versions/v0.5.0/EXECUTION.md) 当前活跃 `Stage` 为唯一第一权威入口，仅按需加载对应 `#anchor` 切片（必含 [DESIGN.md#rl-all](versions/v0.5.0/DESIGN.md#rl-all)），严禁预加载未开启阶段或已归档历史版本规格。

---

## 1. 长期总领文档（持续有效）

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **项目宪章** | [PRODUCT（项目总纲与职责边界）](PRODUCT.md) | 电脑研发主体 + 桌面 Agent GUI 手机化适配定位、Claude Editorial 美学与四端契约 |
| **演进治理** | [ROADMAP（版本矩阵与分支治理）](ROADMAP.md) | `v0.5.0` / `v0.6.0` 两轮版本边界、本地 Git 分支/Tag 规范与排除清单 |
| **视觉基准资产** | [灵动岛五态设计稿](design/) | 灵动岛交互状态参考资产（配色与排版以 `v0.5.0` Claude Editorial 规范为准） |

---

## 2. 当前活跃版本（Active Version · `v0.5.0`）

- **v0.5.0（桌面 Agent GUI 手机化重构、Windows 电脑应用焕新与 Claude Editorial 双端精修）**：
  - **实施第一标准**：[EXECUTION.md](versions/v0.5.0/EXECUTION.md)（Stage 1–5 分阶段门禁与交接快照）
  - **产品需求规格**：[PRD.md](versions/v0.5.0/PRD.md)（`#vision-scope`、`#fr-1`–`#fr-5`）
  - **架构与视觉规范**：[DESIGN.md](versions/v0.5.0/DESIGN.md)（刚性红线 `#rl-all`、Claude Editorial 色值 `#ds-claude`、各阶段架构切片）

---

## 3. 已归档版本文档（按版本隔离，只读参考）

各版本 `PRD.md`、`DESIGN.md`、`EXECUTION.md` 均随对应版本封版后归入只读历史，不回改历史规格与结论：

- **v0.4.0（回归原生多 CLI 闭环、双端 UI 重构与固定域名跨网 · Tag `anyharness/v0.4.0`）**：[EXECUTION（收尾签收）](versions/v0.4.0/EXECUTION.md) · [PRD](versions/v0.4.0/PRD.md) · [DESIGN（含红线 `RL-1`–`RL-9`）](versions/v0.4.0/DESIGN.md)
- **v0.3.0（Pi 链路首次开工与恢复测试版 · Branch `archive/v0.3.0-pi`）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
