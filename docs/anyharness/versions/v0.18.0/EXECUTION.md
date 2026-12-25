# v0.18.0 双端任务工作台

基线 `e6efd17d`。按下列顺序执行。后续版本见 [路线图](../../ROADMAP.md)。

## Stage 1 找回任务

读取 [任务分组](PRD.md#work)、[工作台](DESIGN.md#board)、[公共规则](DESIGN.md#rl-all)。隔离设备验收时复现配对链接被旧页面消费，提前处理 [首次连接](PRD.md#trust)。

### Exit Gate

双端验证待处理、运行中、历史互斥，失联请求不丢失，定时及后台工作不被当成空窗口或可清理项。Windows 验收目录与任务视图切换、定位、搜索和主题。Android 验收筛选、进度及恢复入口。

### Handoff Snapshot

双端四状态视图、请求保护和进度已实现。电脑在「工作目录 → 任务」聚合，点项目名回到原目录。手机在工作台和目录共用进度。修复导航在配对页重复建栈导致的确认卡消失。

| 命令 | 退出码与证据 |
| --- | --- |
| `bun test desktop/src/ui/logic.test.js desktop/src/workspace-consistency.test.cjs` | 1 → 0，先复现四项不符，修复后 9 项通过 |
| `bun run desktop:test` | 1 → 0，改为已有按钮式折叠后 63 项通过 |
| `bun run verify:anyharness --only desktop-workbench-ui` | 0，隔离 Electron 验证分组、定位、检索、主题和清理 |
| Android 下 `./gradlew.bat --no-configuration-cache :app:testDebugUnitTest --tests "*Stage1UxAndSearchTest" :app:assembleDebug :app:assembleDebugAndroidTest` | 新增测试首次编译 1，缺少历史分类。离线尝试缺三项依赖，联网补全后 0，8 项通过 |
| `./gradlew.bat --no-configuration-cache :app:assembleDebug` 和 `adb -s emulator-5586 install -r` | 0。API 35 只读模拟器冷、热启动均出现配对确认，使用隔离 Hub 的一次性配对链接成功。模拟 6 个窗口，1 待处理、1 运行、4 历史，待办 2/4，历史筛选显示 4 个 |

未进行真机扫码与真实 Agent 操作。下一步处理同目录新建与快速入口。

## Stage 2 发起任务

读取 [发起任务](PRD.md#launch)、[创建与接续](DESIGN.md#compose)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

测试切换电脑与目录、空项目、同目录开新任务、可用 Agent、首条指令不确定结果和明确拒绝时的重试。验证操作不会静默改发给别的窗口。

### Handoff Snapshot

按主机、机器 ID、目录和 Agent 隔离快捷草稿。新增同目录独立任务、空项目和自定义 Agent 入口。已建窗口的首条消息失败后保留原 ID，进入核对状态。只对明确的两种 409 启动拒绝重试。

- `./gradlew.bat --no-configuration-cache :app:testDebugUnitTest --tests "*QuickLaunchTest" :app:assembleDebug` 首次退出 1，缺少新选择逻辑。补齐实现并修正面板高度后退出 0，5 项通过。
- API 35 模拟器 `adb install -r`、`am force-stop`、`am start` 均退出 0。插入快捷指令、切换目录、切回、弹出软键盘和强停重启后，观察到指令隔离、输入框与底栏可见、草稿恢复。没有向真实 Agent 发送消息。
- 仅写入应用私有本机偏好，未实现跨设备同步。下一步处理审批反馈与主机切换。

## Stage 3 从连接到审批

读取 [连接与审批](PRD.md#trust)、[连接反馈](DESIGN.md#feedback)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证首次使用、连接切换、请求详情和重复点击、搜索清空。隔离环境中用真实界面走查，记录无法模拟的部分。

### Handoff Snapshot

主机按钮接入配对、设置和切换菜单，切换期间阻止错用旧 Hub。手动配对遮蔽令牌，修改目标时清掉旧凭据。审批详情按可见窗口加载，提交前复查请求 ID、完整参数、版本和主机连接。结果未知时不自动重试。检索切换清理旧结果。

- `./gradlew.bat --no-configuration-cache :app:testDebugUnitTest --tests "*WorkbenchTrustTest" --tests "*Stage1UxAndSearchTest" :app:assembleDebug` 先退出 1，缺少校验逻辑。修复后退出 0，共 11 项通过，覆盖重复点击、预览截断、版本变化和搜索合并。
- `adb -s emulator-5586 install -r`、`input tap` 和 `uiautomator dump` 退出 0。已在隔离 Hub 中打开主机菜单和审批详情，核对示例命令、目录与打回入口。真实手机、第二台配对电脑和真实 Agent 未验证。下一步做会话内切换与动态。

## Stage 4 窗口切换与动态

读取 [会话内操作](PRD.md#activity)、[切换面板](DESIGN.md#switcher)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证按目录、未读、搜索切换窗口，检查导航返回、草稿与文件入口。复核真实手机布局。

### Handoff Snapshot

本地功能通过。手机增加「动态」页与聊天标题切换面板。可按最后更新查看未读、标记稍后跟进，或从原窗口直接看文件、改动、任务结果和同目录新建。电脑任务卡将后台和定时两类信息分开显示。

- Android 下 `./gradlew.bat --no-configuration-cache :core:data:testDebugUnitTest --tests "*LastSeenStoreTest" :app:testDebugUnitTest --tests "*SessionNavigatorTest" :app:assembleDebug`。两组新测试分别先编译失败（1），实现后合跑退出 0，共 9 项。覆盖版本、持久化、目录身份、搜索和排序。
- `bun test hub/src/web/routes/sessionReadState.test.ts desktop/src/ui/logic.test.js desktop/src/workspace-consistency.test.cjs` 退出 0，10 项通过。
- `adb -s emulator-5586 install -r`、`input`、`uiautomator dump`、`screencap` 退出 0。API 35 模拟器上按同目录和 Codex 组合筛选，往返两次草稿仍在，一次返回到首页。打开文件和结果面板，模拟 Agent 无 Git 数据。两个窗口标未读后只将 Atlas 搜索结果标已读，另一个仍在。检查正常与 130% 字号。
- 未连接实体手机，真机布局复核仍待做。继续本地双端交付，保留真机验收项。

## Stage 5 双端验收

读取 [交付范围](PRD.md#release)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

对齐版本，运行完整构建、本地交付与隔离运行验收。复核截图、安装及 OTA 文件、链接、差异和 Git 状态。

### Handoff Snapshot

0.18.0（Android 19）已完成本地交付。桌面程序为 `D:\Tools\AnyHarnessDesktop\AnyHarness.exe`，桌面快捷方式目标已核对。该次交付的安装包与 APK 保留在 `D:\Tools\AnyHarnessDesktop-Delivery\v0.18.0\`。构建输出 `android/app/build/outputs/apk/debug/app-debug.apk` 和 `D:\Tools\AnyHarnessDesktop\resources\updates\android.apk` 会随下次交付更新。

| 命令或检查 | 退出码与结果 |
| --- | --- |
| `bun run deliver --dry-run` | 0，目标为本机已安装目录 |
| `bun run deliver` | 1 → 0。首次 16/17，HostSupervisor 单测把模拟 PID 交给系统停止程序，超时 5 秒。改为注入模拟停止函数并断言子进程退出。单跑 `bun run desktop:test` 63 项全过，完整重跑 17/17。icacls 设置标签被拒，脚本复查目录和两个程序的有效完整性均为 Medium 后切换成功 |
| `bun run verify:anyharness` | 0，hub-auth-and-security、hub-sse-and-sessions、desktop-workbench-ui、android-protocol-conformance、cleanup 均 PASS |
| 安装版 `AnyHarness.exe --hidden-test` 和 `hapi.exe hub --no-relay` | 隔离目录中桌面启动退出 0，回环检查页面、清单与 APK 下载均为 200。外部校验脚本初次因 ArrayBuffer 类型退出 1，改用 Uint8Array 后退出 0。下载、归档、OTA 和构建四份一致，20,428,284 字节，SHA-256 为 `fcdb7ab28fba116cfaa67f38c18312d61696d16e9c494ee280e3b76790f9c43b` |
| `adb -s emulator-5586 install -r`、`dumpsys package` | 0，0.18.0 / 19。保留配对，在 API 35 检查[双端实拍](SCREENSHOTS.md)中的操作入口 |
| `bun run verify --fast`、Python 本地文档链接检查、`git -c core.whitespace=cr-at-eol diff --cached --check` | 0，10/10、文档链接通过、按仓库已有 CRLF 格式检查差异 |

补测了两个回环 Hub 的切换。新版代码在版本号对齐前的模拟器上，从聊天点同目录新建，选 Codex 后连续点两次创建并发送。模拟执行端接管预分配窗口，只收到一次新建，两次读取新窗口都只有一条首发消息。

限制为 Windows 本地未签名安装包和 Android 调试包。未验证实体手机、跨网 HTTPS、真实模型、真实 Git 文件读取及审批执行。未发布到远端。未签收，暂不打标签或转只读。

下一步检查工作目录变化时的审批失效，并使聊天和新任务都可选用目录与全局常用指令。
