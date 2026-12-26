# AnyHarness 文档索引

[首次连接](../../README.md#第一次连接) · [继续开发](DEVELOPMENT.md) · [按改动选检查](DEVELOPMENT.md#按改动选检查) · [本地交付](../../scripts/README.md) · [历史归档](#历史归档)

## v0.20.0 任务回顾与审阅

[手机使用指南](MOBILE.md) · [界面实拍](versions/v0.20.0/SCREENSHOTS.md) · [分享屏幕前](versions/v0.20.0/guides/privacy.md) · [交付与验收](versions/v0.20.0/EXECUTION.md) · [需求](versions/v0.20.0/PRD.md) · [设计](versions/v0.20.0/DESIGN.md)

## 按任务查找

| 任务 | 入口 |
| --- | --- |
| 核对连接、电脑和工具 | [配对与切换](versions/v0.20.0/guides/connection.md) · [管理已配对手机](versions/v0.20.0/guides/devices.md) · [电脑端工具设置](versions/v0.20.0/guides/agent-setup.md) |
| 找到需要处理的窗口 | [手机跟进和筛选](versions/v0.20.0/guides/mobile-tasks.md) · [Windows 快速查找](versions/v0.20.0/guides/windows-tasks.md) |
| 了解离开期间做了什么 | [执行回顾与交接](versions/v0.20.0/guides/activity.md) · [子代理与目标](versions/v0.20.0/guides/agent-runs.md) |
| 查找、引用和核对代码 | [对话查找](versions/v0.20.0/guides/chat-find.md) · [文件与常用指令](versions/v0.20.0/guides/files-and-prompts.md) · [改动审阅](versions/v0.20.0/guides/diff-review.md) |
| 安装、桌面快捷方式、OTA | [Windows](../../desktop/README.md) · [Android](../../android/README.md) |
| 核对和清理手机上的数据 | [清理范围](MOBILE.md#清理范围) · [本机记录](PRODUCT.md#手机操作与本机数据) |

## 继续开发

1. [从功能找到源码和测试](DEVELOPMENT.md)。先确定修改涉及的端，再进入 [Android](../../android/README.md)、[Windows](../../desktop/README.md)、[CLI](../../cli/README.md) 或 [Hub](../../hub/README.md)。
2. 跨端改动一起看[共享协议](../../shared/src/schemas.ts)、[样本维护](../../shared/fixtures/README.md)和[会话生命周期](../../cli/README.md#session-lifecycle-invariants)。界面改动可对照[设计参考](design/README.md)与当前版本实拍。
3. [验证脚本](../../scripts/README.md)列出检查范围和副作用。[运行验收](../../.agents/skills/verify-anyharness/SKILL.md)说明如何隔离测试环境。编辑文档后执行 `bun run docs:check`。

[产品职责](PRODUCT.md) · [版本管理与范围](ROADMAP.md) · [协作说明](../../AGENTS.md)

## 近期版本

| 版本 | 交付内容 | 记录 |
| --- | --- | --- |
| 0.19.0 | 行内审批、常用指令与本机记录 | [执行与验收](versions/v0.19.0/EXECUTION.md) · [界面实拍](versions/v0.19.0/SCREENSHOTS.md) · [需求](versions/v0.19.0/PRD.md) · [设计](versions/v0.19.0/DESIGN.md) |
| 0.18.0 | 同目录新建、工作台与任务进度、切换主机和未读动态 | [执行与验收](versions/v0.18.0/EXECUTION.md) · [界面实拍](versions/v0.18.0/SCREENSHOTS.md) · [需求](versions/v0.18.0/PRD.md) · [设计](versions/v0.18.0/DESIGN.md) |
| 0.17.0 | 双端工作台、深色主题、会话摘要和更新文件提供程序 | [执行与验收](versions/v0.17.0/EXECUTION.md) · [界面实拍](versions/v0.17.0/SCREENSHOTS.md) · [需求](versions/v0.17.0/PRD.md) · [设计](versions/v0.17.0/DESIGN.md) · [决策记录](versions/v0.17.0/decisions.tsv) |

## 历史归档

| 版本 | 主要变更 |
| --- | --- |
| [0.16.0](versions/v0.16.0/EXECUTION.md) | 跨端稳定性、安全与本地交付 |
| [0.15.1](versions/v0.15.1/AUDIT_AND_FIX_REPORT.md) · [0.14.0](versions/v0.14.0/EXECUTION.md) | 审计修复、连接与热更新 |
| [0.13.0](versions/v0.13.0/EXECUTION.md) · [0.12.0](versions/v0.12.0/EXECUTION.md) · [0.11.0](versions/v0.11.0/EXECUTION.md) | 桌面直连、连接器与统一宿主 |
| [0.10.0](versions/v0.10.0/EXECUTION.md) · [0.9.0](versions/v0.9.0/EXECUTION.md) · [0.8.0](versions/v0.8.0/EXECUTION.md) · [0.7.0](versions/v0.7.0/EXECUTION.md) | 交互、检索、文件与会话同步 |
| [0.6.0](versions/v0.6.0/EXECUTION.md) · [0.5.0](versions/v0.5.0/EXECUTION.md) · [0.4.0](versions/v0.4.0/EXECUTION.md) | 原生多 CLI 与移动工作台 |
| [0.3.0](versions/v0.3.0/EXECUTION.md) · [0.2.0](versions/v0.2.0/EXECUTION.md) · [首版](history/2026-11-06-initial-delivery/EXECUTION.md) | 早期原型与联调 |

各版需求和设计与执行记录放在同一目录。部分历史日志路径只在原验收机上可用。早期变更可参考[移动端设计计划](plans/2026-11-06-mobile-task-redesign.md)和 Git 引用 `base/hapi-upstream`、`archive/v0.3.0-pi`、`anyharness/v0.4.0`。
