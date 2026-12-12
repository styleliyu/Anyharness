# 版本管理与产品范围

## 当前基线

| 版本 | 交付内容 | 记录 |
| --- | --- | --- |
| `anyharness/v0.17.0` | Windows 与 Android 工作台、深色主题、会话摘要、更新文件提供程序 | [交接与验收](versions/v0.17.0/EXECUTION.md) |
| `anyharness/v0.16.0` | 上一版 Windows 与 Android 本地交付 | [交接与验收](versions/v0.16.0/EXECUTION.md) |

[历史版本索引](README.md#历史归档) 保留各版交付记录。早期 Git 引用包括 `base/hapi-upstream`、`archive/v0.3.0-pi` 与 `anyharness/v0.4.0`。

## 版本流程

1. 在 `versions/vX.Y.Z/` 编写 PRD、DESIGN 和 EXECUTION。按活动阶段加载对应需求、设计及 `rl-all` 约束。
2. 在本地 `main` 维护阶段提交。每个阶段验收后，在 EXECUTION 记录命令、退出码、限制和交接快照。
3. 对齐 Desktop 版本和 Android 版本名，升级 Android 版本码。运行 [双端交付与验收](../../desktop/README.md)，核对桌面入口、APK 和 OTA 文件。
4. 签收后将该版本文档归档为只读，并用 `anyharness/vX.Y.Z` 标记交付提交。新变更进入后续版本，保留原始验收记录。

默认只在本地交付。GitHub 同步需要用户单独授权。源码同步、公开发布安装包和更新在用服务分别确认，构建脚本不会自动推送。

## 暂缓与排除范围

- 研发、复杂 Git 操作和大规模编辑留在电脑端。手机提供查看、消息、审批及轻量文件操作。
- 保持文件按需拉取和 10 MiB 上限。大文件传输、电脑主动推送、移动端多步骤编排和跨 Agent 上下文迁移另行评估。
- 优先使用官方协议、插件和授权的本机回环连接，禁止进程内存注入和未经授权的进程接管。
- 语音输入沿用系统输入法。当前交付只覆盖 Windows 和 Android，iOS 与厂商私有悬浮能力暂缓。

产品边界见 [PRODUCT](PRODUCT.md)。
