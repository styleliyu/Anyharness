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

待执行。

## Stage 3 从连接到审批

读取 [连接与审批](PRD.md#trust)、[连接反馈](DESIGN.md#feedback)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证首次使用、连接切换、请求详情和重复点击、搜索清空。隔离环境中用真实界面走查，记录无法模拟的部分。

### Handoff Snapshot

待执行。

## Stage 4 窗口切换与动态

读取 [会话内操作](PRD.md#activity)、[切换面板](DESIGN.md#switcher)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

验证按目录、未读、搜索切换窗口，检查导航返回、草稿与文件入口。复核真实手机布局。

### Handoff Snapshot

待执行。

## Stage 5 双端验收

读取 [交付范围](PRD.md#release)、[公共规则](DESIGN.md#rl-all)。

### Exit Gate

对齐版本，运行完整构建、本地交付与隔离运行验收。复核截图、安装及 OTA 文件、链接、差异和 Git 状态。

### Handoff Snapshot

待执行。
