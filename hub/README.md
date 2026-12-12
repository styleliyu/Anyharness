# AnyHarness Hub

Windows 宿主运行 Hub，通过 HTTP 接收 Android 请求，通过 SSE 分发会话变化。CLI 使用 Socket.IO 的 `/cli` 命名空间。入口见 [startHub.ts](src/startHub.ts) 和 [路由注册](src/web/server.ts)。

## 本地检查

从仓库根目录运行 `bun run test:hub`。需要真实 HTTP、鉴权和 SSE 测试时，使用 `bun run verify:anyharness`，运行器会创建隔离目录和回环监听器。开发时请将 `HAPI_HOME` 和 `DB_PATH` 指向测试目录。

| 配置 | 用途 |
| --- | --- |
| `HAPI_LISTEN_HOST`、`HAPI_LISTEN_PORT` | 业务监听地址和端口 |
| `HAPI_PUBLIC_URL` | 对外连接地址 |
| `HAPI_HOME`、`DB_PATH` | 配置目录和 SQLite 数据文件 |
| `CLI_API_TOKEN` | CLI 身份凭据，按命名空间隔离 |
| `HAPI_MANAGER_PORT`、`HAPI_MANAGER_TOKEN` | 桌面管理端专用，仅限本机回环 |
| `ANYHARNESS_UPDATE_DIR` | 配套 APK 与更新清单所在目录 |

## 请求和事件

| 路径或模块 | 职责 |
| --- | --- |
| [认证](src/web/routes/auth.ts) | `POST /api/auth` 交换访问凭据，业务请求使用 Bearer JWT |
| [设备](src/web/routes/accessDevices.ts) | 本机管理端创建配对授权、管理设备。普通设备只读取自身记录 |
| [会话](src/web/routes/sessions.ts) | `GET /api/sessions` 返回窗口摘要，详情按 ID 读取。恢复或重新打开后采用响应中的会话 ID |
| [消息](src/web/routes/messages.ts) | 分页、发送、排队和投递状态确认。结果不明时禁止自动重放 |
| [审批](src/web/routes/permissions.ts) | 按窗口和请求 ID 允许或拒绝 |
| [事件](src/web/routes/events.ts) | `GET /api/events` 订阅变化，断线后通过 `Last-Event-ID` 恢复 |
| [CLI](src/socket/handlers/cli/) | 心跳、版本化的元数据与状态更新、RPC |
| [文件和 Git](src/web/routes/git.ts) | 在允许的目录内按需读取文件和变更 |
| [更新](src/web/routes/updates.ts) | `/anyharness/update` 页面、`/.well-known/anyharness-update.json` 清单和 `/anyharness/android.apk` 安装包 |

配对授权和设备管理只挂载在独立的管理监听器。普通 REST 和 SSE 必须使用相同的命名空间和归属校验。更新路由独立于任务鉴权，更新目录只能包含可分发的安装文件。

## 会话生命周期

[会话缓存](src/sync/sessionCache.ts) 区分连接状态和 Agent 状态。心跳只表明 CLI 可达，`metadata.lifecycleState` 描述运行、空闲或归档。待处理窗口与请求数量分别计算。连接中断时应保留尚未确认的请求。

归档和进程清理可能不同步。清理超时后应重新查询状态，避免重复创建窗口。消息和会话持久化见 [store](src/store/)，类型及运行时校验见 [Shared](../shared/src/schemas.ts)。

<details>
<summary>消息、权限、机器和文件接口速查</summary>

### Messages (`src/web/routes/messages.ts`)

- `GET /api/sessions/:id/messages` - Get messages (paginated).
- `POST /api/sessions/:id/messages` - Send message.
- `POST /api/sessions/:id/messages/queued-state` - Reconcile queued, indeterminate, and invoked local IDs.
- `DELETE /api/sessions/:id/messages/:messageId` - Cancel a queued message.
- `POST /api/sessions/:id/messages/:messageId/steer` - Steer a queued message when the session supports it.
- `POST /api/sessions/:id/messages/:messageId/retry` - Explicitly retry indeterminate delivery when safe; never auto-replay.

### Permissions (`src/web/routes/permissions.ts`)

- `POST /api/sessions/:id/permissions/:requestId/approve` - Approve permission.
- `POST /api/sessions/:id/permissions/:requestId/deny` - Deny permission.

### Machines (`src/web/routes/machines.ts`)

- `GET /api/machines` - List online machines.
- `PATCH /api/machines/:id` - Set/clear the machine display name.
- `GET /api/machines/:id/agent-availability` - List installed/configured Agents.
- `POST /api/machines/:id/spawn` - Spawn new session on machine.
- `POST /api/machines/:id/list-directory` - Browse runner-scoped directories.
- `POST /api/machines/:id/paths/exists` - Check if path exists.
- `POST /api/machines/:id/restart-runner` - Request runner restart (requires an available restart path).

### Usage (`src/web/routes/usage.ts`)

- `GET /api/usage/summary` - Get cache-aware token usage for the owner namespace (`range=7d|30d|all`).

### Activity (`src/web/routes/activity.ts`)

- `GET /api/activity` - When agents in the caller's namespace were working (`since`/`until` epoch ms, default last 24 h, max 31 days): each session's turns from the `session_turns` table, plus the permission prompts and questions it waited on.

### Storage (`src/web/routes/storage.ts`)

- `GET /api/storage/sqlite` - SQLite database/WAL/SHM sizes for the owner namespace.

### Git/Files (`src/web/routes/git.ts`)

- `GET /api/sessions/:id/git-status` - Git status.
- `GET /api/sessions/:id/git-diff-numstat` - Diff summary.
- `GET /api/sessions/:id/git-diff-file` - File-specific diff.
- `GET /api/sessions/:id/file` - Read file content.
- `GET /api/sessions/:id/files` - File search with ripgrep.

For inactive sessions, including archived sessions, these read-only file and Git operations fall back to
the matching online Runner when it advertises `workspace-file-access`. The
Runner reads the current workspace under its configured roots; HAPI does not
copy or snapshot files during archive.

### Events (`src/web/routes/events.ts`)

- `GET /api/events` - SSE stream for live updates.
- `POST /api/visibility` - Report client visibility state.

</details>

<details>
<summary>会话心跳与 SQLite 维护</summary>

Message content is stored via `src/store/contentCodec.ts`: oversized strings
inside agent messages (giant tool output) are head+tail truncated at ingest,
and payloads ≥256 chars are zstd-compressed (TEXT = plaintext JSON, BLOB =
zstd). User prompts are never truncated — queued rows are delivered to the CLI
verbatim.

Maintenance scripts (run with the hub stopped before swapping files):

- `scripts/compact-db.ts` — retroactively truncate + compress + VACUUM an
  existing DB into a new file (the source is only opened read-only).
- `scripts/cleanup-sessions.ts` — bulk-delete sessions by message count, path
  glob, or first-message pattern.

</details>
