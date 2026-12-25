# AnyHarness 文档索引

[首次连接与构建](../../README.md) · [产品职责](PRODUCT.md) · [版本管理与范围](ROADMAP.md) · [设计参考](design/)

## v0.19.0 行内审批、常用指令与本机记录

[手机使用指南](MOBILE.md) · [界面实拍](versions/v0.19.0/SCREENSHOTS.md) · [执行与验收](versions/v0.19.0/EXECUTION.md) · [需求](versions/v0.19.0/PRD.md) · [设计](versions/v0.19.0/DESIGN.md)

## v0.18.0 任务工作台

[界面实拍](versions/v0.18.0/SCREENSHOTS.md) · [执行与验收](versions/v0.18.0/EXECUTION.md) · [需求](versions/v0.18.0/PRD.md) · [设计](versions/v0.18.0/DESIGN.md)

## v0.17.0 双端工作台

- [交付记录](versions/v0.17.0/EXECUTION.md) 包含安装位置、测试结果及未验证项。
- [需求](versions/v0.17.0/PRD.md) 与 [设计](versions/v0.17.0/DESIGN.md) 说明窗口状态、目录检索、深色主题和跨端约束。
- [双端实拍](versions/v0.17.0/SCREENSHOTS.md) 保留调整前后对照，截图使用测试窗口。
- [决策记录](versions/v0.17.0/decisions.tsv) 记录选型依据，部分日志路径只在原验收机上可用。

## 按任务查找

| 任务 | 入口 |
| --- | --- |
| 安装、桌面快捷方式、OTA | [Windows](../../desktop/README.md) · [Android](../../android/README.md) |
| Agent 启动、恢复和归档 | [CLI](../../cli/README.md#session-lifecycle-invariants) |
| 排查连接、鉴权与事件 | [Hub](../../hub/README.md) · [运行验收](../../.agents/skills/verify-anyharness/SKILL.md) |
| 更新协议及测试数据 | [共享类型](../../shared/src/schemas.ts) · [一致性样本](../../shared/fixtures/) |
| 开始开发下一版 | [协作说明](../../AGENTS.md) · [版本管理](ROADMAP.md) |

## 历史归档

| 版本 | 主要变更 |
| --- | --- |
| [0.16.0](versions/v0.16.0/EXECUTION.md) | 跨端稳定性、安全与本地交付 |
| [0.15.1](versions/v0.15.1/AUDIT_AND_FIX_REPORT.md) · [0.14.0](versions/v0.14.0/EXECUTION.md) | 审计修复、连接与热更新 |
| [0.13.0](versions/v0.13.0/EXECUTION.md) · [0.12.0](versions/v0.12.0/EXECUTION.md) · [0.11.0](versions/v0.11.0/EXECUTION.md) | 桌面直连、连接器与统一宿主 |
| [0.10.0](versions/v0.10.0/EXECUTION.md) · [0.9.0](versions/v0.9.0/EXECUTION.md) · [0.8.0](versions/v0.8.0/EXECUTION.md) · [0.7.0](versions/v0.7.0/EXECUTION.md) | 交互、检索、文件与会话同步 |
| [0.6.0](versions/v0.6.0/EXECUTION.md) · [0.5.0](versions/v0.5.0/EXECUTION.md) · [0.4.0](versions/v0.4.0/EXECUTION.md) | 原生多 CLI 与移动工作台 |
| [0.3.0](versions/v0.3.0/EXECUTION.md) · [0.2.0](versions/v0.2.0/EXECUTION.md) · [首版](history/2026-11-06-initial-delivery/EXECUTION.md) | 早期原型与联调 |

各版需求和设计与执行记录放在同一目录。[早期移动端设计计划](plans/2026-11-06-mobile-task-redesign.md) 仅供回顾。
