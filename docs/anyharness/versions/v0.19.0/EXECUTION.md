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

待执行。
