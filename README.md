# AnyHarness

在 Windows 上运行 Antigravity、Codex 和 DeepSeek Harness，在 Android 上查看进度、回复消息和处理审批。项目文件、开发工具和执行进程留在电脑上。

**v0.18.0** · Android 版本码 19 · [界面实拍](docs/anyharness/versions/v0.18.0/SCREENSHOTS.md) · [本地交付与验收](docs/anyharness/versions/v0.18.0/EXECUTION.md) · [全部文档](docs/anyharness/README.md)

| Android 工作台 | Windows 任务视图 |
| --- | --- |
| <img src="docs/anyharness/versions/v0.18.0/screenshots/workbench-dark.png" width="210" alt="工作台上的待处理请求、进度与历史窗口"> | <img src="docs/anyharness/versions/v0.18.0/screenshots/tasks-dark.png" width="640" alt="按状态查看各项目的任务，点项目名定位目录"> |

## 第一次连接

1. 在 Windows 打开 AnyHarness，进入「连接与设备」并启动服务。
2. 在「Agent 环境」确认本机工具可用，在「工作目录」选择允许手机访问的项目。
3. 安装同版本的 Android APK。手机与电脑连接同一网络后，用应用扫描电脑上的配对二维码，或选择「手动输入」。请勿公开配对码或二维码。
4. 打开手机「工作台」，点顶部电脑名称可切换已配对的主机。点「待处理」查看请求，再核对目录、命令和参数。

## 接着做或另开任务

- **继续旧任务**。在「历史」搜索窗口标题、Agent 或路径。进入聊天后点标题切换窗口，也可以直接打开文件、改动和任务结果。
- **发起新任务**。点底栏「新任务」或聊天标题下的「同目录新建」。选择目录与工具，可插入常用指令。留空只创建窗口，填入指令后点「创建并发送」。
- **稍后跟进**。在「动态」把需要回看的窗口标未读。搜索后批量标已读只影响当前结果。回到电脑，在「工作目录 → 任务」查看进度，点项目名定位到目录。

电脑已配置配套 APK 时，可在可信的局域网或 HTTPS 服务地址后加上 `/anyharness/update` 下载。源码仓库不包含安装包和个人配置。

## 从源码运行检查

使用 Windows、Bun 1.4.4、Node.js、JDK 17 和 Android SDK 36。在仓库根目录运行以下命令。

```powershell
bun install --frozen-lockfile
bun run verify --fast
bun run verify:anyharness
```

单独构建手机包可运行以下命令，输出为 `android/app/build/outputs/apk/debug/app-debug.apk`。

```powershell
Push-Location android
.\gradlew.bat :app:assembleDebug
Pop-Location
```

`bun run deliver --dry-run` 可预览版本和安装目标。**`bun run deliver` 会替换本机 Windows 安装目录和桌面快捷方式**，同时刷新配套 APK。请先查看 [Windows 交付说明](desktop/README.md)。

## 开发入口

| 模块 | 负责内容 |
| --- | --- |
| [Desktop](desktop/README.md) | Electron 工作台、托盘、网络和主机管理 |
| [Android](android/README.md) | Compose 页面、配对、消息与更新 |
| [CLI](cli/README.md) | Agent 适配、Runner 与会话生命周期 |
| [Hub](hub/README.md) | REST、SSE、Socket.IO、设备授权与存储 |
| [Shared](shared/src/schemas.ts) | 通信契约和 [跨端一致性样本](shared/fixtures/) |

AnyHarness 基于 HAPI 演进，使用 [AGPL-3.0 许可证](LICENSE)。
