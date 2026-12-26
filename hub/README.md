# AnyHarness Hub

Windows 宿主运行 Hub。Android 通过 REST 读取或修改会话，通过 SSE 订阅变化。CLI 通过 Socket.IO 的 `/cli` 连接 Hub。

## 继续开发

按[请求和事件](#请求和事件)找到功能入口及对应单测。排查启动问题从 [startHub.ts](src/startHub.ts) 和 [HTTP 路由注册](src/web/server.ts) 开始。跨端状态变化可沿 [SyncEngine](src/sync/syncEngine.ts) 追到具体服务，SQLite 建表和升级逻辑在 [Store](src/store/index.ts)。

从仓库根目录运行指定测试文件。以窗口清理为例，第一条命令同时覆盖 HTTP 请求校验和同步层删除条件。

```sh
bun test ./hub/src/web/routes/sessions.cleanup.test.ts ./hub/src/sync/sessionCleanup.test.ts
bun run typecheck:hub
bun run test:hub
```

修改跨端字段时，同步核对 [Shared 校验规则](../shared/src/schemas.ts)、[协议样例](../shared/fixtures/) 和实际读写方。CLI 握手上报的 `protocolVersion` 必须与 [PROTOCOL_VERSION](../shared/src/version.ts) 一致。

## 本地检查

下面两条命令都会在隔离目录中启动 Hub 并监听回环地址，分别验证 HTTP 鉴权和 SSE 会话事件。完整的 `bun run verify:anyharness` 还会运行桌面和 Android 检查。手动启动测试 Hub 时，将 `HAPI_HOME` 指向独立目录，将 `DB_PATH` 指向其中的测试数据库文件。

```sh
bun run verify:anyharness --only hub-auth-and-security
bun run verify:anyharness --only hub-sse-and-sessions
```

| 配置 | 用途 |
| --- | --- |
| `HAPI_LISTEN_HOST`、`HAPI_LISTEN_PORT` | 业务监听地址和端口 |
| `HAPI_PUBLIC_URL` | 对外连接地址 |
| `HAPI_HOME`、`DB_PATH` | 配置目录和 SQLite 数据文件 |
| `CLI_API_TOKEN` | CLI 身份凭据，按命名空间隔离 |
| `HAPI_MANAGER_PORT`、`HAPI_MANAGER_TOKEN` | 桌面管理端专用，仅限本机回环 |
| `ANYHARNESS_UPDATE_DIR` | 配套 APK 与更新清单所在目录 |

## 请求和事件

| 路由或入口 | 数据流与约束 | 相关测试 |
| --- | --- | --- |
| [认证](src/web/routes/auth.ts)与[设备](src/web/routes/accessDevices.ts) | `POST /api/auth` 换取 Bearer JWT。[中间件](src/web/middleware/auth.ts)读取命名空间，[设备记录](src/store/accessDeviceStore.ts)用于检查授权 | [设备认证](src/web/routes/auth.deviceModel.test.ts) · [命名空间](src/store/namespace.test.ts) |
| [会话](src/web/routes/sessions.ts) | `GET /api/sessions` 返回窗口摘要。[会话缓存](src/sync/sessionCache.ts)维护实时状态，[生命周期服务](src/sync/sessionLifecycleService.ts)处理恢复和归档，[会话表](src/store/sessions.ts)保存记录 | [列表搜索](src/web/routes/sessions.search.test.ts) · [条件清理](src/sync/sessionCleanup.test.ts) |
| [机器](src/web/routes/machines.ts)与[工具能力](src/web/routes/sessionCatalogs.ts) | 新建前查询 `GET /api/capabilities/catalog`，已有窗口查询 `GET /api/sessions/:id/capabilities`。在线机器见[机器缓存](src/sync/machineCache.ts) | [机器](src/web/routes/machines.test.ts) · [能力目录](src/web/routes/sessionCatalogs.test.ts) |
| [新窗口默认值](src/web/routes/agentDefaults.ts) | `GET /api/agent-defaults` 读取 `agent-defaults.json`。宿主的 `default` 命名空间可用 `PUT` [修改指定字段](#新窗口默认值与休眠恢复) | [默认值](src/web/routes/agentDefaults.test.ts) · [恢复权限](src/sync/permissionModePersistence.test.ts) |
| [消息](src/web/routes/messages.ts) | 支持原生历史的工具优先读取[本机会话记录](src/sync/nativeTranscriptReader.ts)。[消息服务](src/sync/messageService.ts)处理排队和投递确认，[消息表](src/store/messages.ts)保存队列状态 | [原生历史](src/sync/stage1NativeFirst.test.ts) · [消息接口](src/web/routes/messages.test.ts) · [投递](src/sync/messageService.test.ts) |
| [审批](src/web/routes/permissions.ts) | 按窗口和请求 ID 核验操作，通过 [RPC 网关](src/sync/rpcGateway.ts)转发到 CLI | [请求校验](src/web/routes/permissions.test.ts) · [转发](src/sync/rpcGateway.test.ts) |
| [事件](src/web/routes/events.ts) | [事件发布](src/sync/eventPublisher.ts)与 [SSE 订阅和重放](src/sse/sseManager.ts) | [断线重连](src/web/routes/events.replay.test.ts) · [订阅](src/sse/sseManager.test.ts) |
| [CLI 会话事件](src/socket/handlers/cli/sessionHandlers.ts) | 接收心跳和状态更新，通过[版本检查](src/store/versionedUpdates.ts)防止旧数据覆盖新状态 | [会话事件](src/socket/handlers/cli/sessionHandlers.test.ts) · [心跳](src/sync/aliveEvents.test.ts) |
| [执行记录](src/web/routes/activity.ts) | [回顾服务](src/sync/activityService.ts)按当前命名空间读取[执行轮次](src/store/turns.ts)，统计规则见[执行回顾](#执行回顾) | [时间范围](src/sync/activityWindow.test.ts) · [轮次](src/store/turns.test.ts) |
| [文件和 Git](src/web/routes/git.ts) | 通过 Runner 读取工作目录中的文件和变更，路径受工作区边界限制 | [重命名](src/web/routes/gitRename.test.ts) · [离线窗口](src/sync/syncEngineWorkspaceFallback.test.ts) |
| [手机更新](src/web/routes/updates.ts) | `/anyharness/update` [下载页](src/web/updatePage.ts)、`/.well-known/anyharness-update.json` 清单和 `/anyharness/android.apk` 安装包 | [页面与断点续传](src/web/routes/updates.test.ts) |

[CLI 握手](src/socket/server.ts)使用 `CLI_API_TOKEN:<namespace>` 指定数据所属的命名空间。普通 REST 和 SSE 必须使用相同的命名空间和归属校验。配对授权和设备管理只挂载在独立的管理监听器，普通设备只能读取自身记录。更新路由独立于任务鉴权，更新目录只能包含可分发的安装文件。

## 会话生命周期

心跳只表明 CLI 可达，`metadata.lifecycleState` 描述运行、空闲或归档。待处理窗口与请求数量分别计算。连接中断时应保留尚未确认的请求。

`metadataVersion` 和 `agentStateVersion` 分别递增。CLI 更新时携带对应的 `expectedVersion`，收到 `version-mismatch` 后先合并服务端返回的内容和版本。归档和进程清理可能不同步，超时后先重新查询状态。恢复或重新打开后采用响应中的会话 ID。

### 新窗口默认值与休眠恢复

修改默认值时只发送变化的字段。例如 `PUT /api/agent-defaults` 发送 `{"defaults":{"dsh":{"model":null}}}` 可清除 DeepSeek Harness（DSH）的默认模型，保留其他字段和其他工具的设置。现有窗口的权限要通过 `POST /api/sessions/:id/permission-mode` 单独修改，`mode` 从该窗口支持的选项中选择。

恢复休眠窗口时向 `POST /api/sessions/:id/resume` 发送 `{}`。[恢复流程](src/sync/sessionLifecycleService.ts)优先采用已保存的权限，避免旧页面带回过期设置。DSH 不提供可切换的权限或执行模式。旧记录中的 `default`、`auto`、`plan` 仅供查看，恢复时会跳过这些权限值。

DSH 新建和恢复请求都应省略 `permissionMode`，显式传入会返回 400。新建时也不接受 `yolo: true`。更新 DSH 默认值时请省略 `permissionMode` 和 `executionMode`，否则整批修改会被拒绝。只有工具实际发出审批请求时，才需要对该请求单独作答。

### 条件清理与手工删除

批量清理时，客户端对确认列表中的每个窗口分别发送 `POST /api/sessions/:id/cleanup`。`:id` 和请求体都取自用户确认时的同一条 `GET /api/sessions` 摘要。JSON 只含 `createdAt`、`updatedAt`、`metadataVersion`、`agentStateVersion`、`contentRevision` 五个必填的非负安全整数，前两项为毫秒时间戳。缺字段时跳过该窗口，不补零。见[请求与响应样例](../shared/fixtures/sessions/cleanup.json)。

Hub 在删除前核对命名空间、原窗口 ID、五个字段和实时状态，并在 [SQLite 事务](src/store/sessions.ts)内复查持久化记录。项目或全局置顶、仍活动或运行中、已归档、待审批或回答、有后台任务、恢复或历史操作未确认时，都会保留窗口。尚未投递的用户消息也会阻止清理，包括已到期的计划消息。

| HTTP 状态 | 含义与处理 |
| --- | --- |
| 200 | 返回 `{"ok":true}`，并发出 `session-removed` 事件 |
| 400 | `error=invalid_cleanup_request`，检查 JSON、字段和类型。查询参数中也不允许出现 `force` |
| 401 / 403 | 凭据无效或无权访问该窗口，403 的 `code` 为 `session_access_denied` |
| 404 | `code=session_not_found` 表示窗口已不存在。旧 Hub 也可能未提供此接口 |
| 409 | `error=session_changed`，窗口已变化、ID 已指向合并后的窗口或不再满足清理条件。刷新列表后重新确认 |
| 413 | 请求体超过 2,048 字节 |
| 503 | `code=hub_not_connected`，同步引擎尚未就绪 |

`DELETE /api/sessions/:id` 用于用户明确指定的手工删除，不要求确认快照，也没有上述置顶和待投递检查。活动窗口默认返回 409，显式传入 `force=true` 或 `force=1` 会先尝试归档。条件清理失败时不要自动改用手工删除，也不要自行换用新版本号重试。

### 执行回顾

`GET /api/activity` 接受 `since` 和 `until` 两个 Unix 毫秒时间戳，各为 1 至 15 位十进制数字。省略或留空时，`until` 取 Hub 当前时间，`since` 取 `until` 前 24 小时。区间 `[since, until)` 包含起点，不含终点。起点须早于终点，跨度最长 31 天，格式或范围错误返回 400。

[响应](src/sync/activityService.ts)保留 `since`、`until`、生成时间 `generatedAt` 和每个窗口的原始 `turns`、`waits` 端点。只有在查询时段内与轮次相交的审批或回答等待才会返回，缺少开始时间的旧请求不计时。`end: null` 表示尚无结束记录。客户端按查询边界裁剪，最晚计到 `generatedAt`。

同一窗口内，先合并重叠轮次，再扣除轮次内的等待。重叠的等待只扣一次。若一个 10 秒的轮次在第 1 至 4 秒等待审批、第 3 至 6 秒等待回答，两段合计等待 5 秒，执行 5 秒。不同窗口分开计算，并行时合计可能超过实际经过的时间。见[回顾与交接示例](../docs/anyharness/versions/v0.20.0/guides/activity.md)、[跨端样例](../shared/fixtures/activity/turns-and-waits.json)和[生成脚本](scripts/generate-activity-fixture.ts)。

<details>
<summary>消息、审批、机器、用量、文件和事件接口速查</summary>

### Messages (`src/web/routes/messages.ts`)

- `GET /api/sessions/:id/messages` 分页读取消息。较早记录用 `beforeAt` 和 `beforeSeq`，较新记录用 `afterAt` 和 `afterSeq`，游标字段成对传入。
- `GET /api/sessions/:id/messages/:messageId/context` 读取上下文。查询 Antigravity 完整输出时将末尾的 `context` 换成 `full-output`，查不到时返回 404。
- `POST /api/sessions/:id/messages` 发送消息。结果不明时，用 `POST /api/sessions/:id/messages/queued-state` 提交 `localIds` 核对排队、投递不明和已调用状态。
- `DELETE /api/sessions/:id/messages/:messageId` 取消排队。窗口支持即时引导时，可用 `POST /api/sessions/:id/messages/:messageId/steer` 将排队消息送入当前轮次。
- `POST /api/sessions/:id/messages/:messageId/retry` 仅用于用户明确重试投递不明的消息。不要自动重发。

### Permissions (`src/web/routes/permissions.ts`)

- `POST /api/sessions/:id/permissions/:requestId/approve` 对 DSH 发送 `{}` 或 `{"decision":"approved"}` 允许本次操作。
- `POST /api/sessions/:id/permissions/:requestId/deny` 对 DSH 发送 `{}` 或 `{"decision":"denied"}` 拒绝本次操作。仅在用户明确中止当前任务时发送 `{"decision":"abort"}`。
- DSH 不支持「会话内允许」或附带权限模式、工具列表、问答内容。Hub 会在转发前返回 400，保留待批请求。若返回 404 或 409，先刷新窗口和请求状态再操作。

### Machines (`src/web/routes/machines.ts`)

- `GET /api/machines` 列出在线机器，`PATCH /api/machines/:id` 设置或清除显示名称。
- `GET /api/machines/:id/agent-availability` 查询已安装或已配置的工具，`POST /api/machines/:id/spawn` 在该机器新建窗口。
- `POST /api/machines/:id/list-directory` 浏览 Runner 允许的目录，`POST /api/machines/:id/paths/exists` 批量检查路径是否存在。
- `POST /api/machines/:id/restart-runner` 请求重启 Runner，需要有可用的重启方式。

### Usage (`src/web/routes/usage.ts`)

- `GET /api/usage/summary` 仅对宿主的 `default` 命名空间开放，按[本机用量记录](src/sync/usageService.ts)汇总。`range` 支持 `today`、`7d`、`30d`、`all`，默认 `7d`。`timeZone` 默认 `UTC`。读取 Codex 历史文件时，Hub 对累计计数取增量，切勿把聊天里显示的多次累计数直接相加。

### Storage (`src/web/routes/storage.ts`)

- `GET /api/storage/sqlite` 返回 SQLite 主文件、WAL 和 SHM 的大小及旧消息数量，仅宿主的 `default` 命名空间可用。见[存储接口测试](src/web/routes/storage.test.ts)。

### Git/Files (`src/web/routes/git.ts`)

- `GET /api/sessions/:id/git-status` 查询 Git 状态，`GET /api/sessions/:id/git-diff-numstat` 按文件统计增删行数。
- `GET /api/sessions/:id/git-diff-file` 用 `path` 和 `staged` 读取单文件差异。仅在报告重命名的一侧附带 `originalPath`，两个路径都相对于会话目录。见[重命名样例](../shared/fixtures/git/rename.json)。
- `GET /api/sessions/:id/file` 读取文件内容，`GET /api/sessions/:id/files` 搜索文件，`GET /api/sessions/:id/directory` 浏览目录。

窗口不活跃或已归档时，上述只读操作可交给声明了 `workspace-file-access` 的匹配在线 Runner。Runner 读取允许目录内的当前文件，归档时不会另存工作区快照。

### Events (`src/web/routes/events.ts`)

- `GET /api/events` 订阅 SSE。重连时优先使用 `Last-Event-ID` 请求头，也可用 `lastEventId` 查询参数。先读取 `connection-changed` 事件的 `data.resume`。值为 `ok` 时接收补发事件，为 `gap` 时通过 REST 重新读取当前状态。
- `POST /api/visibility` 携带 `subscriptionId` 和 `visibility` 上报客户端可见状态。

</details>

<details>
<summary>SQLite 消息存储与离线维护</summary>

[消息编码](src/store/contentCodec.ts)对 Agent 消息中超长的字符串保留首尾，排队的用户输入原样投递。JSON 长度达到 256 个字符时尝试 zstd 压缩，仅在体积减小时存为 BLOB，其余以 TEXT 保存。见[编码测试](src/store/contentCodec.test.ts)。

离线维护前先停止 Hub 并备份数据库，核实目标文件后再操作。

- [压缩数据库](scripts/compact-db.ts)以只读方式打开源文件，另存压缩后的数据库。`--keep-oversized` 可保留超长的 Agent 输出。
- [批量删除会话](scripts/cleanup-sessions.ts)可按消息数、目录、首条消息或路径是否存在筛选。该脚本直接操作数据库，日常清理请使用[条件清理接口](#条件清理与手工删除)。

</details>
