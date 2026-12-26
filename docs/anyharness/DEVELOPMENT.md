# 继续开发 AnyHarness

从根目录打开项目。先按要改的功能找入口，再看对应模块的测试。当前版本的实测范围、已知限制和安装位置集中在[交付记录](versions/v0.20.0/EXECUTION.md#stage-2-双端交付)。用户操作请查[手机指南](MOBILE.md)和 [Windows 手册](../../desktop/README.md)。

## 从功能找到代码

| 要改的行为 | 从哪里开始 | 联动检查 |
| --- | --- | --- |
| 手机工作台、快捷创建、跟进 | [首页](../../android/app/src/main/kotlin/app/hapi/companion/feature/home/) · [新建](../../android/app/src/main/kotlin/app/hapi/companion/feature/newsession/) | [窗口列表](../../android/app/src/main/kotlin/app/hapi/companion/feature/sessions/SessionListViewModel.kt) · [移动端测试入口](../../android/README.md) |
| 对话、子代理、审批 | [聊天](../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/) · [审批路由](../../hub/src/web/routes/permissions.ts) | [权限选项](../../shared/src/modes.ts) · [连接器](../../cli/src/connectors/) |
| 会话启动、恢复、在线状态 | [会话工厂](../../cli/src/agent/sessionFactory.ts) · [Runner](../../cli/src/runner/) | [生命周期约束](../../cli/README.md#session-lifecycle-invariants) · [服务端会话缓存](../../hub/src/sync/sessionCache.ts) |
| 网络切换、列表状态倒退 | [事件分发](../../hub/src/sse/sseManager.ts) · [手机事件路由](../../android/core/data/src/main/kotlin/app/hapi/data/sse/SyncEventRouter.kt) | [重连测试](../../android/core/data/src/test/kotlin/app/hapi/data/sse/) · [SSE 样本](../../shared/fixtures/sse/) |
| 电脑快速查找、回顾、交接 | [页面](../../desktop/src/ui/pages/) · [主进程 IPC](../../desktop/src/main/ipc.cjs) | [执行区间](../../hub/src/sync/activityService.ts) · [回顾路由](../../hub/src/web/routes/activity.ts) · [保存文本](../../desktop/src/services/handoff-file.cjs) |
| 文件、改名、批注 | [文件查看](../../android/app/src/main/kotlin/app/hapi/companion/feature/files/) · [改动面板](../../android/app/src/main/kotlin/app/hapi/companion/feature/diff/) | [Git 路由](../../hub/src/web/routes/git.ts) · [工作区 RPC](../../hub/src/sync/rpcGateway.ts) · [改名样本](../../shared/fixtures/git/rename.json) |
| 安装包和更新 | [桌面打包](../../desktop/scripts/) · [下载端点](../../hub/src/web/routes/updates.ts) · [手机更新](../../android/app/src/main/kotlin/app/hapi/companion/feature/update/) | [版本声明](../../desktop/package.json) · [Android 版本码](../../android/app/build.gradle.kts) · [交付与验证](../../scripts/README.md) |

## 先在自己的工作区跑通

在 Windows 的 PowerShell 中运行。多工作树共用 Git 历史，各自维护依赖和编译输出。用 `git worktree list` 判断当前目录属于哪个分支。需要另开工作树时，建议放在项目目录旁边，避免父项目搜索、测试或打包重复扫描子项目。

```powershell
git status --short --branch
git worktree list
bun install --frozen-lockfile
bun run verify --fast
bun run docs:check
```

- 使用仓库声明的 Bun 版本。CLI 和 Electron 还需要 Node.js。手机开发需 JDK 17 和 Android SDK，见 [Android 环境](../../android/README.md)。
- 本机磁盘紧张时，先看 `bun run deliver --dry-run` 的输出。需要迁移测试临时目录时，只在当前 PowerShell 设置 `TEMP`、`TMP`、`TMPDIR`，指向有空间的项目外目录。错开模拟器、Gradle 和打包。
- 使用自己的测试数据。真实工作台的数据库、配对信息、日志和带凭据的截图不进 Git。手动调试时隔离 `HAPI_HOME` 与 `ANYHARNESS_DESKTOP_HOME`，检查是否另设了 `DB_PATH`。[运行验收](../../.agents/skills/verify-anyharness/SKILL.md)自带隔离。

## 按改动选检查

| 本次改动 | 先跑 | 继续核对 |
| --- | --- | --- |
| 文案、链接或图片 | `bun run docs:check` | 查看 Markdown 渲染和截图，确认本机地址与标识已收起 |
| Windows 页面 | `bun run desktop:test` | `bun run verify:anyharness --only desktop-workbench-ui` |
| Hub 接口与事件 | `bun run typecheck:hub` 和 `bun run test:hub` | [Hub 手册](../../hub/README.md)中的鉴权、SSE 和会话验收 |
| CLI 与 Runner | `bun run typecheck:cli` | [单文件复现](../../cli/README.md)通过后，Windows 运行 `bun run --cwd cli test:win` |
| Android | 在 `android/` 运行 `.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug` | 交互变更另编译 `:app:assembleDebugAndroidTest`，指定测试模拟器运行 [Compose 测试](../../scripts/README.md) |
| 协议和数据格式 | `bun run test:shared`，再跑受影响的生产方和消费方 | 在 `android/` 运行 `.\gradlew.bat :core:protocol:test :core:data:testDebugUnitTest` |

### 跨端字段怎么改

以会话配置为例，先从 [CLI 元数据](../../cli/src/agent/sessionFactory.ts)追到 [Shared Schema](../../shared/src/schemas.ts) 和 [会话摘要](../../shared/src/sessionSummary.ts)，再看 [Hub 同步](../../hub/src/sync/)、[Android 协议](../../android/core/protocol/)与[数据层](../../android/core/data/)。同时核对列表首次加载、实时补丁和重连后的全量刷新。省略字段与显式清空要分开测，旧事件不能覆盖更新版本。

改过 [shared/fixtures](../../shared/fixtures/README.md) 时，先运行相关测试，确认 Android 消费到新样本。此后可在提交前用 `bun run verify --fast --fixtures-verified` 明确确认。该选项本身不运行样本测试。提交后再用正常检查。

### 交付前

检查 `git diff`、`git diff --cached` 和 `git status`。在[版本记录](README.md#近期版本)中分开写出本机模拟、真实设备和未验证场景。打包、替换本机安装与发布到外部是独立操作，选择命令前先读[脚本用途](../../scripts/README.md)。
