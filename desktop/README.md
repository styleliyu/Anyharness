# AnyHarness Windows

Electron 提供「连接与设备」「工作目录」「Agent 环境」和「设置」。主进程管理 Hub、Runner、网络入口和托盘。手机通过电脑端生成的配对信息接入。

在「工作目录」切换到「任务」，跨目录查看待处理、运行中和历史窗口。可同时按 Agent 和关键词查找。点击任务所属的项目名定位到原目录。待办完成比例来自 Agent 报告，表示当前计划进度。

## 本地交付

在仓库根目录运行。完整交付前先退出正在使用的 AnyHarness 桌面程序，确认没有需要保留的运行中任务。

| 命令 | 效果 |
| --- | --- |
| `bun run desktop:test` | 运行桌面端测试 |
| `bun run desktop:package` | 先[构建配套 APK](../README.md#从源码构建与检查)，再生成 `desktop/dist` 下的 Windows 安装包，不替换本机安装 |
| `bun run deliver --dry-run` | 预览版本与目标位置 |
| `bun run deliver` | 执行完整检查，生成 Windows 安装包和调试 APK，切换本机安装，更新快捷方式 |
| `bun run deliver:hot` | 同版本更新已安装文件，不重新生成 Windows 安装包 |
| `bun run verify:anyharness` | 在隔离目录验证 Hub、Electron 和 Android，交付完成后执行 |

[交付脚本](../scripts/deliver-local.ts) 使用以下本机路径。目标位置固定，其他电脑应先核对预览结果。

- 主程序位于 `D:\Tools\AnyHarnessDesktop\AnyHarness.exe`，当前用户桌面的 `AnyHarness.lnk` 指向该文件。
- 双端安装包留在 `D:\Tools\AnyHarnessDesktop-Delivery\v<版本>\`。生成的 `desktop/dist`、`desktop/.runtime`、`cli/dist-exe` 在交付结束时清理。
- 安装目录下 `resources/updates/android.apk` 与 `manifest.json` 供局域网及 HTTPS 共用。服务启动后可以在对应地址后加 `/anyharness/update` 验证下载。
- 默认工作台数据在 `%APPDATA%\AnyHarness\workbench`。保留配置、配对与会话数据。测试必须使用独立的 `HAPI_HOME` 和 `ANYHARNESS_DESKTOP_HOME`。

## 代码入口

| 目录或文件 | 职责 |
| --- | --- |
| [config.cjs](src/config.cjs) · [controller.cjs](src/controller.cjs) | 配置校验、子进程环境、生命周期与状态快照 |
| [runtime](src/runtime/) · [network](src/network/) | 宿主管理、局域网、中继、隧道与自定义地址 |
| [health](src/health/) | 连通性、延迟与 Agent 环境检查 |
| [services](src/services/) | 工具发现、工作目录边界和窗口摘要 |
| [main](src/main/) | 窗口、托盘、IPC 与预加载 |
| [ui](src/ui/) | 页面和主题，原生标题栏应与渲染层颜色保持一致 |

诊断报告、日志和公开截图不得包含访问令牌、配对码、二维码或私人项目内容。
