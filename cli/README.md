# AnyHarness CLI

命令行程序名为 `hapi`。可用命令以 [命令注册表](src/commands/registry.ts) 和 `hapi --help` 为准。Windows 客户端已管理宿主时，通常无需再手动启动第二套服务。

[查询 Runner](#脚本查询-runner) · [会话生命周期](#session-lifecycle-invariants) · [连接器配置](#连接器配置) · [开发导航](#开发导航) · [构建与检查](#构建与检查)

在 Windows 的「Agent 环境」展开「程序与连接详情」可核对版本和完整路径。需要修改程序或参数时，打开「更多操作 → 启动设置」。切换程序前先核对保留的参数，详见[工具设置](../docs/anyharness/versions/v0.20.0/guides/agent-setup.md)与[屏幕共享提醒](../docs/anyharness/versions/v0.20.0/guides/privacy.md)。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `hapi` | 交互选择可用的 Agent |
| `hapi agy`、`hapi codex`、`hapi dsh` | 分别启动 Antigravity、Codex、DeepSeek Harness |
| `hapi codex resume <native-id>`、`hapi codex resume --last` | 用原生线程 ID 或最近一次记录恢复 Codex。重开 AnyHarness 窗口可直接从工作台选择 |
| `hapi host` | 同时托管 Hub 和 Runner |
| `hapi hub`、`hapi server` | 单独启动 Hub |
| `hapi runner status` | 查看运行状态和启动时间。若无法确认状态，请稍后重试 |
| `hapi runner status --details` | 按需查看 CLI 版本、HTTP 端口和按类别列出的进程号，隐藏完整命令行及原始状态文件 |
| `hapi runner status --json` | 为脚本输出单行 JSON，可叠加 `--details` |
| `hapi runner list`、`hapi runner logs` | 查看会话及日志位置 |
| `hapi runner start`、`hapi runner start-sync` | 后台或前台运行 Runner，支持重复传入 `--workspace-root <路径>` |
| `hapi runner stop-session <id>`、`hapi runner stop` | 分别停止指定会话或 Runner |
| `hapi mcp` | 启动 MCP stdio 桥接 |

手动启动时需让 CLI 与 [Hub](../hub/README.md) 使用匹配的 `CLI_API_TOKEN`，并检查 `HAPI_API_URL`、`HAPI_HOME`。Runner 按配置的根目录限制目录浏览和会话启动。不要在诊断日志或公开文档中写入真实凭据。

### 脚本查询 Runner

在 PowerShell 中检查已安装的桌面宿主时，先把 `$env:HAPI_HOME` 指向[宿主数据目录](src/runner/README.md)下的 `hub`，再执行 `& 'D:\Tools\AnyHarnessDesktop\resources\backend\hapi.exe' runner status`。默认显示状态和可确认的启动时间，追加 `--details` 可核对进程号及可用的端口、版本。

[状态查询](src/ui/runnerStatusQuery.ts)会保留原文件。记录损坏时普通查询提示稍后重试，脚本返回 `{"status":"unknown"}`。记录过期时可能返回 `stopped`。先在桌面任务列表核对仍在运行的会话，确认目录后重试，避免删除状态文件或结束进程打断任务。

```powershell
$runner = hapi runner status --json --details | ConvertFrom-Json
$runner.status
```

脚本请读取 `status`，以下三种结果的退出码均为 0。重复或无效的状态选项仅向标准错误输出用法，退出码为 1。

| `status` | 如何处理 |
| --- | --- |
| `running` | 已确认运行。时间可核实时附带 UTC 格式的 `startedAt`。加 `--details` 可返回有效的 `pid`、`httpPort`、`cliVersion` |
| `stopped` | 未找到状态文件、进程已退出，或进程号已被其他程序占用。先确认是否查对了主机目录 |
| `unknown` | 状态损坏、读取失败、进程身份不明或查询途中发生切换。稍后重试 |

## Session lifecycle invariants

- [启动等待](src/runner/sessionStartup.ts) 默认给 Codex 30 秒，其他 Agent 15 秒。可通过 `HAPI_RUNNER_WEBHOOK_TIMEOUT_MS` 调整。Hub 为 Codex 预检和启动保留 60 秒 RPC 时间。
- Codex 超时后仍可能收到回调。先确认 [进程记录](src/runner/sessionProcessManager.ts) 或显式停止原进程，避免重复创建同一任务。
- 会话优先读取 Runner 提供的工作树信息。信息不完整时，CLI 会[异步查询 Git](src/utils/worktreeEnv.ts)，探测命令共用 5 秒。探测失败不影响在当前目录启动。显式要求[创建新工作树](src/runner/sessionProcessManager.ts)时，创建失败会中止启动。
- [ACP 连接](src/agent/backends/acp/AcpStdioTransport.ts)完成初始化后，若收到无法解析的 JSON-RPC 消息，CLI 会关闭连接。并发清理同一个子进程时共用一次进程树检查，未确认退出时可再次尝试。
- 普通包装器在启动后提供 `HAPI_SESSION_ID`。共享 Codex 使用各自根会话的 MCP 桥和 `shell_environment_policy.set.HAPI_SESSION_ID`，禁止把某个根会话的 ID 写入共享服务环境。
- 保留消息与状态版本的单调性。处理重连时先核实待处理请求和投递状态，避免重复执行。

详细启动、进程接管和控制接口见[Runner 运维说明](src/runner/README.md)。

## 任务与子代理状态

Windows 和 Android 的任务列表读取 [Hub 会话摘要](../shared/src/sessionSummary.ts)。`active` 表示连接是否活跃，`thinking` 表示当前是否在执行。待审批和待回答来自 `agentState.requests`，总数以 `pendingRequestsCount` 为准，摘要最多列出 5 条。断开连接后仍有请求会显示「待核对」。连接活跃、无待处理请求且未在执行时显示「本轮结束」，任务目标可能仍未完成。

[共享 Codex](src/codex/shared/projection.ts) 将 `turn/plan/updated` 转成 `update_plan` 记录。用 `/goal` 查询当前线程上报的目标和进度，目标变更未确认时先查询再操作。Codex 的 `task_failed` 和 DeepSeek Harness 的启动、恢复等系统失败通过 `error` 事件发送[简短提示](../shared/fixtures/sessions/agent-failures.json)，保留用户和助手原文。

`spawn_agent` 成功只说明启动请求成功。子代理状态来自子线程的轮次通知，以及协作工具为相应子线程上报的 `agentsStates`。CLI 将这些状态写入 `agent-run-update`，子线程的消息另存为 `agent-run-trace`。手机按已加载的记录显示最近确认的状态。没有状态上报时显示「未知」，等待超时、迟到的等待结果和关闭清理不会让已完成的子代理重新显示为运行中。见[跨端样例](../shared/fixtures/sessions/agent-runs.json)和[手机查看方法](../docs/anyharness/versions/v0.20.0/guides/agent-runs.md)。

## 会话设置与用量

[会话设置](src/codex/shared/root.ts)记录模型 `model`、推理强度 `modelReasoningEffort` 或 `effort`，以及服务档位 `serviceTier`。`hapi codex --service-tier fast` 请求快速档，`hapi codex --service-tier standard` 请求标准档，分别对应 Codex 原生的 `priority` 和显式 `null`。

`/fast status` 只读当前会话设置。首次未上报会单独提示，后续局部更新省略档位时保留已有记录，收到无法识别的值时清除旧档位。子代理的启动参数和每次回复实际使用的模型、档位需要分别核对。

Codex 的 `thread/tokenUsage/updated` 会转成 `token_count`。手机查看回复时优先使用 `last`（最近用量），可能只覆盖本轮的一部分。仅有 `total` 时显示累计用量，可能包含早先的回复和其他模型，请勿跨消息相加。缺少范围标记的旧数据无法确定单次用量。Codex 输入总量已含缓存命中部分，计算总数时无需再加一次。缺失字段表示未上报，不能据此推算费用或给子代理分摊用量。

## 文件与 Git 预览

Android 点聊天标题，选「文件 → 搜索」。文件名或路径最多显示 **200 项**，到达上限可补充目录名缩小范围。[手机操作](../docs/anyharness/versions/v0.20.0/guides/files-and-prompts.md)中的文件名搜索和打开文件后的正文查找是两项独立功能。

**关闭手机搜索面板只会结束本机等待。** 已发出的远端检索可能继续，直到达到上限、完成或超时。CLI 断连、Runner 退出或允许访问的根目录集合变化会取消对应检索并关闭子进程管道。重连后重新搜索会读取最新结果。

<details>
<summary>文件读取上限、检索时限与 Git 预览规则</summary>

- 活跃会话与归档工作区读取单个文件上限 10 MiB，正文与元数据取自同一个打开的文件。目录读取、检索路径校验和元数据查询[共享 16 个并发位置](src/modules/common/fileMetadata.ts)。请求取消后，底层读盘完成才释放相应位置。
- 文件名搜索每次可请求 1 至 500 条，手机文件页请求 200 条。两个入口都在达到上限时停止扫描。排队、路径校验和 ripgrep 执行共用 [25 秒](src/modules/common/fileSearchLifecycle.test.ts)，校验超时后不会启动新进程。标准输出上限 10 MiB，诊断信息保留前 16,384 个 UTF-16 码元。
- 每个请求独立校验权限和计时。同一连接和 RPC 注册范围内，同时读取同一目录或使用相同目录、参数、查询词和上限搜索时，共用一次扫描。先到期的请求不会中断仍有效的等待者。只调整根目录顺序或去重不会打断检索。

Git 预览按会话工作目录提供相对路径。对重命名的一侧，同时传入新路径 `filePath` 和旧路径 `originalPath`。两条路径分别核对后交给 Git，只有与请求匹配的单份重命名补丁才会返回。改名后继续编辑的未暂存部分仍按新文件单独读取。样例见[重命名协议数据](../shared/fixtures/git/rename.json)。

</details>

## 连接器配置

- [Antigravity](src/agy/runAgy.ts) 的启动模式由本机能力与配置决定。桌面直连检查见 [Desktop](../desktop/README.md)。
- [Codex](src/codex/runCodex.ts) 的终端和远程会话共享同一个隔离的 app-server。静态模型目录、MCP 和大线程恢复见下方说明。
- [DeepSeek Harness](src/dsh/runDsh.ts) 默认使用 `dsh --profile acp`。可通过 `HAPI_DSH_ACP_COMMAND` 指定进程。显式提供 `HAPI_DSH_ACP_ARGS_JSON` 时直接使用该参数列表，否则按[启动规则](src/dsh/utils/dshBackend.ts)加载 `HAPI_DSH_ACP_CONFIG`，官方 CLI 使用 `--patch`，其他自定义服务器使用 `--config`。
  - DSH 的模型和思考强度选项由本机工具提供。CLI 不支持切换会话权限、执行模式或沙盒，传入 `--permission-mode plan`、`--yolo` 等参数会在启动前提示移除。收到[工具审批请求](src/modules/common/permission/AcpPermissionHandler.ts)时可单次批准或拒绝。若工具没有对应的单次选项，该请求会取消。

<details>
<summary>Codex 共享服务、MCP 与大线程恢复</summary>

### 静态模型目录

[模型目录参数](src/codex/utils/modelCatalog.ts)的优先级从高到低为显式启动参数 `-c model_catalog_json=...`、`HAPI_CODEX_MODEL_CATALOG_JSON`、用户的 `config.toml`。未指定时沿用 Codex 的发现机制。环境变量接受绝对路径或 `~/` 开头的路径，包含空格的路径也可用。

静态目录会取代自动发现，请使用匹配当前账号和服务商的完整文件。更改后重启 Runner，已有服务安全停止再恢复时才会采用新配置。目录文件由用户维护，Codex 在启动时校验内容。

### MCP 服务

保留用户 `config.toml` 中的 MCP 配置，`hapi` 名称留给会话桥接。Runner 指定 Codex 令牌时，只把配置文件复制到临时 `CODEX_HOME`，写入本次的 `auth.json`。未指定令牌时沿用 Runner 的 Codex 主目录和登录状态。

在 Windows 上，`uvx`、`npx`、`npm`、`pnpm`、`yarn`、`bunx`、`.cmd` 和 `.bat` 命令通过临时 stdio 代理转发 MCP JSON-RPC。命令和参数保存在会话临时文件，所需环境变量在 MCP 条目的 `env_vars` 或 `env` 中声明，避免将密钥写进命令参数。

### 大线程恢复

冷恢复及已建立的内部订阅会单独加载历史。初次订阅根线程时保留初始化所需的响应。若个别大线程恢复过慢，在启动 Runner 前将原生线程 ID 用逗号分隔，写入 `HAPI_CODEX_LAZY_HISTORY_IDS`。详见[共享根线程](src/codex/shared/root.ts)。

- 支持分页的指定根线程只重放最新一轮，跳过子线程的历史重放。其他根线程和不支持分页的旧线程仍读取完整历史。单轮仍可能很大。
- 保留子线程发现及已加载子线程的实时订阅，重连后仍可收到新事件与待答问题。原生历史和 Codex 恢复的上下文保持完整。
- Hub 可能持续缺少旧轮次和子线程记录，重新连接不会自动补齐。如无法确认消息是否送达，先回原窗口核对。已知消息与轮次的映射时，分支检查仍可读取完整历史。缺少映射的旧消息无法通过 Hub 创建分支。

</details>

## 开发导航

在 Windows PowerShell 中从仓库根目录运行。示例通过真实 CLI 入口检查状态输出。换成表中任一测试文件名即可单独复现，首次运行或缺少 `rg.exe` 时先执行 `bun run --cwd cli tools:unpack`。

```powershell
Push-Location .\cli
node .\node_modules\vitest\vitest.mjs run --maxWorkers=1 runnerStatus.cli.test.ts
Pop-Location
```

| 功能 | 源码入口 | 定向测试 |
| --- | --- | --- |
| Runner 状态与 JSON 输出 | [命令参数](src/commands/runner.ts) · [状态判定](src/ui/runnerStatusQuery.ts) | [runnerStatus.cli.test.ts](src/commands/runnerStatus.cli.test.ts) · [runnerStatusJson.test.ts](src/ui/runnerStatusJson.test.ts) |
| 会话启动与 Git 工作树 | [会话元数据](src/agent/sessionFactory.ts) · [工作树探测](src/utils/worktreeEnv.ts) | [sessionFactory.test.ts](src/agent/sessionFactory.test.ts) · [isLinkedGitWorktree.test.ts](src/utils/isLinkedGitWorktree.test.ts) |
| Windows 进程识别与退出 | [进程查询](src/utils/process.ts) · [进程树回收](src/utils/windowsProcessStop.ts) | [windowsProcessTreeQuery.test.ts](src/utils/windowsProcessTreeQuery.test.ts) · [windowsProcessStop.test.ts](src/utils/windowsProcessStop.test.ts) |
| ACP 消息解析与重试 | [标准输入输出](src/agent/backends/acp/AcpStdioTransport.ts) · [初始化](src/agent/backends/acp/AcpSdkBackend.ts) | [stage1Hardening.test.ts](src/connectors/stage1Hardening.test.ts) · [stage2bStability.test.ts](src/stage2bStability.test.ts) |
| Antigravity 重试与取消 | [无界面运行](src/agy/headless/agyHeadlessDriver.ts) | [agyHeadlessDriver.test.ts](src/agy/headless/agyHeadlessDriver.test.ts) |
| Codex 子代理状态与消息 | [事件转换](src/codex/shared/projection.ts) | [agentRuns.fixture.test.ts](src/codex/shared/agentRuns.fixture.test.ts) |
| DSH 会话设置与单次审批 | [设置请求](src/dsh/runDsh.ts) · [审批处理](src/modules/common/permission/AcpPermissionHandler.ts) | [runDsh.test.ts](src/dsh/runDsh.test.ts) · [AcpPermissionHandler.test.ts](src/modules/common/permission/AcpPermissionHandler.test.ts) |
| 文件搜索、上限与取消 | [活跃会话](src/modules/common/handlers/ripgrep.ts) · [归档工作区](src/modules/common/workspaceFileHandlers.ts) · [路径匹配](src/modules/ripgrep/index.ts) | [fileSearchLifecycle.test.ts](src/modules/common/fileSearchLifecycle.test.ts) · [fileSearch.test.ts](src/modules/ripgrep/fileSearch.test.ts) |
| Git 变更预览 | [补丁读取](src/modules/common/handlers/git.ts) | [git.test.ts](src/modules/common/handlers/git.test.ts) |

## 构建与检查

以下命令均从仓库根目录执行。

- 类型检查用 `bun run typecheck:cli`。常规测试用 `bun run test:cli`，会先解包工具。已有工具时可直接用 `bun run --cwd cli test:win`，依次运行 [Bun 的 SQLite 用例](src/modules/common/localAgentSessions.scratch.test.ts)和[默认 Vitest 套件](vitest.config.ts)。
- 需要启动真实 Runner 子进程时，用 `bun run test:cli:integration` [串行验证](vitest.integration.config.ts)。单独构建 CLI 用 `bun run build:single-exe`。Windows 与 Android 联合交付见[项目说明](../README.md)。

默认 Vitest 套件会启动独立的回环 Hub，各测试文件使用单独的临时目录。Windows 上的[自动清理](src/test/globalSetup.ts)确认直属 Hub 进程已关闭并删除测试目录，不会审计整棵进程树。手动启动测试宿主时请隔离 `HAPI_HOME` 和 `ANYHARNESS_DESKTOP_HOME`。
