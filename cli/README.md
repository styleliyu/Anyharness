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

## 连接器配置

- [Antigravity](src/agy/runAgy.ts) 的启动模式由本机能力与配置决定。桌面直连检查见 [Desktop](../desktop/README.md)。
- [Codex](src/codex/runCodex.ts) 可用 `HAPI_CODEX_MODEL_CATALOG_JSON` 指定静态目录，支持绝对路径或 `~/`。启动参数中的 `model_catalog_json` 优先。更改后重启 Runner，并在现有服务安全退出后恢复会话。
- [DeepSeek Harness](src/dsh/runDsh.ts) 默认使用 `dsh --profile acp`。可通过 `HAPI_DSH_ACP_COMMAND`、`HAPI_DSH_ACP_ARGS_JSON` 指定进程与参数。默认 CLI 使用 `--patch` 加载 `HAPI_DSH_ACP_CONFIG`，自定义服务器使用 `--config`。

## 构建与检查

在仓库根目录运行 `bun run typecheck:cli`、`bun run --cwd cli test:win`。需要启动测试宿主时设置独立的 `HAPI_HOME` 和 `ANYHARNESS_DESKTOP_HOME`。单独构建使用 `bun run build:single-exe`。Windows 与 Android 联合交付见 [项目说明](../README.md)。

<details>
<summary>Codex 共享服务、MCP 与大线程恢复</summary>

### Codex model catalog

To use an existing static Codex model catalog, set
`HAPI_CODEX_MODEL_CATALOG_JSON` on the CLI/runner machine to an absolute path
or `~/...`. HAPI passes it as `-c model_catalog_json=...` to standalone and
shared app-servers, including resumed sessions. This explicit HAPI setting
has precedence over Codex configuration files; an explicit launch
`-c 'model_catalog_json="/path/to/catalog.json"'` takes precedence over HAPI.

When unset, HAPI adds no catalog override and Codex uses its normal configuration
and discovery. You can also configure `model_catalog_json` directly in Codex's
`config.toml`. HAPI does not inspect, generate, refresh or copy catalogs or
credentials, and does not start extra processes to prepare them. Codex validates
catalog contents during its normal startup and reports invalid files itself.
Use a complete catalog appropriate for the current provider/account and update
it when availability changes; a static catalog bypasses native discovery.

Paths support macOS, Linux and Windows, including spaces. Restart the runner
after changing its environment; existing servers use the new setting after
they are safely stopped and resumed. Inference traffic is unaffected.

### Codex MCP servers

Codex sessions keep the MCP servers configured in the user's Codex
`config.toml`. HAPI adds its own `hapi` bridge without replacing other user
servers. When a runner spawn supplies a Codex auth token, it copies only
`config.toml` into a temporary `CODEX_HOME` and writes the supplied `auth.json`,
preserving MCP settings without copying unrelated authentication state.
Without a supplied token, Codex uses the runner's normal Codex home/auth.
The `hapi` server name is reserved by HAPI.

On Windows, known package-manager shims (`uvx`, `npx`, `npm`, `pnpm`, `yarn`,
`bunx`, and `.cmd`/`.bat` commands) use a short-lived HAPI stdio compatibility
proxy before reaching the configured MCP server. The proxy keeps the original
command and arguments in a session-temporary file and forwards MCP JSON-RPC
bytes without putting environment-variable values into arguments or that file.
Secret and network variables still need to be listed in the MCP entry's
`env_vars` (or supplied through `env`); HAPI does not forward the whole host
environment automatically.

## Large Codex thread recovery

Cold resumes and established internal subscriptions exclude inline turns; HAPI
reads history separately. The initial root subscription retains the existing
response behavior so empty native threads can initialize their history source.
This does not truncate the native rollout or reduce the context restored by Codex.

For exceptionally large threads, set `HAPI_CODEX_LAZY_HISTORY_IDS` to a
comma-separated list of native Codex thread IDs in the Runner environment before
starting the Runner. Only these roots replay their newest turn when reading
paginated history and skip child history replay. Other threads retain full replay;
legacy native threads without paginated history still use the full-history path.
Descendant discovery and subscriptions to loaded children are retained, including
after reconnect, so pending questions and live child events can still reach HAPI.

This option favors recovery latency over Hub history completeness. It does not
implement UI-driven pagination or asynchronous backfill. Older turns and child
traces missing from the Hub may remain missing after reconnect; messages with an
uncertain delivery state may need manual inspection if their acceptance evidence
is in an older turn. Native rollout files remain intact. Historical fork checks
still read complete history when the message-to-turn mapping is already known;
older messages without that mapping cannot be forked through the Hub. A single
turn can still be large, so this is a turn limit rather than a byte limit.

</details>
