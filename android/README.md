# AnyHarness Android

Android 客户端使用 Kotlin 和 Jetpack Compose。应用 ID 为 `run.hapi.companion`，Kotlin 包名前缀为 `app.hapi.companion`。排查安装问题看[配对与升级](#配对与升级)，查入口看[手机操作](#手机操作)，修改代码后按[构建与测试](#构建与测试)验证。

## 继续开发

从[导航](app/src/main/kotlin/app/hapi/companion/Navigation.kt)定位页面。`app` 负责交互和本机状态，[core:data](core/data/src/main/kotlin/app/hapi/data/) 负责 REST、SSE、凭据和缓存，[core:protocol](core/protocol/src/main/kotlin/app/hapi/protocol/) 负责协议解析与消息合并。

### 按功能找代码和用例

表中应用测试可在 [JVM 测试](app/src/test/kotlin/app/hapi/companion/)和[设备测试](app/src/androidTest/kotlin/app/hapi/companion/)的同名包下查找。优先用 JVM 测试复现逻辑问题，再用设备测试核对实际交互。

| 功能 | Kotlin 入口 | JVM 测试举例 | 设备测试举例 |
| --- | --- | --- | --- |
| 配对、设置与用量 | [pairing](app/src/main/kotlin/app/hapi/companion/feature/pairing/)、[settings](app/src/main/kotlin/app/hapi/companion/feature/settings/) | `PairingViewModelTest`、`UsageViewModelTest` | `SettingsDisclosureTest` |
| 工作台、跟进与电脑记录 | [home](app/src/main/kotlin/app/hapi/companion/feature/home/)、[sessions](app/src/main/kotlin/app/hapi/companion/feature/sessions/) | `FollowUpStoreTest`、`ComputerActivityTest` | `WindowFollowUpsTest`、`ComputerActivityPaneTest` |
| 快捷新建、目录和草稿 | [newsession](app/src/main/kotlin/app/hapi/companion/feature/newsession/)、[目录选择](app/src/main/kotlin/app/hapi/companion/feature/directorybrowser/)、[本机存储](app/src/main/kotlin/app/hapi/companion/di/) | `QuickLaunchApprovalTest`、`DataStoreChatDraftsTest` | `HomeScreenTest`、`NewSessionDisclosureTest` |
| 对话、查找与工具详情 | [chat](app/src/main/kotlin/app/hapi/companion/feature/chat/)、[工具卡片](app/src/main/kotlin/app/hapi/companion/feature/chat/blocks/) | `TranscriptSearchTest`、`ChatViewModelInteractionTest` | `TranscriptSearchPanelTest`、`QuestionDetailsTest` |
| 审批与通知 | [工作台审批](app/src/main/kotlin/app/hapi/companion/feature/home/WorkbenchApprovals.kt)、[聊天权限](app/src/main/kotlin/app/hapi/companion/feature/chat/permissions/)、[taskwatch](app/src/main/kotlin/app/hapi/companion/feature/taskwatch/) | `WorkbenchApprovalsTest`、`PermissionVerdictTest` | `DshSessionPermissionsTest`、`CompactPermissionTest`、`CapsuleRequestPanelTest` |
| 源码与改动审阅 | [files](app/src/main/kotlin/app/hapi/companion/feature/files/)、[diff](app/src/main/kotlin/app/hapi/companion/feature/diff/) | `FileSourceIndexTest`、`DiffReviewProgressTest` | `FileSourceReaderTest`、`DiffReviewTest` |
| 下载、校验与安装 | [update](app/src/main/kotlin/app/hapi/companion/feature/update/) | `AppUpdatePresentationTest` | `UpdateFileProviderTest` |

跨模块排查时，先找出现偏差的第一层。协议字段看 [FixtureDecodingTest](core/protocol/src/test/kotlin/app/hapi/protocol/wire/FixtureDecodingTest.kt)，HTTP 请求看 [HapiApiTest](core/data/src/test/kotlin/app/hapi/data/api/HapiApiTest.kt)，断线重连看 [GlobalSsePipeTest](core/data/src/test/kotlin/app/hapi/data/sse/GlobalSsePipeTest.kt)，历史分页看 [PaginationFixtureTest](core/data/src/test/kotlin/app/hapi/data/store/PaginationFixtureTest.kt)。

### 跨端约束

- 改消息或接口时，同步核对 [Shared 定义](../shared/src/schemas.ts)、[共享样本](../shared/fixtures/)、[Hub 路由](../hub/src/web/routes/)和 [CLI](../cli/README.md) 的实际收发内容。REST 与 SSE 都要校验归属，更新会话时保留元数据和状态各自的版本顺序。
- 权限选项取自[共享模式](../shared/src/modes.ts)和会话实际能力。DeepSeek Harness 可调整模型与推理强度，助手请求授权时逐次确认。不要把旧模式当作执行限制。审批提交前重新核对连接、目录和请求。
- 切换配对、账号、电脑或工作目录时，核对草稿、跟进和审阅记录各自的归属。日志和截图隐藏令牌、地址、路径与用户内容。改备份范围时一并检查 [Manifest](app/src/main/AndroidManifest.xml)、[旧版规则](app/src/main/res/xml/backup_rules.xml)、[云备份和设备迁移规则](app/src/main/res/xml/data_extraction_rules.xml)。
- 调整长消息展示时保留换行和 Unicode 字素边界。上限见[分页规则](app/src/main/kotlin/app/hapi/companion/feature/chat/TextPaging.kt)，复制、导出和临时文件清理见[完整内容操作](app/src/main/kotlin/app/hapi/companion/ui/components/FullTextAction.kt)。颜色和字号集中在[主题](app/src/main/kotlin/app/hapi/companion/ui/theme/)。

## 构建与测试

[应用构建配置](app/build.gradle.kts)要求 JDK 17 和 Android SDK 36，最低运行版本为 API 26。设置 `ANDROID_HOME` 或在未跟踪的 `android/local.properties` 中设置 `sdk.dir`。以下 PowerShell 命令均从仓库根目录运行，使用仓库内的 Gradle Wrapper。

### 按改动选择验证范围

只改应用逻辑时，先运行相关 JVM 测试。下例检查本机跟进存储。改完界面还要在[指定的测试模拟器](#指定一台测试模拟器)上复跑相应设备测试。

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest --tests 'app.hapi.companion.feature.home.FollowUpStoreTest'
```

跨模块改动时跑三组 JVM 测试，打包时另跑 `assembleDebug`。涉及 Shared 契约或样本时，从仓库根目录再跑 `bun run test:shared` 和改动涉及的 `bun run test:hub` 或 `bun run test:cli`。改备份策略时运行 `bun test ./scripts/verify-android-backup.test.ts`。

```powershell
.\android\gradlew.bat -p android :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest
.\android\gradlew.bat -p android :app:assembleDebug
```

安装文件是 `android/app/build/outputs/apk/debug/app-debug.apk`。`androidTest` APK 仅供测试运行器使用。

### 指定一台测试模拟器

将 SDK 的 `platform-tools` 加入 `PATH`。用 `adb devices -l` 找到状态为 `device` 的专用模拟器，将示例序列号换成实际值。

```powershell
$serial = 'emulator-5572'
adb -s $serial emu avd name
adb -s $serial shell getprop sys.boot_completed
```

确认名称查询的第一行是目标 AVD、第二行是 `OK`，启动状态为 `1`。替换下例的 AVD 名称后，构建两个 APK，再安装并运行指定的 DeepSeek Harness 审批测试。

```powershell
$avd = 'AnyHarness_Test'
.\android\gradlew.bat -p android :app:assembleDebug :app:assembleDebugAndroidTest
if ($LASTEXITCODE -ne 0) { throw '构建失败，请先修复后再安装' }
bun run --silent verify:emulator --serial $serial --avd $avd --install --class 'app.hapi.companion.feature.chat.DshSessionPermissionsTest,app.hapi.companion.feature.chat.CompactPermissionTest'
```

- [验证脚本](../scripts/verify-emulator.ts)在安装每个包和启动测试前重新核对实例。`--install` 使用 `--no-streaming -r` 覆盖安装，每个包限时 10 分钟。测试可能改写数据，两个包均已是当前构建时可省略 `--install`。
- `--class` 接受完整类名、逗号分隔的类名或带引号的 `类名#方法名`。省略该参数会跑全套设备测试。验证更新文件授权时可指定 `app.hapi.companion.feature.update.UpdateFileProviderTest`。
- 设备测试限时 60 分钟，只有明确报告 `OK` 且用例数为正、计数一致时才算通过。零项时核对类名、方法名和已安装的两个 APK。出现失败、崩溃或超时，先确认目标模拟器恢复响应，再用首个失败用例或小组复跑。脚本隐藏原始断言，最近退出原因可能来自较早的运行。

## 配对与升级

电脑「连接与设备」启动服务。首次安装或旧版无法连接时，从电脑「设置」获取安装二维码。手机安装后扫描配对二维码授权访问。已配对时，在手机「设置 → 手机应用更新」检查配套版本。详见[安装、更新和换机](../docs/anyharness/versions/v0.20.0/guides/connection.md)。

- [下载页](../hub/src/web/updatePage.ts)与[更新清单](../hub/src/web/routes/updates.ts)独立于配对。首次安装先核实电脑和下载地址。浏览器中断后可按浏览器提示尝试续传，应用内需重新检查并下载。
- [应用内更新](app/src/main/kotlin/app/hapi/companion/feature/update/AppUpdatePanel.kt)拒绝降级。版本编号相同时，只有成功取得当前 APK 的 SHA-256 且与电脑清单不同，才提供同版本修复。应用核对文件大小、SHA-256、包名、版本编号和签名，再通过[独立文件提供程序](app/src/main/kotlin/app/hapi/companion/feature/update/UpdateFileProvider.kt)交给系统安装。
- **签名冲突时保留原应用**，确认[签名配置](#签名)后使用同签名包覆盖安装。应用已关闭系统备份并排除本机数据迁移。换机前先另存草稿和跟进备注，再到新手机重新配对。

## 手机操作

- **工作台与跟进**　点顶部电脑名称切换目标，按状态、助手和未读筛选。在窗口菜单或审批行书签点「稍后跟进」，再到「任务 → 待跟进 → 本机查找」按标题或备注查找。跟进中的窗口受[批量清理保护](../docs/anyharness/MOBILE.md#清理范围)。
- **新建与草稿**　「新任务」或聊天「＋」菜单可打开[常用指令](../docs/anyharness/MOBILE.md#复用带参数的指令)，插入后由用户确认发送。点聊天标题切换窗口。若草稿保存失败，先点「重试保存」，成功前新输入仅在当前进程暂存。
- **对话与工具**　搜索范围是已加载的消息。点工具或工具组查看输入和结果，点「最新工具」跳到新内容。详情与聊天共用 SSE 订阅，打开详情时暂停跟随新消息和加载早期历史。点文件引用可[定位源码和审阅改动](../docs/anyharness/MOBILE.md#从对话定位到一行代码)。
- **审批与提问**　工作台点「核对」查看电脑、实际目录和命令。聊天点「查看完整输入」核对参数。提问草稿在聊天、详情和灵动岛之间共用，失效请求只读。结果不明时先查原窗口，避免重复提交。参见[审批和隐私边界](../docs/anyharness/versions/v0.20.0/guides/privacy.md)。
- **计划与模型**　Codex 的「执行计划」提交当前提案，「继续规划」保留草稿并等待手动发送。历史提案只读。模型、推理强度和审批选项随当前助手而变化，统计口径见[模型和用量](../docs/anyharness/MOBILE.md#怎样核对模型和用量)。
- **动态与回顾**　「本机记录」只显示手机观测到的变化。「电脑记录」可切换近 24 小时或近 7 天，查看[执行与等待时长](../docs/anyharness/MOBILE.md#怎样读执行时长)。「交接摘要」默认隐藏标题，核对后再复制。

## 签名

本地交付使用调试包。正式签名可通过用户 Gradle 属性、环境变量或本机 `local.properties` 配置。密钥库和密码不要放入仓库。

| Gradle 属性 | 环境变量 |
| --- | --- |
| `hapiUploadKeystore` | `HAPI_UPLOAD_KEYSTORE` |
| `hapiUploadKeystorePassword` | `HAPI_UPLOAD_KEYSTORE_PASSWORD` |
| `hapiUploadKeyAlias` | `HAPI_UPLOAD_KEY_ALIAS` |
| `hapiUploadKeyPassword` | `HAPI_UPLOAD_KEY_PASSWORD` |
