# AnyHarness 文档中心（README）

- **最近更新**：2026-12-03
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线，`anyharness/v0.4.0` 为 `v0.4.0` 正式封版基线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目按 **「长期总领文档 + 分版本三件套（`PRD.md` / `DESIGN.md` / `EXECUTION.md`）」** 组织。  
> `v0.6.0` 已完成 Stage 0–2 代码开发与必要验证并归档只读（双端统一构建顺延至 `v0.7.0` 末期一并发布）。  
> **下一待启动版本为 `v0.7.0`**：开启新阶段前请先查阅 [ROADMAP.md](ROADMAP.md) 与 [PRODUCT.md](PRODUCT.md)，在 `versions/v0.7.0/` 建立三件套规格后再按 `Stage` 切片执行，严禁预加载已归档历史版本规格。

---

## 1. 长期总领文档（持续有效）

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **项目宪章** | [PRODUCT（项目总纲与职责边界）](PRODUCT.md) | 电脑研发主体 + 桌面 Agent GUI 手机化适配定位、Claude Editorial 美学与四端契约 |
| **演进治理** | [ROADMAP（版本矩阵与分支治理）](ROADMAP.md) | `v0.7.0` 待启动路线、`v0.6.0`–`v0.2.0` 归档基线、本地 Git 分支/Tag 规范与排除清单 |
| **视觉基准资产** | [灵动岛五态设计稿](design/) | 灵动岛交互状态参考资产（配色与排版以 Claude Editorial 规范为准） |

---

## 2. 下一待启动版本（Next Up · `v0.7.0`）

- **v0.7.0（原生 CLI 深度能力单源驱动、类 Codex Diff 审查、锁屏熄屏保活强提醒、深度检索与双端统一构建发版）**：
  - 范围概览见 [ROADMAP.md](ROADMAP.md) 第 2 节；新窗口启动时按需细化并落盘 `versions/v0.7.0/{PRD,DESIGN,EXECUTION}.md`。

---

## 3. 已归档版本文档（按版本隔离，只读参考）

各版本 `PRD.md`、`DESIGN.md`、`EXECUTION.md` 均随对应版本归入只读历史，不回改历史规格与结论：

- **v0.6.0（去 Web 化架构重整、Windows 五层模块化、Android 减负与 `feature/diff` 独立、多人零配置双通道网络与延迟监测、「5h 限流迷你续跑」小插件）**：[EXECUTION（已归档）](versions/v0.6.0/EXECUTION.md) · [PRD](versions/v0.6.0/PRD.md) · [DESIGN](versions/v0.6.0/DESIGN.md)
- **v0.5.0（桌面 Agent GUI 手机化重构、Windows 电脑应用焕新、Claude Editorial 双端精修与性能热修）**：[EXECUTION（已归档）](versions/v0.5.0/EXECUTION.md) · [PRD](versions/v0.5.0/PRD.md) · [DESIGN](versions/v0.5.0/DESIGN.md)
- **v0.4.0（回归原生多 CLI 闭环、双端 UI 重构与固定域名跨网 · Tag `anyharness/v0.4.0`）**：[EXECUTION（收尾签收）](versions/v0.4.0/EXECUTION.md) · [PRD](versions/v0.4.0/PRD.md) · [DESIGN（含红线 `RL-1`–`RL-9`）](versions/v0.4.0/DESIGN.md)
- **v0.3.0（Pi 链路首次开工与恢复测试版 · Branch `archive/v0.3.0-pi`）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
