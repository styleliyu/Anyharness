# AnyHarness

在 Windows 上运行 Antigravity、Codex 和 DeepSeek Harness，在 Android 上查看进度、回复消息和处理审批。项目文件、开发工具和执行进程留在电脑上。

**v0.19.0** · Android 版本码 20 · [聊天审批对照](docs/anyharness/versions/v0.19.0/SCREENSHOTS.md#聊天里的审批) · [本地交付与验收](docs/anyharness/versions/v0.19.0/EXECUTION.md#stage-4-双端交付) · [全部文档](docs/anyharness/README.md)

| Android 工作台 | Windows 任务视图 |
| --- | --- |
| <img src="docs/anyharness/versions/v0.19.0/screenshots/workbench.png" width="210" alt="手机工作台上的筛选、审批请求、运行进度与历史窗口"> | <img src="docs/anyharness/versions/v0.19.0/screenshots/tasks-dark.png" width="640" alt="在 Windows 按状态查看各项目的任务，点项目名定位目录"> |

## 第一次连接

1. 在 Windows 打开 AnyHarness，进入「连接与设备」并启动服务。
2. 在「Agent 环境」确认本机工具可用。在「工作目录」核对自动开放的项目，隐藏不希望手机访问的目录，也可手动补充目录。
3. 安装同版本的 Android APK。手机与电脑连接同一网络后，用应用扫描电脑上的配对二维码，或选择「手动输入」。请勿公开配对码或二维码。
4. 打开手机「工作台」，点顶部电脑名称切换已配对的主机。点「核对」展开实际目录、命令和参数。聊天里的短命令与审批操作同排，点「查看完整输入」核对长命令和附加参数。

## 接着做或另开任务

- 在「历史」搜索窗口标题、Agent 或路径。进入聊天后点标题切换窗口，或打开文件、改动和任务结果。
- 点底栏「新任务」或在聊天窗口列表选「同目录新建」。选好目录和工具后，可以留空创建窗口，也可以填写指令后点「创建并发送」。
- 从新任务或聊天「＋」打开「常用指令」。选择当前目录或全局短语，预览后插入草稿。检查内容后再发送。
- 用「动态 → 未读」跟进还没看过的窗口。用「动态 → 本机记录」回看这台手机观测到的运行和审批变化，点记录回到对应窗口。回到电脑后，在「工作目录 → 任务」跨项目查看进度。

更多操作见[手机使用指南](docs/anyharness/MOBILE.md)。

电脑已配置配套 APK 时，可在可信的局域网或 HTTPS 服务地址后加上 `/anyharness/update` 下载。源码仓库不包含安装包和个人配置。

## 从源码构建与检查

使用 Windows、Bun 1.4.4、Node.js、JDK 17 和 Android SDK 36。在仓库根目录运行以下命令。

```powershell
bun install --frozen-lockfile
bun run verify --fast
bun run verify:anyharness
```

先构建 Android 调试包。只需要手机端时，安装 `android/app/build/outputs/apk/debug/app-debug.apk` 即可。

```powershell
Push-Location android
.\gradlew.bat :app:assembleDebug
Pop-Location
```

需要 Windows 安装包时，保留 APK 和同目录的 `output-metadata.json`，再从仓库根目录运行以下命令。

```powershell
bun run desktop:package
```

安装包生成在 `desktop/dist/AnyHarness-Setup-0.19.0.exe`，包含配套 APK。首次打包可能需要联网下载依赖。

**本机交付会替换 `D:\Tools\AnyHarnessDesktop` 和桌面快捷方式。** 如需在这台电脑上执行完整交付，请先查看 [Windows 交付说明](desktop/README.md)，用 `bun run deliver --dry-run` 核对目标后再执行 `bun run deliver`。

## 开发入口

| 模块 | 负责内容 |
| --- | --- |
| [Desktop](desktop/README.md) | Electron 工作台、托盘、网络和主机管理 |
| [Android](android/README.md) | Compose 页面、配对、消息与更新 |
| [CLI](cli/README.md) | Agent 适配、Runner 与会话生命周期 |
| [Hub](hub/README.md) | REST、SSE、Socket.IO、设备授权与存储 |
| [Shared](shared/src/schemas.ts) | 通信契约和 [跨端一致性样本](shared/fixtures/) |

AnyHarness 基于 HAPI 演进，使用 [AGPL-3.0 许可证](LICENSE)。
