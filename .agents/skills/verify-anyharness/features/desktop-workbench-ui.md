# Desktop 工作目录导航

交付清理后运行 `bun run verify:anyharness --only desktop-workbench-ui`。脚本将 Electron 运行时复制到临时目录，以隔离的 `ANYHARNESS_DESKTOP_HOME` 启动本仓库的 Desktop，DevTools 只监听回环地址。

通过 CDP 在真实 workbench 页面读取四个主导航按钮，点击「工作目录」并核对按钮和页面的激活态。退出时按本次启动的 PID 回收 Electron 进程树。验证日志应包含本场景和 cleanup 的通过记录。
