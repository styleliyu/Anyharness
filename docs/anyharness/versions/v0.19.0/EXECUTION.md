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

待执行。

## Stage 4 双端交付

读取[交付要求](PRD.md#release)及[公共规则](DESIGN.md#rl-all)。

### Exit Gate

双端构建和安装，复核真实应用、运行验收、截图、更新文件、文档与本地 Git 状态。

### Handoff Snapshot

待执行。
