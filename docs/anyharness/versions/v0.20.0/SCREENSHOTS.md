# AnyHarness 0.20.0 界面实拍

[手机上手](../../MOBILE.md) · [分享屏幕前](guides/privacy.md) · [验收范围和安装位置](EXECUTION.md#stage-2-双端交付)

## 给手机安装配套版本

手机浏览器打开可信电脑地址下的 `/anyharness/update`。先确认来源和版本，再下载。页面底部可以展开校验信息。电脑还没准备好安装包时，按提示处理后点「重新检查」。

| 可下载安装包 | 电脑还没准备好 |
| --- | --- |
| <img src="screenshots/update.png" width="295" alt="手机浏览器显示配套版本、下载按钮、更新内容和覆盖安装说明"> | <img src="screenshots/update-missing.png" width="295" alt="深色模式下提示检查电脑设置，提供重新检查按钮"> |

以上两张图来自 Chrome 390 × 844 视口，安装页使用本地测试清单。版本大小与校验值以电脑实际提供的文件为准。

## Windows 任务与回顾

以下四张图为 Windows 桌面端深色界面实拍。截图时本机服务已停止，窗口、请求和时长均为示例数据。点图可查看原图。

在「工作目录 → 任务」按 `Ctrl+F` 筛选。图中「待处理 1」指一个窗口，里面的 6 项审批需在手机上核对。详情里的「筛选」只用来查找相同的会话记录，不会更改权限。

| 任务总览 | 计划发送与任务详情 |
| --- | --- |
| [<img src="screenshots/tasks-dark.png" width="420" alt="四个窗口按状态分组，一个待处理、一个运行中、两个历史窗口">](screenshots/tasks-dark.png) | [<img src="screenshots/task-details-dark.png" width="420" alt="两个窗口按下次发送时间排列，展开的详情显示模型、推理程度和筛选按钮">](screenshots/task-details-dark.png) |

按 `Ctrl+K` 打开[快速查找](guides/windows-tasks.md)，用 `↑`、`↓` 选择，按 `Enter` 打开，按 `Esc` 关闭。在[执行回顾](guides/activity.md)中点轮次数，可逐轮查看执行和等待时长。

| 快速查找 | 近 7 天的执行回顾 |
| --- | --- |
| [<img src="screenshots/quick-find-dark.png" width="420" alt="快速查找同时列出窗口和页面，当前选中待核对的检查配对窗口">](screenshots/quick-find-dark.png) | [<img src="screenshots/activity-review-dark.png" width="420" alt="两个窗口共执行三轮，累计执行六秒、等待四秒，第一行展开了两轮记录">](screenshots/activity-review-dark.png) |
