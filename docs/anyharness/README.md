# AnyHarness 文档中心（README）

- **最近更新**：2026-12-05
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线，当前活跃规划版本为 `v0.10.0`；`v0.9.0` 三轮演进已完工发版并归档，`anyharness/v0.4.0` 为 `v0.4.0` 正式封版基线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目按 **「长期总领文档 + 分版本三件套（`PRD.md` / `DESIGN.md` / `EXECUTION.md`）」** 组织。  
> 当前活跃规划版本为 **`v0.10.0`（稳态修复与交互重构，两批五阶段，Draft 待执行）**；历史 `v0.7.0`–`v0.9.0` 三轮演进已**全部完工并归档只读**。

---

## 1. 长期总领文档（持续有效）

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **项目宪章** | [PRODUCT（项目总纲与职责边界）](PRODUCT.md) | 电脑研发主体 + 桌面 Agent GUI 手机化适配定位、Claude Editorial 美学与四端契约 |
| **演进治理** | [ROADMAP（版本矩阵与分支治理）](ROADMAP.md) | `v0.7.0` 待启动路线、`v0.6.0`–`v0.2.0` 归档基线、本地 Git 分支/Tag 规范与排除清单 |
| **视觉基准资产** | [灵动岛五态设计稿](design/) | 灵动岛交互状态参考资产（配色与排版以 Claude Editorial 规范为准） |

---

## 2. 当前活跃版本（v0.10.0 · 待执行）

| 触发口令 | 版本 | 核心范围 | 权威三件套入口 |
|---|---|---|---|
| **「开始第一批」** / **「开始 v0.10.0」** | **v0.10.0（已发布交付）** | **第一批（Stage 0–1）**：根治手机发消息闪退与重启死循环（含安全模式）、Windows 零黑框、休眠会话预切模型与自动恢复、统一状态词表/错误码/默认设置中心、AGY 权限与标题附件收口；<br>**第二批（Stage 2–4）**：灵动岛重构（目录排序/调高度/关闭）、聊天阅读减密与标点修复、图片预览、新建入口统一、电脑端已配对/未配对双态与可交互工作目录、真实自检降噪补单测及双端发版 | [EXECUTION（第一实现权威）](versions/v0.10.0/EXECUTION.md) · [PRD](versions/v0.10.0/PRD.md) · [DESIGN（含红线 RL-1–RL-9）](versions/v0.10.0/DESIGN.md) |

---

## 3. 历史三轮演进计划（已全部完工归档）

| 触发口令 | 版本 | 核心范围 | 权威三件套入口 |
|---|---|---|---|
| **「开始第一轮」** | **v0.7.0（已归档）** | 死孤岛清仓、巨石解耦与扁平重构、四端可观测与电脑防休眠、设置纠偏与「自由对话」地基（不出包） | [EXECUTION（已归档）](versions/v0.7.0/EXECUTION.md) · [PRD（已归档）](versions/v0.7.0/PRD.md) · [DESIGN（已归档）](versions/v0.7.0/DESIGN.md) |
| **「开始第二轮」** | **v0.8.0（已归档）** | 原生 CLI 单源能力与 SSE 实时提速、Codex 便携 Diff 与内联 Diff、文件传输原子化与字节进度（不出包） | [EXECUTION（已归档）](versions/v0.8.0/EXECUTION.md) · [PRD（已归档）](versions/v0.8.0/PRD.md) · [DESIGN（已归档）](versions/v0.8.0/DESIGN.md) |
| **「开始第三轮」** | **v0.9.0（已发布并归档）** | 智能按需保活与可配温和提醒、深度检索与单手体验闭环、桌面便利性 + **`v0.5.0`–`v0.9.0` 双端统一发版** | [EXECUTION（已归档）](versions/v0.9.0/EXECUTION.md) · [PRD（已归档）](versions/v0.9.0/PRD.md) · [DESIGN（已归档）](versions/v0.9.0/DESIGN.md) |

---

## 4. 已归档版本文档（按版本隔离，只读参考）

各版本 `PRD.md`、`DESIGN.md`、`EXECUTION.md` 均随对应版本归入只读历史，不回改历史规格与结论：

- **v0.9.0（第三轮 · 智能按需保活与零震动分级提醒、跨目录全文检索与单手提效、日常断头路清零、Windows 开发者快捷打开/托盘通知/加密组网放行/OTA 二维码及 `v0.5.0`–`v0.9.0` 双端统一发版）**：[EXECUTION（已归档）](versions/v0.9.0/EXECUTION.md) · [PRD](versions/v0.9.0/PRD.md) · [DESIGN](versions/v0.9.0/DESIGN.md)
- **v0.8.0（第二轮 · 原生 CLI 能力单源驱动与 SSE 实时提速、Codex 便携式 Diff 与内联 Diff、原子化文件传输与 6 目录缓存治理）**：[EXECUTION（已归档）](versions/v0.8.0/EXECUTION.md) · [PRD](versions/v0.8.0/PRD.md) · [DESIGN](versions/v0.8.0/DESIGN.md)

- **v0.7.0（第一轮 · 死孤岛清仓、巨石模块拆解、四端统一可观测与防休眠/唤醒自愈、Manager 本机回环隔离、设置假开关修复与「自由对话」地基）**：[EXECUTION（已归档）](versions/v0.7.0/EXECUTION.md) · [PRD](versions/v0.7.0/PRD.md) · [DESIGN](versions/v0.7.0/DESIGN.md)
- **v0.6.0（去 Web 化架构重整、Windows 五层模块化、Android 减负与 `feature/diff` 独立、多人零配置双通道网络与延迟监测、「5h 限流迷你续跑」小插件）**：[EXECUTION（已归档）](versions/v0.6.0/EXECUTION.md) · [PRD](versions/v0.6.0/PRD.md) · [DESIGN](versions/v0.6.0/DESIGN.md)
- **v0.5.0（桌面 Agent GUI 手机化重构、Windows 电脑应用焕新、Claude Editorial 双端精修与性能热修）**：[EXECUTION（已归档）](versions/v0.5.0/EXECUTION.md) · [PRD](versions/v0.5.0/PRD.md) · [DESIGN](versions/v0.5.0/DESIGN.md)
- **v0.4.0（回归原生多 CLI 闭环、双端 UI 重构与固定域名跨网 · Tag `anyharness/v0.4.0`）**：[EXECUTION（收尾签收）](versions/v0.4.0/EXECUTION.md) · [PRD](versions/v0.4.0/PRD.md) · [DESIGN（含红线 `RL-1`–`RL-9`）](versions/v0.4.0/DESIGN.md)
- **v0.3.0（Pi 链路首次开工与恢复测试版 · Branch `archive/v0.3.0-pi`）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
