# 验证与本机交付

在仓库根目录运行以下命令。只改文档时用 `bun run docs:check`，默认离线核对当前版本和常用文档的站内链接、图片与 Markdown 锚点，跳过历史版本，不修改文件。

## 按改动选择验证

| 命令 | 检查内容与影响 |
| --- | --- |
| [`bun run verify --fast`](verify-repo.ts) | 检查仓库约定、版本、样本和 TypeScript 类型。适合开发中运行，跳过完整测试和桌面启动。 |
| [`bun run verify`](verify-repo.ts) | 默认执行完整检查，包含脚本和各包测试、隔离的隐藏 Electron 启动。加 `--android` 会再运行 Android 协议测试。 |
| [`bun run verify:anyharness`](verify-anyharness.ts) | 在独立临时目录启动本地 Hub 和隐藏的 Electron，验证授权、会话、工作台和 Android 契约。结束后清理临时数据，Gradle 构建产物和测试报告会保留。 |
| [`bun run verify:emulator`](verify-emulator.ts) | 按[指定模拟器的操作步骤](../android/README.md#指定一台测试模拟器)传入序列号和 AVD 名称。仅用于已启动的专用模拟器。测试可能改写应用数据，安装选项会覆盖调试包和测试包。 |

[工作台入口](verify-workbench.cjs)和 [Android 测试报告读取器](android-test-results.ts)由运行时验证脚本调用。涉及 Android 界面、数据或备份规则时，按[改动范围](../android/README.md#按改动选择验证范围)补跑对应测试。

## 交付顺序

1. 先用 [`bun run deliver --dry-run`](deliver-local.ts) 只读预览版本、磁盘和安装目标。同版本刷新用 `bun run deliver:hot --dry-run`。
2. 按 [Windows 本地交付手册](../desktop/README.md#本地交付)收尾运行中的任务，退出桌面程序。选 `bun run deliver` 完整打包，或用 `bun run deliver:hot` 刷新已安装的同版本。两者都会运行完整检查和 Android 协议测试、构建调试 APK、替换本机安装并更新快捷方式。热更新不会重建 Windows 安装包。
3. 完整交付后用 [`bun run verify:delivery`](verify-delivery.ts) 只读核对安装、归档以及构建、归档、内置更新三份 APK 的一致性。它不会运行安装器。再用 `bun run verify:anyharness` 验证运行行为。手机端见[配对与升级](../android/README.md#配对与升级)。
