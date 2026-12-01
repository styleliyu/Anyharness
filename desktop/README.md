# AnyHarness Windows 管理端

当前源码产品版本 **0.3.0**。电脑管理环境、项目、模型服务和设备，手机承担日常任务。统一多模型任务使用 Pi 1.4.0。既有 Codex、Claude、DSH 等会话使用各程序的模型与恢复能力。

## 使用流程

1. 在工作台检查 Hub、Runner、HTTPS、配对、项目范围和默认模型。到「项目」预览导入目录，确认时可同时开放选中的项目目录。
2. 在「模型与服务」添加连接并刷新目录，再把选定模型设为电脑默认。项目或本次任务可覆盖此设置。Pi models.json 导入提供凭据选择，遇到命令和不支持的字段会提示处理。
3. 手机选择项目、设置主/工作模型和可选声明式角色，直接新建或进入任务。主对话可控制整个受管任务，子对话处理该成员的原始输出和审批。
4. 手机连接页使用 2 分钟一次性二维码。新手机取得独立凭据，可以单独撤销；撤销访问不会停止电脑任务。更换旧共享凭据与撤销独立设备分别处理。
5. 手机 APK 入口提供配套版本和下载页；手机设置或配对前也可检查更新。没有配置 APK 时明确不可用。当前构建为本机 debug 签名，覆盖更新须符合包名、签名和版本条件；系统安装由用户确认。

本机服务与 HTTPS 入口分开显示。内置 TCP 中继适用于 UDP 受限环境；也可填写已有 HTTPS 根地址。手填地址会标明尚未验证手机可达性；超过 90 秒没有中继入口时提供日志和处理入口。固定端口和连接身份保存在数据目录，地址实际变化时需重新配对。

关闭窗口收进托盘；退出工作台或停止连接服务会让手机离线，保留任务及历史。恢复原任务需要核对旧进程、原生历史及运行绑定，旧输入保持冻结，不能把重新启动服务当成自动重放许可。

## 数据与支持边界

默认数据目录为 `%APPDATA%\AnyHarness\workbench`。`desktop.json` 保存路径/环境偏好；`connection.json` 保存本机端口；`hub/` 保存数据库、设备记录、秘密和任务历史。移除项目或手机本地连接不等于删除电脑历史或撤销服务端设备。

受管 Pi 的认证存储与成员历史分开管理，任务共用所选模型连接；声明式角色只能收窄工具范围。项目扩展、任意执行插件和 MCP 不会因导入而自动启用。现有 DSH 凭据只通过受保护路径引用，不复制到分发资源。

当前没有 Firebase 配置，FCM 远程推送不可用；App 前台与用户开启关注服务的本地提醒按各自条件运行。真机、后台/胶囊、真实账号与模型效果留第三阶段核对。

## 构建与当前产物

- 开发入口：仓库根目录 `bun run desktop:dev`。构建入口：`bun run desktop:package`，不自动发布。
- 准备固定 Pi 1.4.0 的 node_modules，默认路径 `desktop/.runtime/pi-1.4.0/node_modules`；可通过 `ANYHARNESS_PI_MODULES` 指定同版本安装目录。
- 先在 Android 目录构建 `:app:assembleDebug`，或通过 `ANYHARNESS_ANDROID_APK` 提供带 output-metadata.json 的对应输出。默认 Android 为 versionName 0.3.0 / versionCode 3，包名为 `run.hapi.companion`。
- 运行资源收集脚本 `bun run --cwd desktop prepare:resources` 复制明确的 Node.exe、Pi node_modules、匹配许可证和 APK，绝不复制整个开发 .runtime 私有目录。Node 可由 `HAPI_PI_NODE_PATH` 指定，许可证可由 `ANYHARNESS_NODE_LICENSE` 指定；未提供时从匹配 Node 标签取得许可证。
- 开发暂存资源位于 `desktop/.runtime/distribution`；打包后分别使用 resources/backend、runtime、updates 和 licenses。桌面优先使用随包 Pi/Node，显式选择的运行入口保留。

MIT Pi、Node 和底层 HAPI 的许可各自保留；Pi 的 MIT 许可不改变本项目原有许可。发行安装器和对应源码交付在第三阶段完成。

当前操作顺序见[v0.3.0 测试流程](../docs/anyharness/versions/v0.3.0/TEST-GUIDE.md)。产物和实际验收状态见[版本执行记录](../docs/anyharness/versions/v0.3.0/EXECUTION.md)，旧版本可从[项目文档导航](../docs/anyharness/README.md)查找。
