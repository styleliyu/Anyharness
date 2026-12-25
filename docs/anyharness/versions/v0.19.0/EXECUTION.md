# 0.19.0 手机指令与活动记录

从本地 21b9d5a4 继续，见[版本路线图](../../ROADMAP.md)。上一版安装包保留在本机按版本归档的目录中。

## Stage 1 审批目标

读取[审批范围](PRD.md#review)、[目标校验](DESIGN.md#review)及[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证审批前后的执行目录、主机、版本、请求、归档与在线状态。模拟器检查确认内容及连接变化，禁止在真实用户会话中提交。

### Handoff Snapshot

2026-12-25。工作台列表只显示摘要。核对和提交分别向当前 Hub 读取主机与会话，检查命名空间、机器、会话路径、工作树、版本、请求内容和全局连接。提交前读取失败可以重试，写入后结果不明仍防止重复提交。

- 在 `android/` 运行 `.\gradlew.bat :core:data:testDebugUnitTest --tests '*SseEngineTest' :app:testDebugUnitTest --tests '*WorkbenchTrustTest' :app:assembleDebug`，退出 0。SSE 27 项、工作台 9 项通过。
- `adb -s emulator-5586 install -r android/app/build/outputs/apk/debug/app-debug.apk` 退出 0。在 API 35 只读模拟器和独立回环 Hub 上运行 `bun run fixture.ts` 与 `python check.py`。确认[原始参数和工作树](screenshots/approval.png)，切回项目根目录、换请求、收到离线事件时均关闭旧面板。重连只恢复核对入口。
- 首次冷启动等待超时，界面加载后复测通过。主机断开 3 秒时仍在线，Hub 按 45 秒心跳超时判定离线。离线提示也包含“核对请求”，最终按完整按钮文字检查。日志和驱动保存在本机 `D:/Tools/AnyHarnessAcceptance/v019-my2vwmto/`。
- `python check.py` 最终复测退出 0。重新核对后点一次允许，模拟 Agent 仅收到一次审批，撤回后新请求可以再次核对。未操作真实会话。最后一次详情读取与提交为两次 REST 调用，未改变服务端协议。下一步为常用指令。

## Stage 2 常用指令

读取[复用指令](PRD.md#prompts)、[指令库](DESIGN.md#prompts)及[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证全局和项目独立、持久化、增删改、冲突处理、现有草稿完整性、切换窗口和主机；确认两处入口都不自动发送。

### Handoff Snapshot

2026-12-25。聊天「＋」与新任务共用本机指令库，按光标插入多行内容。全局短语保留原 JSON 列表，目录指令按 Hub、账号、机器与实际路径隔离。写入时核对原值，延迟恢复的草稿先还原引用、附件与选区。

- 按使用反馈收紧[工作台](screenshots/workbench-dark.png)和新建面板，审批改为[卡片内展开](screenshots/inline-approval.png)。一次只展开一条，附言按需显示，长参数可滚动，打回后单独核对附言目标。Stage 1 的弹窗图保留作调整前对照。
- 在 `android/` 运行 `.\gradlew.bat :app:testDebugUnitTest --tests '*QuickPromptPrefsTest' --tests '*PromptInsertionTest' --tests '*ChatViewModelInteractionTest' --tests '*WorkbenchTrustTest' --tests '*Stage1UxAndSearchTest' :app:assembleDebug --max-workers=2`，退出 0，合计 100 项通过。覆盖全局格式、损坏保护、并发修改、目录隔离、恢复中切窗、选区与附件保留及零自动发送。
- 在同一隔离模拟器用 `adb -s emulator-5586 install -r` 更新测试包并运行 `python check.py`。在 AnyHarness 目录保存多行指令，两处均只插入输入框。Notes 目录中不可见，切回和重启后草稿仍在。
- `bun run second.ts` 使用独立数据目录。切到第二个 Hub 的同路径窗口后，原目录指令和草稿不可见，全局短语仍在。[多参数审批](screenshots/review-params.png)显示完整命令和其余参数，14 行命令出现滚动提示。上述界面检查 `python check.py` 退出 0。
- 320 dp 宽、1.5 倍字号下审批操作完整。底栏工作台标签换行，极窄时缩短为「首页」。模拟器批量输入英文曾缺字，插入前已可见。逐键输入 `original` 再插入「继续」结果完整。未在实体手机验证输入法。下一步为本机活动记录。

## Stage 3 活动记录

读取[活动回看](PRD.md#events)、[本机记录](DESIGN.md#events)及[公共规则](DESIGN.md#rl-all)。

### Exit Gate

从真实状态变化构造简短的时间线，验证初始快照、重复事件、掉线、归档、隔离和存储上限。在手机确认从记录回到正确的窗口。

### Handoff Snapshot

本机记录由当前主机连接采集。首次连接、重连、核对失败或窗口失活都从下一份有效快照重新开始。缓存和回放只触发核对，120 毫秒窗口内复用新发起的成功查询，旧响应不会回灌列表。账号、连接周期和窗口身份均需匹配。每个 Hub 和账号保留最近 200 条，仅存窗口 ID、事件类型与观测时间。搜索、只看请求和清除均独立于已读操作。

同时收紧工作台筛选、聊天审批和草稿恢复。审批提交、网络请求和展示分开，长参数提示保留位置。指令编辑在目录短暂失配时暂停，输入恢复失败时禁止部分覆盖。无法读取磁盘期间的新输入只能在进程内暂存，强制结束前需恢复并保存。手机未观测到的短暂变化可能跳过。

- Android 在 `android/` 执行 `.\gradlew.bat :core:protocol:test :core:data:testDebugUnitTest --max-workers=2`，退出 0。协议 412 项、数据 224 项通过。另以延迟写入测试覆盖同地址重配、主机切换中断及重新加载。
- 执行 `.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug --max-workers=2`，退出 0。首次完整回归的应用 684 项通过，三模块共 1,320 项，无跳过。早期定向测试曾退出 1，分享重试时读到空输入。把恢复时机移到窗口初始化之后，保留原断言，147 项定向测试通过。补测附言时另有测试泛型推断错误，明确断言类型后全量通过。保留原测试中的过时 API 和协程注解告警。
- 在隔离的 `emulator-5586` 与两个本地 Hub 上执行 `adb install -r` 及外部 `check.py`。模拟 CLI 通过真实 Hub 更新状态，初次载入为零条，停止、重复停止、启动、请求结束与新审批合计四条。筛选请求及搜索 Codex 各两条。点击审批记录打开对应窗口和完整参数，返回后保留筛选。另一台电脑单独两条，关闭应用期间的变化没有补录。筛选为空时仍按全部两条确认清除，取消保留，确认后另一台四条不变。
- 同一 900 × 1950 画面、同一条短命令的聊天审批卡高度从 436 px 调至 239 px。见[原卡片](screenshots/approval-chat-before.png)、[紧凑审批](screenshots/approval-chat.png)、[单行筛选](screenshots/workbench-filters.png)、[本机记录](screenshots/activity-history.png)。仅为模拟器样本，不代表所有字号或设备。
- 模拟器回归还覆盖了筛选 Agent、切换近 24 小时和全部时间、审批原位展开、长命令滚动与详情入口。参数滚至底部后提示换行高度不变，卡片内标题和操作文字的纵向间距均为 690 px。
- 首次跨主机重启检查退出 1。检查隔离环境的当前主机选择，发现界面卸载可能中断偏好写入。注册表改为先落盘再发布，切换和退出操作由导航层持有。
- 调整后使用同一隔离设备从「设计电脑」切到「测试电脑 19」。检查保存的地址端口为 52981，执行 `adb shell am force-stop` 后重启仍为第一台，本机记录零条。再次覆盖安装并切到第二台，端口为 52983。以上脚本退出 0。
- 切换与配对同时核对地址和本次配对版本。相同地址重配无需重写列表。凭据和主机列表分别保存，写入异常时尝试还原凭据。强制终止或还原写入也失败时，可能需要重新配对。会话、机器、窗口和图片缓存按主机与账号分目录。保留旧的无账号缓存，不再读取。主机连接初始化时若身份未知，本次只用内存。
- 追加 17 项回归，覆盖草稿写入失败和取消、自动重试、预发送定时选项、输入栏发送条件、权限展示、缓存归属及配对异常。最终在 `android/` 执行 `.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :core:protocol:test :core:data:testDebugUnitTest --max-workers=2 --continue`，退出 0。应用 698 项、协议 412 项、数据 227 项共 1,337 项通过，零跳过。
- 在系统深色下测试应用内深色和[浅色](screenshots/approval-light.png)。模拟器设为 320 dp 宽、1.5 倍字号，核对了[动态筛选](screenshots/activity-large.png)、[聊天审批](screenshots/approval-large.png)和[运行中的输入栏](screenshots/composer-large.png)。从记录进入聊天、打开附言后只能取消或确认中止，取消后返回原列表。模型和权限选择在空间不足时共用调节按钮，其余操作保持可见。
- 首次检查模型与权限菜单时，脚本在「只读」断言退出 1，界面显示「仅阅读」。合并各入口的中文名称，保持许可枚举、能力判断和二次确认不变。再次覆盖安装后，聊天还原运行中的测试草稿，打开调节菜单能看到完整模型及当前权限，选择「跳过审批」后取消，仍为「按需审批」且输入未变。复测脚本退出 0，未更改权限。
- 测试使用开发 APK 和模拟器，未接入真实账号、CLI 提供商或实体手机。系统与应用选择的主题不同时，启动初期先跟随系统，设置加载后再切换。
- `python "$testDir/links.py"` 核对本版和变更文档的本地链接及锚点，`git -c core.whitespace=cr-at-eol diff --check` 核对空白，均退出 0。

## Stage 4 双端交付

读取[交付要求](PRD.md#release)及[公共规则](DESIGN.md#rl-all)。

### Exit Gate

双端构建和安装，复核真实应用、运行验收、截图、更新文件、文档与本地 Git 状态。

### Handoff Snapshot

#### 聊天与工作台

- 聊天审批已改为行内显示。短命令和操作同排，长输入可展开看命令、目录和其他参数。预览和详情优先使用该请求实际提交的参数。离线可读，操作前复核原连接、主机、会话、工作树、工作目录和请求，拒绝后发附言会再查一次。Codex 的「拒绝」「打回」只拒绝该请求，「中止」结束本轮。提问草稿在聊天、详情和灵动岛共用，切换电脑前会等待草稿写入本机。
- [界面对照](SCREENSHOTS.md#聊天里的审批)使用 Android 15 API 35 模拟器与隔离测试数据。900 × 1950、365 dpi、字号 1.0 下，相同的 `git status --short` 审批从 436 px 经 239 px 缩至 110 px。前两版按外框计，当前按点击区域计。每项操作占 110 × 110 px（约 48 × 48 dp），间隔 9 px。核对了 320 dp 宽、字号 1.5、浅色、深色、长参数、附言取消、选项跨页面及覆盖安装恢复。工作台同类条目由 341 px 缩至 110 px，首屏完整窗口从 3 个增至 6 个。
- 在 `android/` 执行 `./gradlew.bat --no-daemon :app:testDebugUnitTest :app:assembleDebug :core:protocol:test :core:data:testDebugUnitTest --max-workers=2 --continue :app:assembleDebugAndroidTest --console=plain` 退出 0。应用 730、协议 412、数据 234，共 1,376 项，无失败或跳过。首次布局编译使用了错误作用域的 `maxWidth`，修正后重跑。曾出现既有 `GeneratedMediaTest.kt` 的可空文件告警。
- 下方 11 组界面测试在两台 API 35 模拟器上各通过 56/56，命令均退出 0，重复执行不累计用例。原模拟器分两批通过 14 项和 42 项，分别用时 223.414 秒和 456.502 秒，结束后卸载测试包并保留应用。独立模拟器一次跑完 56 项，用时 48.239 秒。早期遇到异步内容尚未显示、跨线程读取布局和锚点落入列表内边距。测试改为等待标题渲染，在界面线程读取边界，并按实际内边距核对阅读位置。
- `bun run verify --fast` 退出 0，10/10。运行验收首次因等待 Windows 进程退出超时返回 1。改为按进程创建时间识别本次启动的 Electron 及子进程，等待输出流和子进程关闭。`bun test scripts/verify-anyharness.test.ts` 退出 0，5 项测试、17 个断言。对脚本及测试执行 `tsc --noEmit --strict --noImplicitReturns` 退出 0。
- `bun run verify:anyharness` 重跑退出 0，5/5。通过 Hub 授权与命名空间隔离、REST、SSE、CLI 创建及重放、Electron 工作台、Android 协议与数据测试及清理。Hub 和桌面均使用临时配置。
- 在隔离的真实 Hub 上用模拟执行端核对请求。打开完整输入并返回，聊天布局与原画面一致。点一次「允许」只收到一次调用，完成后操作消失。测试电脑断开时可读详情、未发请求，重新连接后由用户再点一次。提问从聊天进入详情修改选项，返回和覆盖安装均保留新选择，未自动提交。

<details>
<summary>复跑工作台、分享、聊天审批与小窗测试</summary>

在仓库根目录运行 PowerShell。只连接一台专用模拟器，使用上一步生成的应用包和测试包。

```powershell
adb -e install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -e install -r -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
$feature = 'app.hapi.companion.feature'
$classes = @(
    "$feature.home.HomeScreenTest", "$feature.home.HomeFilterWindowTest",
    "$feature.share.SharePickerTest", "$feature.home.HomeTopBarTest",
    "$feature.chat.PlanProposalTest", "$feature.chat.ChatTranscriptTest",
    "$feature.chat.CompactPermissionTest", "$feature.chat.QuestionDetailsTest",
    "$feature.chat.CodexPlanActionsTest", "$feature.chat.RequestUserInputUrlTest",
    "$feature.taskwatch.CapsuleRequestPanelTest"
)
adb -e shell am instrument -w -e class ($classes -join ',') run.hapi.companion.test/androidx.test.runner.AndroidJUnitRunner
```

</details>

#### 首屏与自动保活

- 旧包在原模拟器上执行 `adb shell am start -W` 超时。用 `adb logcat -b events` 看到首帧耗时 38.837 秒，系统在等待服务 20,012 毫秒后报告 ANR。当时主线程仍在处理导航界面。按 [Android 服务超时诊断说明](https://developer.android.com/topic/performance/anrs/diagnose-and-fix-anrs#execute-service-timeout)，这段时间可能包含主线程排队等待，不能据此判定服务自身执行了 20 秒。
- 移除首页重复的会话订阅，保留进入工作台后先刷新会话、再刷新机器的流程。有效连接的首帧绘制后才按需请求保活，合并重复请求，授权通知后重新检查需求。切换 Hub 时取消旧连接的监听和闲置计时。
- 覆盖安装后，原模拟器有 6 个缓存窗口，1 个运行中。`am start -W` 虽退出 0 仍显示超时，事件日志记录首帧 41.592 秒。首帧后只启动一次服务，返回应用未复现 ANR，热启动 1.853 秒。原模拟器启动慢的问题仍存在。
- 独立模拟器有 6 个窗口，其中 1 个待审批、1 个运行中。在线冷启动 3 次分别用时 1.545、1.513、1.716 秒，离线读取缓存分别用时 1.502、1.521、1.606 秒。每次在首帧后启动一次服务。另用 `adb shell dumpsys activity services run.hapi.companion` 及事件日志核对，通知授权前没有保活服务，授权后在同一进程启动一次。该次 `am start -W` 记录了系统权限弹窗的 819 毫秒，测量脚本等待应用主界面超时退出 1，未计入冷启动样本。以上只反映两台模拟器当时的状态。

#### 安装与升级

- `bun run deliver` 退出 0，构建前 17/17 检查通过。桌面已安装到 `D:/Tools/AnyHarnessDesktop/AnyHarness.exe`，快捷方式、工作目录、内部版本清单和临时目录清理均已核对。写入显式完整性标签时系统拒绝访问，交付脚本核对了候选目录、桌面程序和后端程序的有效完整性级别均为 Medium。程序文件属性显示 Electron 45.2.3，应用版本以 `resources/runtime/versions.json` 为准。
- 用隔离的安装版 `AnyHarness.exe --hidden-test` 实测 4 个导航入口和 4 个模拟窗口的分组、筛选及进度。首次观察页面时超时，同一命令重跑退出 0。用安装版 `hapi.exe` 在回环地址验证更新页、清单、HEAD、下载与指纹，HTTP 直连及本机测试证书的 HTTPS 反向代理共 5/5，退出 0。
- 保留 `D:/Tools/AnyHarnessDesktop-Delivery/v0.18.0/` 两个文件，指纹与交付前相同。`aapt dump badging` 与 `apksigner verify --print-certs` 退出 0，0.18.0（19）与 0.19.0（20）调试签名一致。修正自动保活后重新执行完整交付，并用最终安装包复测升级。
- 在临时模拟器安装 0.18.0，配对隔离的安装版 Hub，通过「设置」下载更新，核对签名与指纹后交给 Android 系统安装器。用 `adb shell dumpsys package run.hapi.companion` 确认安装来源为 `com.google.android.packageinstaller`，版本为 0.19.0（20）。通过 `adb shell pm path run.hapi.companion` 定位 `base.apk`，`adb shell sha256sum` 与电脑端更新副本比对退出 0。
- 重新打开后保留原 Hub 地址和设备标识，更新页显示「已确认安装更新」。再次检查显示指纹一致、无需更新。测试仅启动 Hub，设置页显示工作电脑离线。本轮复测中，0.18.0 在设置页出现输入超时，模拟器多项系统服务也报无响应，选择等待后完成升级。临时 Hub 和模拟器均已关闭，临时 AVD 已移除。
- `Stage3UxAndUpdateTest` 通过 6/6，包含同版本指纹变化、相同指纹无需更新、拒绝降级与签名不匹配。上述设备升级从 0.18.0 开始，未用系统安装器复测同版本热更。
- Android 调试包 `android/app/build/outputs/apk/debug/app-debug.apk`、已安装的局域网和 HTTPS 更新副本 `D:/Tools/AnyHarnessDesktop/resources/updates/android.apk`、归档 `D:/Tools/AnyHarnessDesktop-Delivery/v0.19.0/app-debug.apk` 用 `fc.exe /B` 两次比较均退出 0。大小 21,965,004 字节，SHA-256 为 `e472d5d1ee535f969691aead7a83ecde00fdecf6695da83545cd16da86a05c11`。
- Windows 本地安装包 `D:/Tools/AnyHarnessDesktop-Delivery/v0.19.0/AnyHarness-Setup-0.19.0.exe` 未签名，SHA-256 为 `d02066f52e46de72519749ecf04eab2a8f77f5ac108bc1de9dcd66295f1a13c6`。
- `git -c core.whitespace=cr-at-eol diff --cached --check origin/main` 退出 0。按 Git 跟踪路径和实际大小写核对 22 份 Markdown 的 223 处本地链接、锚点及图片，退出 0。本版 29 张截图均有引用。提交范围排除本地工作树、安装包和本机配置。

#### 验收范围

- 隔离的 Hub 与 CLI 通道验证了请求送达和状态同步，测试工具由模拟执行端接收。设备使用模拟器。没有覆盖实体手机、真实输入法、生产网络、锁屏通知、系统悬浮窗权限以及 Antigravity、Codex、DeepSeek Harness 的真实任务执行。快速注入文本有两次在进入草稿前丢字符，逐字输入复核通过。
- 正常切换会等待问题草稿落盘。切换时若本机写入与重试都失败，最新编辑可能未保存。本机动态不回填离线事件，极短变化可能合并。发送附言和审批分两次完成，回执不一致时需到原窗口核对。
- 自动审批因策略限制拒绝递归删除约 397 MB 的临时 Electron 副本，文件保留在仓库外的验收目录，未进入安装包。双端安装包仅在本机交付。等待签收后再归档版本文档和打标签。
