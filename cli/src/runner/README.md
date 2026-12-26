# AnyHarness Runner

Runner 在电脑上启动和跟踪 Agent 进程。日常命令见 [CLI 手册](../../README.md)，修改会话逻辑前先看[会话生命周期约束](../../README.md#session-lifecycle-invariants)。

## 运行方式

Windows 桌面端通过 `hapi host` 在同一进程托管 Hub 与 Runner。主机运行时可更新开放的工作目录。使用桌面端时，避免再启动另一套独立 Runner。

需要单独调试时，先设置隔离的 `HAPI_HOME`、`ANYHARNESS_DESKTOP_HOME`，让 `HAPI_API_URL` 和 `CLI_API_TOKEN` 与测试 Hub 匹配。[命令入口](../commands/runner.ts)支持以下操作。

| 命令 | 用途 |
| --- | --- |
| `hapi runner status`、`hapi runner logs` | 分别查看运行状态与最新日志位置 |
| `hapi runner status --details` | 排查故障时查看 CLI 版本、控制端口与进程号 |
| `hapi runner status --json` | 输出单行状态，支持追加 `--details`。见[脚本示例](../../README.md#脚本查询-runner) |
| `hapi runner list` | 列出已经回传会话 ID 的进程 |
| `hapi runner start --workspace-root <路径>` | 替换现有独立 Runner，在后台启动。可重复指定允许访问的根目录 |
| `hapi runner start-sync --workspace-root <路径>` | 在前台启动，便于观察启动日志 |
| `hapi runner stop-session <id>` | 请求停止指定会话 |
| `hapi runner stop` | 停止 Runner。已启动的会话可能仍在运行 |

[独立进程](run.ts)启动时检查已运行实例、获取锁、启动本机控制接口、记录 PID 与端口并注册机器。[版本交接](runnerVersionHandoff.ts)默认每 60 秒检查 CLI 文件的修改时间。更新二进制后，新进程沿用原有参数。旧进程最多等待 30 秒确认接管，失败时尝试重新获取锁。Runner 不负责下载安装包。

## 会话启动与停止

- [注册的命令](../commands/registry.ts)和[共享类型](../../../shared/src/modes.ts)覆盖 Antigravity（`agy`）、Codex（`codex`）和 DeepSeek Harness（`dsh`）。终端执行 `hapi` 会打开选择器。Hub 和 Runner 的会话启动请求省略 Agent 时默认选择 Codex。
- [进程管理器](sessionProcessManager.ts)先核对[目录范围](validateWorkspaceDirectory.ts)。普通目录缺失时默认允许创建，显式要求先确认时才返回待确认状态。工作树模式要求已有 Git 仓库。Runner 启动的进程都带 `--started-by runner`，只有非 Codex 进程会带 `--hapi-starting-mode`。
- [经 Hub 启动](../../../hub/src/sync/rpcGateway.ts)时，Codex 默认等待进程回调 30 秒，外层 RPC 等待 60 秒。其他 Agent 分别为 15 秒和 30 秒。直接调用本机 `/spawn-session` 未传 Agent，默认等待回调 15 秒。可用 `HAPI_RUNNER_WEBHOOK_TIMEOUT_MS` 调整[回调等待时间](sessionStartup.ts)。
- Codex 超时后仍跟踪进程，可能收到[迟到的回调](lateRunnerWebhook.ts)。先核对原窗口、进程记录与日志，再决定是否停止或重试。恢复会话时也要先检查原进程，防止重复执行任务。
- 停止请求可能返回 `stopped`、`already_gone`、`still_alive` 或 `unknown`。后两种情况都要继续核对。共享 Codex 会话的停止范围见[共享会话处理](sharedSessionStop.ts)。

## 通信与本机控制

Android 通过 Hub 的 REST 与 SSE 查看和操作会话。Runner 经 [Socket.IO 的 `/cli` 命名空间](../api/apiMachine.ts)连接 Hub。握手携带 `protocolVersion`，凭据按 `CLI_API_TOKEN:<namespace>` 隔离。连接后每 20 秒发送一次 `machine-alive` 心跳。机器元数据和 Runner 运行状态分别使用 `metadataVersion` 与 `runnerStateVersion`，各自单调更新。

[本机控制服务](controlServer.ts)只监听 `127.0.0.1` 的随机端口。仅供[本机客户端](controlClient.ts)使用，不能经公网代理转发。请求和响应字段以路由定义为准。

| POST 路由 | 行为 |
| --- | --- |
| `/session-started` | 会话启动后报告会话 ID 和元数据 |
| `/list` | 返回已关联会话 ID 的进程、PID 与启动来源 |
| `/spawn-session` | 接收目录、可选会话 ID、会话类型与工作树名。成功返回会话 ID，需要确认目录创建时返回 409，启动错误返回 500 |
| `/stop-session` | 按会话 ID 请求停止，检查返回的实际状态 |
| `/stop` | 先返回 `stopping`，再触发 Runner 退出流程 |

## 排查与验证

1. 先核对 `HAPI_HOME`。独立 CLI 默认使用 `~/.hapi`，[桌面宿主](../../../desktop/src/config.cjs)使用其数据目录下的 `hub`。查错目录可能得到 `stopped`。
2. 前台启动只提示工作区数量或访问范围。若提示 `--workspace-root #2` 不可用，请检查第二个根目录和访问权限。用 `hapi runner status --details` 核对版本、端口和进程号。完整启动参数和原始状态文件不会随状态输出。
3. 若状态无法确认，先重试并核对最新日志。需要停止会话时，用 `hapi runner list` 核对 ID，再用 `hapi runner stop-session <id>` 停止目标。

正常退出会移除 `runner.state.json`，历史启动和退出情况看日志。[恢复进程记录](runnerStateStore.ts)单独保存在 `runner.state.json.resume-processes.json`，只涵盖受跟踪的恢复进程。跨重启恢复或终止进程前要核对进程身份，避免 PID 复用误判。

在仓库根目录执行 `bun run typecheck:cli` 和 `bun run test:cli`，覆盖[真实 CLI 状态输出](../commands/runnerStatus.cli.test.ts)、[启动等待](sessionStartup.test.ts)、[进程身份](runnerIdentity.test.ts)和[停止会话](run.stopSession.test.ts)。需要[Runner 联调](runner.integration.test.ts)时使用隔离配置执行 `bun run test:cli:integration`。
