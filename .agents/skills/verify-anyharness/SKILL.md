---
name: verify-anyharness
description: Run AnyHarness runtime smoke checks with an isolated Hub, Electron workbench, and Android conformance suites. Use for release gates and for changes whose behavior needs real HTTP, SSE, Desktop UI, or cross-platform protocol verification.
---

# AnyHarness 本地运行验收

在仓库根目录运行 `bun run verify:anyharness`，依次检查 Hub 鉴权、会话与 SSE、Electron 工作台和 Android JVM 测试。针对单项改动，从[场景索引](features/README.md)选择 `--only` 命令。完整交付时，等打包流程清理构建产物后再跑工作台场景，防止开发版自动启动后端。

## 隔离与留证

[运行脚本](../../../scripts/verify-anyharness.ts)为每次检查在仓库外创建独立目录，分开存放 Hub 数据库、桌面配置、浏览器数据与临时文件。Windows 优先使用自定义临时目录。本机项目在 D 盘且默认临时目录在系统盘时，优先尝试 `D:\Tools\AnyHarnessBuildCache`，不可用时尝试其他候选。需要指定位置时，可在当前 PowerShell 窗口设置 `$env:TEMP = $env:TMP = $env:TMPDIR = 'D:\Tools\AnyHarnessAcceptance\tmp'`。

测试 Hub 只监听回环地址，使用随机凭据，关闭中继及推送。脚本自行模拟 CLI 请求和事件，结束后回收自己启动的进程及本轮临时目录。四个场景无需连接生产 Hub、启动付费模型、安装到手机或对外发布。

记录命令、退出码、实际覆盖范围和未验证项。场景出现对应的 `[PASS]`、出现 `[PASS] cleanup` 且命令退出 0，才可记录该次验收通过。清理成功的日志也可能出现在失败场景之后。失败时保留首个失败断言，修复后复跑对应场景。日志和可选截图保存在仓库外，避免记录凭据。

## 交付文件核对

`bun run deliver` 已包含 `bun run verify --full --android`。其中的隐藏启动检查和协议测试覆盖部分环节，工作台交互与 Android 数据、应用单测由上述运行场景检查。

已有本地交付物时，可运行 [`bun run verify:delivery`](../../../scripts/verify-delivery.ts) 核对源版本、构建信息、已安装 Windows 版本、更新清单、安装包与主程序的 PE 文件头，以及构建、桌面内置和归档三份 APK 的大小与 SHA-256。默认安装目录为 `D:\Tools\AnyHarnessDesktop`，归档位于同级 `AnyHarnessDesktop-Delivery\v<版本>`。可用 `--root` 和 `--target` 指定项目及安装目录。

要保留不含本机路径的单行回执，改用 `bun run --silent verify:delivery --json`，记录退出码及 `ok`。该命令只读本地文件，安装器摘要供复核，不验证数字签名、实际安装结果或手机网络下载。
