# AnyHarness CLI

命令行程序名为 `hapi`。可用命令以 [命令注册表](src/commands/registry.ts) 和 `hapi --help` 为准。Windows 客户端已管理宿主时，通常无需再手动启动第二套服务。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `hapi` | 交互选择可用的 Agent |
| `hapi agy`、`hapi codex`、`hapi dsh` | 分别启动 Antigravity、Codex、DeepSeek Harness |
| `hapi host` | 同时托管 Hub 和 Runner |
| `hapi hub`、`hapi server` | 单独启动 Hub |
| `hapi runner status`、`hapi runner list`、`hapi runner logs` | 查看 Runner 状态、会话及日志位置 |
| `hapi runner start`、`hapi runner start-sync` | 后台或前台运行 Runner，支持重复传入 `--workspace-root <路径>` |
| `hapi runner stop-session <id>`、`hapi runner stop` | 分别停止指定会话或 Runner |
| `hapi mcp` | 启动 MCP stdio 桥接 |

手动启动时需让 CLI 与 [Hub](../hub/README.md) 使用匹配的 `CLI_API_TOKEN`，并检查 `HAPI_API_URL`、`HAPI_HOME`。Runner 按配置的根目录限制目录浏览和会话启动。不要在诊断日志或公开文档中写入真实凭据。

## Session lifecycle invariants

- [启动等待](src/runner/sessionStartup.ts) 默认给 Codex 30 秒，其他 Agent 15 秒。可通过 `HAPI_RUNNER_WEBHOOK_TIMEOUT_MS` 调整。Hub 为 Codex 预检和启动保留 60 秒 RPC 时间。
- Codex 超时后仍可能收到回调。先确认 [进程记录](src/runner/sessionProcessManager.ts) 或显式停止原进程，避免重复创建同一任务。
- 普通包装器在启动后提供 `HAPI_SESSION_ID`。共享 Codex 使用各自根会话的 MCP 桥和 `shell_environment_policy.set.HAPI_SESSION_ID`，禁止把某个根会话的 ID 写入共享服务环境。
- 保留消息与状态版本的单调性。处理重连时先核实待处理请求和投递状态，避免重复执行。

详细启动、进程接管和控制接口见[Runner 运维说明](src/runner/README.md)。

## 连接器配置

- [Antigravity](src/agy/runAgy.ts) 的启动模式由本机能力与配置决定。桌面直连检查见 [Desktop](../desktop/README.md)。
- [Codex](src/codex/runCodex.ts) 支持独立和共享服务。静态模型目录、MCP 和大线程恢复见下方说明。
- [DeepSeek Harness](src/dsh/runDsh.ts) 默认使用 `dsh --profile acp`。可通过 `HAPI_DSH_ACP_COMMAND`、`HAPI_DSH_ACP_ARGS_JSON` 指定进程与参数。默认 CLI 使用 `--patch` 加载 `HAPI_DSH_ACP_CONFIG`，自定义服务器使用 `--config`。

## 构建与检查

在仓库根目录运行 `bun run typecheck:cli`、`bun run --cwd cli test:win`。需要启动测试宿主时设置独立的 `HAPI_HOME` 和 `ANYHARNESS_DESKTOP_HOME`。单独构建使用 `bun run build:single-exe`。Windows 与 Android 联合交付见 [项目说明](../README.md)。

<details>
<summary>Codex 共享服务、MCP 与大线程恢复</summary>

### 静态模型目录

[模型目录参数](src/codex/utils/modelCatalog.ts)的优先级从高到低为显式启动参数 `-c model_catalog_json=...`、`HAPI_CODEX_MODEL_CATALOG_JSON`、用户的 `config.toml`。未指定时沿用 Codex 的发现机制。环境变量接受绝对路径或 `~/` 开头的路径，包含空格的路径也可用。

独立服务、共享服务和恢复会话都使用这项设置。静态目录会取代自动发现，请使用匹配当前账号和服务商的完整文件。更改后重启 Runner，已有服务安全停止再恢复时才会采用新配置。目录文件由用户维护，Codex 在启动时校验内容。

### MCP 服务

保留用户 `config.toml` 中的 MCP 配置，`hapi` 名称留给会话桥接。Runner 指定 Codex 令牌时，只把配置文件复制到临时 `CODEX_HOME`，写入本次的 `auth.json`。未指定令牌时沿用 Runner 的 Codex 主目录和登录状态。

在 Windows 上，`uvx`、`npx`、`npm`、`pnpm`、`yarn`、`bunx`、`.cmd` 和 `.bat` 命令通过临时 stdio 代理转发 MCP JSON-RPC。命令和参数保存在会话临时文件，所需环境变量在 MCP 条目的 `env_vars` 或 `env` 中声明，避免将密钥写进命令参数。

### 大线程恢复

冷恢复及已建立的内部订阅会单独加载历史。初次订阅根线程时保留初始化所需的响应。若个别大线程恢复过慢，在启动 Runner 前将原生线程 ID 用逗号分隔，写入 `HAPI_CODEX_LAZY_HISTORY_IDS`。详见[共享根线程](src/codex/shared/root.ts)。

- 支持分页的指定根线程只重放最新一轮，跳过子线程的历史重放。其他根线程和不支持分页的旧线程仍读取完整历史。单轮仍可能很大。
- 保留子线程发现及已加载子线程的实时订阅，重连后仍可收到新事件与待答问题。原生历史和 Codex 恢复的上下文保持完整。
- Hub 可能持续缺少旧轮次和子线程记录，重新连接不会自动补齐。如无法确认消息是否送达，先回原窗口核对。已知消息与轮次的映射时，分支检查仍可读取完整历史。缺少映射的旧消息无法通过 Hub 创建分支。

</details>
