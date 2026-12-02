# AnyHarness 文档中心（README）

- **最近更新**：2026-12-01
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线，`anyharness/v0.4.0` 为 `v0.4.0` 正式封版基线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目按 **「长期总领文档 + 分版本三件套（`PRD.md` / `DESIGN.md` / `EXECUTION.md`）」** 组织。  
> `v0.4.0` 已于 Stage 4 正式收尾并封版归档；开启下一版本开发时，请在 `versions/v0.5.0/`（或目标版本号）下按相同原则新建三件套，以该版本 `EXECUTION.md` 作为代码实现第一权威标准，按阶段 `#anchor` 切片按需读取并在阶段结束时写入交接快照。

---

## 1. 长期总领文档（持续有效）

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **项目宪章** | [PRODUCT（项目总纲与职责边界）](PRODUCT.md) | 长期使命、四端职责边界、核心产品取舍与设计原则 |
| **演进治理** | [ROADMAP（版本矩阵与分支治理）](ROADMAP.md) | 版本边界、演进状态、本地 Git 分支/Tag 规范、版本文档演进铁律与延后清单 |
| **视觉基准资产** | [灵动岛五态设计稿](design/) | 近透明灰黑玻璃视觉基准（`five-states-v2.png`、`interaction-v3.png`、`navigation-menu-v3.png`、`composer-menu-v2.png`） |

---

## 2. 已归档版本文档（按版本隔离，只读参考）

各版本 `PRD.md`、`DESIGN.md`、`EXECUTION.md` 均随对应版本封版后归入只读历史，不回改历史规格与结论：

- **v0.4.0（回归原生多 CLI 闭环、双端 UI 重构与固定域名跨网 · Tag `anyharness/v0.4.0`）**：[EXECUTION（收尾签收）](versions/v0.4.0/EXECUTION.md) · [PRD](versions/v0.4.0/PRD.md) · [DESIGN（含红线 `RL-1`–`RL-9`）](versions/v0.4.0/DESIGN.md)
- **v0.3.0（Pi 链路首次开工与恢复测试版 · Branch `archive/v0.3.0-pi`）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
