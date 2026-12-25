# AnyHarness 0.19.0 界面实拍

手机截图来自 Android 15 模拟器和隔离 Hub 上的测试数据。聊天审批的三版高度对照使用同一台模拟器，浅色审批和升级在独立模拟器复核。桌面截图来自隔离的 Electron 验收窗口。运行命令、安装位置和覆盖范围见[本地验收](EXECUTION.md#stage-4-双端交付)。

## 聊天里的审批

| 调整前 | 首次压缩 | 0.19.0 最终布局 |
| --- | --- | --- |
| <img src="screenshots/approval-chat-before.png" width="242" alt="旧版审批卡包含多行状态和宽按钮"> | <img src="screenshots/approval-chat.png" width="242" alt="首次压缩后命令和两个宽按钮分行排列"> | <img src="screenshots/approval-019.png" width="242" alt="命令和操作左右并排，去掉整块底框"> |

同一条 `git status --short` 在 900 × 1950、365 dpi、系统字号 1.0 的模拟器上，审批区域从 **436 px** 缩至 **239 px**，再缩至 **110 px**。前两张按可见卡片边界测量。新版没有外框，按 Android 返回的控件点击区域测量。允许、中止和更多各占 110 × 110 px，约 48 × 48 dp，彼此不重叠。以上高度不含相邻消息之间的间距。

| 窄屏长命令 | 完整输入 | 附言中止 |
| --- | --- | --- |
| <img src="screenshots/approval-narrow-019.png" width="242" alt="320 dp 宽和 1.5 倍字号下，长命令最多预览两行，操作换到下一行"> | <img src="screenshots/approval-input-019.png" width="242" alt="查看完整命令、工作目录和附加参数"> | <img src="screenshots/approval-note-019.png" width="242" alt="点附言中止后显示输入框、取消和确认中止"> |

短命令在[浅色主题](screenshots/approval-light-019.png)下也能和操作同排。点「查看完整输入」核对命令和附加参数。返回后，聊天画面与进入详情前一致。点一次「允许」，模拟执行端收到一次请求。[处理完成后](screenshots/approval-completed-019.png)，操作行消失，正文和输入栏保留。

点「⋯」展开附言等选项。选择 Codex 的「附言中止」后，需再点「确认中止」才会中止本轮。直接点「中止」会立即提交。

[电脑离线时](screenshots/approval-offline-019.png)，原位显示「审批暂不可用」，仍可点开完整输入。发送附言前会再次核对原窗口和执行目录。提问的选择和备注可在聊天与详情间继续编辑，只有点「提交回答」才会发出。[覆盖安装后的提问](screenshots/question-draft-019.png)保留了在详情页最后选中的「目录」。

## 在工作台核对审批

点标题进入原窗口。点「核对」就地查看电脑、分支、实际目录和参数。点「收起」回到原列表。连接、请求或目标发生变化时需重新核对。

| 调整前 | 0.19.0 默认状态 | 点开核对 |
| --- | --- | --- |
| <img src="screenshots/workbench-before.png" width="242" alt="调整前的工作台，一条审批占多行"> | <img src="screenshots/workbench.png" width="242" alt="调整后同屏显示待办、运行和历史六个窗口"> | <img src="screenshots/review.png" width="242" alt="工作台内展开分支、路径、命令和审批操作"> |

两组样本各有一条 Bash 请求、一个运行中窗口和四个历史窗口。相同屏幕和字号下，默认审批条目由 341 px 缩至 110 px，首屏完整显示的窗口从 3 个增加到 6 个。两张图的命令不同，测量口径与上面的聊天对照相同。

## 插入指令与回看进度

| 目录指令预览 | 本机记录 | 小屏输入栏 |
| --- | --- | --- |
| <img src="screenshots/prompt-review.png" width="242" alt="当前目录下保存的多行指令，支持编辑、删除和插入"> | <img src="screenshots/activity-019.png" width="242" alt="最近动态、未读及按时间排列的请求和运行变化"> | <img src="screenshots/composer-large.png" width="242" alt="运行中输入文字后，模型和审批模式收进同一个菜单"> |

「插入」只改草稿。记录按手机观测时间排列，点记录回到当前可见的窗口。窄屏下可以[只看请求或清除记录](screenshots/activity-large.png)，不会改变会话或未读状态。

## Windows 任务总览

在「工作目录」切换到「任务」，用状态、Agent 和搜索词缩小范围。这里用四个模拟窗口验证分组和进度展示。顶部的服务状态来自关闭了自动启动的验收环境。

<img src="screenshots/tasks-dark.png" width="940" alt="桌面任务视图，按待处理、运行中和历史分组">

## 从 0.18.0 升级

| 发现新版本 | 核对下载包 | 安装后复查 |
| --- | --- | --- |
| <img src="screenshots/upgrade-found.png" width="242" alt="0.18.0 检测到电脑提供的 0.19.0"> | <img src="screenshots/upgrade-checked.png" width="242" alt="核对 SHA-256 指纹及签名后可交给 Android 系统安装"> | <img src="screenshots/upgrade-confirmed.png" width="242" alt="重启后确认已安装 0.19.0，再次检查显示指纹一致，无需更新"> |

从归档的 0.18.0（19）进入「设置」，通过模拟器访问本机已安装的 Hub，点「检查配套版本」和「下载更新」。下载包通过核对后，点「交给系统安装」，在 Android 安装器中确认更新。

前两张图记录首次升级，右图来自修正自动保活后对最终包的复测。重新打开应用后保留原 Hub 地址和设备标识，更新页显示已安装 0.19.0（20），再次检查确认指纹一致、无需更新。这组图仅覆盖模拟器到本机的直连升级。
