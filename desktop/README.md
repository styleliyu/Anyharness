# AnyHarness Windows

Electron 工作台管理本机 Hub、Runner、手机配对和托盘。使用说明见[连接手机](../docs/anyharness/versions/v0.20.0/guides/connection.md)、[配置 Agent](../docs/anyharness/versions/v0.20.0/guides/agent-setup.md)、[查找任务](../docs/anyharness/versions/v0.20.0/guides/windows-tasks.md)和[执行回顾](../docs/anyharness/versions/v0.20.0/guides/activity.md)。

## 继续开发

在仓库根目录运行命令。首次开发先执行 `bun install --frozen-lockfile`。只改一个页面时先跑对应测试。以交接摘要为例，可按改动范围选用以下命令。

```powershell
# 检查预览和按钮操作
bun test ./desktop/src/ui/handoff.test.js
# 涉及文件保存时，核对从预览、IPC 到写入的完整流程
bun test ./desktop/src/ui/handoff.integration.test.js
```

| 要改的部分 | 源码入口 | 相关测试 |
| --- | --- | --- |
| 页面、状态与键盘操作 | [页面骨架](src/ui/index.html) · [样式](src/ui/style.css) · [导航与刷新](src/ui/renderer.js) · [共享状态](src/ui/store.js) · [各页面](src/ui/pages/) | [任务](src/ui/tasks.test.js) · [快速查找](src/ui/quickFind.test.js) · [回顾](src/ui/activity.test.js) |
| 主进程与 IPC | [主进程](src/main/main.cjs) · [托盘](src/main/tray.cjs) · [预加载通道](src/main/preload.cjs) · [调用校验与处理](src/main/ipc.cjs) | [托盘](src/main/tray.test.cjs) · [IPC](src/ipc.test.cjs) |
| 服务与工作目录 | [配置](src/config.cjs) · [生命周期](src/controller.cjs) · [子进程](src/runtime/) · [网络入口](src/network/) · [诊断](src/health/) · [目录授权](src/services/workspace-service.cjs) · [工具发现](src/services/discovery.cjs) | [配置](src/config.test.cjs) · [网络](src/network.test.cjs) · [目录](src/workspace-consistency.test.cjs) · [工具](src/services/discovery.test.cjs) |
| 后端和 Windows 安装包 | [打包配置](package.json) → [构建入口](scripts/prepare.ts) → [编译 hapi.exe](../cli/scripts/build-executable.ts) → [准备 APK 和许可文件](scripts/prepare-resources.ts) → [生成安装器](scripts/package.cjs) | [构建目录](src/build-storage.test.cjs) · [同版本刷新](src/hot-sync.test.cjs) · [本机交付](../scripts/deliver-local.test.ts) |

- 用 `bun run desktop:dev` **手动查看页面**。改主题时一并检查主进程的原生标题栏颜色。
- 用 `bun run desktop:test` **运行桌面测试**。若改动[共享协议](../shared/src/schemas.ts)，还需运行受影响的消费端测试及 Android 协议检查。
- 用 `bun run verify:anyharness --only desktop-workbench-ui` **验证真实窗口**，由[隔离场景](../.agents/skills/verify-anyharness/features/desktop-workbench-ui.md)执行 `*.test.viewport.js`。打包后先等 `cli/dist-exe/bun-windows-x64/hapi.exe` 清理完毕。场景和 `cleanup` 均通过且命令退出码为 0，才算验收通过。

## 数据和权限边界

- 「工作目录 → 目录」的「重新扫描」会对手机开放新发现的目录，已隐藏的目录保持隐藏。关闭「对手机开放」不会删除文件。若上级目录仍开放，也请核对其范围。恢复时在「设置 → 已隐藏的工作目录」先核对完整路径。
- [工作区服务](src/services/workspace-service.cjs)最多复用 30 秒的扫描结果。「重新扫描」跳过这层缓存。[目录发现](src/services/projects.cjs)仍可复用未变化的目录摘要。Codex 和 DeepSeek Harness 的缓存只在内存中保留摘要。读取失败或期间发生变化的文件留到下次重试，见[缓存测试](src/services/projects-cache.test.cjs)。
- [回顾](src/services/activity-review.cjs)按窗口分别计时，执行时长扣除有记录的等待。单次读取限时 10 秒，响应上限 8 MiB，最多 2,000 个窗口、合计 50,000 段轮次和等待。超限时缩短时段。
- [交接预览](src/ui/pages/handoff.js)包含所有匹配页，默认隐藏标题。复制或[保存为 UTF-8 文本](src/services/handoff-file.cjs)前须核对预览。保存使用系统选定的新文件，不覆盖旧文件。摘要超过 32,768 个 UTF-16 代码单元时，请缩小范围或取消包含标题。
- 测试必须使用独立的 `HAPI_HOME` 和 `ANYHARNESS_DESKTOP_HOME`。若已设置 `DB_PATH`，也请确认它指向测试数据库。诊断报告、日志和公开截图不得包含访问令牌、配对码、二维码或私人项目内容。参见[分享屏幕注意事项](../docs/anyharness/versions/v0.20.0/guides/privacy.md)。

## 本地交付

**升级前先备份。** 确认没有需要保留的运行中任务，退出桌面程序并停止 Hub。备份正在使用的整个工作台目录（默认 `%APPDATA%\AnyHarness\workbench`），包括个人配置、配对信息和会话数据库。若单独指定了数据目录或数据库路径，也请一并备份并妥善保管。安装包归档不含个人数据，切换成功后交付脚本会清除旧程序目录 `.previous`。

| 目的 | 从仓库根目录执行 |
| --- | --- |
| 只生成 Windows 安装包 | 先[构建 Android 调试包](../README.md#从源码构建与检查)，保留 APK 和同目录的 `output-metadata.json`，再运行 `bun run desktop:package`。安装器写入 `desktop/dist/`，本机安装保持原样。 |
| 预览目标和可用空间 | `bun run deliver --dry-run` 或 `bun run deliver:hot --dry-run`。只读列出目标、版本、产物路径和上次交付状态，不创建目录或获取交付锁。 |
| 完整交付 | `bun run deliver` 执行检查，生成 Windows 安装包和调试 APK，切换本机安装并更新桌面快捷方式。 |
| 同版本本地刷新 | `bun run deliver:hot` 更新已安装文件，保留现有 Windows 安装包。 |
| 交付后验收 | `bun run verify:anyharness` 在隔离目录验证 Hub、Electron 和 Android。完整交付后再用 `bun run verify:delivery` 只读核对版本、Windows 文件头、安装包摘要和三份 APK 的 SHA-256。 |

[交付脚本](../scripts/deliver-local.ts)的本机目标固定，换电脑时先核对预览结果。

- 主程序位于 `D:\Tools\AnyHarnessDesktop\AnyHarness.exe`，当前用户桌面的 `AnyHarness.lnk` 指向该文件。双端安装包归档在 `D:\Tools\AnyHarnessDesktop-Delivery\v<版本>\`。
- 安装目录下的 `resources/updates/android.apk` 与 `manifest.json` 供局域网和 HTTPS 共用。服务启动后，在相应地址后加 `/anyharness/update` 核对下载。
- 完整交付和热更新会在安装盘创建独立的 `D:\Tools\anyharness-deliver-随机名\`，隔离临时文件、测试 Hub 和桌面数据。结束时清理本次目录及生成的 `desktop/dist`、`desktop/.runtime`、`cli/dist-exe`，保留系统临时目录里的旧安装包。

### 核对交付状态

发现 `.delivery-lock` 时先确认原交付是否仍在运行。若 `.previous` 与当前安装同时存在，正式交付会停止，需核对两份安装。仅有 `.previous` 时会尝试恢复旧安装。预览也会指出待清理的 `.pending` 目录。

自动化用 `bun run --silent verify:delivery --json` 读取单行结果。用 `--root` 选择项目目录，`--target` 选择安装目录，归档位置由安装目录的上级目录和版本号确定。[只读验收](../scripts/verify-delivery.ts)不执行安装器，也无法通过文件头和摘要证明签名或内部内容。

### 系统盘空间有限时

在新的 PowerShell 窗口运行下列命令，先预览安装盘余量，再把临时文件放到工作区外并限制 CLI 测试并发。

```powershell
bun run deliver --dry-run
$buildTemp = [System.IO.Directory]::CreateDirectory('D:\AnyHarnessTemp').FullName
$env:TEMP = $buildTemp
$env:TMP = $buildTemp
$env:TMPDIR = $buildTemp
$env:VITEST_MAX_WORKERS = '2'
```

在同一窗口继续构建。环境变量仅影响本次会话和子进程，关闭窗口后目录仍保留。可沿用已有 Gradle 缓存。磁盘余量只供参考，项目无法限制 Windows 分页文件增长。内存紧张时请错开模拟器、测试和打包。

### 开发缓存与打包空间

[开发启动脚本](scripts/dev.cjs)优先使用 `ELECTRON_CACHE` 指定的工作区外绝对路径。项目在 D 盘、临时目录在 C 盘时默认先用 `D:\Tools\AnyHarnessBuildCache`。若临时目录已迁至非系统盘则优先沿用。首选位置不可写时会尝试其他位置。复用 Electron 前会检查版本和运行文件，保留残缺副本。

单独打包时，脚本会清理本次工作区外的临时目录。需要保留 `win-unpacked` 时，把 `ANYHARNESS_PACKAGE_OUTPUT` 指向工作区外尚不存在的绝对路径，已有目录不会被覆盖。完整交付会自行指定该路径。
