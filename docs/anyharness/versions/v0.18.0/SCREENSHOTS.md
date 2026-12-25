# 0.18.0 任务工作台实拍

Android 使用 API 35 模拟器、隔离 Hub 和模拟 CLI。Windows 使用隔离 Electron 的测试数据。两端的示例数量各自独立，均未连接个人项目。

## 从待处理到继续工作

| 查看优先级与进度 | 核对命令和目录 | 跟进未读窗口 |
| --- | --- | --- |
| <img src="screenshots/workbench-dark.png" width="272" alt="待处理、运行中、历史窗口和进度条"> | <img src="screenshots/approval-dark.png" width="272" alt="命令审批与附言打回"> | <img src="screenshots/activity-dark.png" width="272" alt="当前 2 个窗口未读"> |

## 从原窗口另开任务

| 点聊天标题查找或切换窗口 | 在同一目录选择工具并编辑首条指令 |
| --- | --- |
| <img src="screenshots/switcher-dark.png" width="310" alt="会话内窗口列表"> | <img src="screenshots/compose-dark.png" width="310" alt="同目录新建面板和快捷指令"> |

## 在电脑核对任务

顶部服务状态与侧栏目录数来自本机隔离环境。主区域使用验收脚本注入的四个测试窗口，包含一个断开后还需核对的请求窗口。

![Windows 任务视图](screenshots/tasks-dark.png)

详细操作、测试命令和限制见[验收记录](EXECUTION.md)。
