# 共享协议样例

这些 JSON 用于核对同一份数据在 CLI、Hub、Windows 桌面端和 Android 上的含义。修改协议时，从[共享数据结构](../src/schemas.ts)、[接口类型](../src/apiTypes.ts)和对应的生产代码入手，再看下表中的消费测试。

早期的聊天、会话补丁和分页样例来自 Web 客户端。维护者编写输入，由当时的实现计算预期结果。当前仓库已移除 Web、iOS 工程和原生成器，保留这些样例供回归对照。后续新增的会话、活动、Git 等案例有各自的输入和断言，维护时应区分手写案例、历史快照和从当前实现导出的数据。

## 哪些测试会读到样例

| 目录 | 覆盖内容 | 当前入口 |
| --- | --- | --- |
| [chat](chat/) | 消息解码、归并、权限请求与工具分组 | Android [消息解码](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/wire/FixtureDecodingTest.kt)和[聊天回放](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/chat/ChatFixtureTest.kt)遍历所有 JSON |
| [pagination](pagination/) | 分页请求、队列对账、消息窗口和已读位置 | Android [分页回放](../../android/core/data/src/test/kotlin/app/hapi/data/store/PaginationFixtureTest.kt)遍历所有 JSON |
| [activity](activity/) | 工作时段、等待区间、毫秒时间戳和显式空值 | Android [活动解码](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/wire/AgentActivityDecodingTest.kt)遍历所有 JSON。[桌面回顾](../../desktop/src/services/activity-review.test.cjs)和[手机活动页](../../android/app/src/test/kotlin/app/hapi/companion/feature/home/ComputerActivityTest.kt)指定读取 [turns-and-waits.json](activity/turns-and-waits.json) |
| [catalogs](catalogs/) | 历史模式表和当前会话能力 | [Shared 契约测试](../src/stage3Contract.test.ts)、[CLI 能力测试](../../cli/src/modules/common/agentCapabilities.test.ts)与 [Android 目录测试](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/catalog/CatalogTest.kt)按文件名读取 |
| [sessions](sessions/) | 子任务、失败提示、历史清理和服务档位 | 各用例分别接入生产端及消费端，入口见下文 |
| [git](git/) | [含空格与中文的重命名](git/rename.json)，核对旧路径、新路径、暂存状态和补丁 | [CLI](../../cli/src/modules/common/handlers/git.test.ts)、[Hub](../../hub/src/web/routes/gitRename.test.ts)、[Shared](../src/gitDiffFile.test.ts)、[Android](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/git/GitRenameTest.kt) |
| [sse](sse/) | 历史会话补丁的逐步判定和最终状态 | 当前 [Android 补丁测试](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/patch/SessionPatchingTest.kt)使用代码内案例，未逐文件回放此目录 |
| [push](push/) | [历史推送信封向量](push/envelope-v1.json) | 当前未找到直接加载该文件的测试。保留固定测试值，不在此存放真实推送载荷或凭据 |

### 会话案例

- [agent-runs.json](sessions/agent-runs.json) 的 `cases` 记录子任务事件序列。对照 [Codex 事件投影](../../cli/src/codex/shared/agentRuns.fixture.test.ts)和 [Android 子任务状态](../../android/app/src/test/kotlin/app/hapi/companion/feature/chat/AgentRunProjectionTest.kt)检查同一条任务从启动到结束的表现。
- [spawn-requests.json](sessions/spawn-requests.json) 的 `events` 关联发起请求与工具结果。核对 [CLI 输出](../../cli/src/codex/shared/projection.test.ts)、[首轮等待](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/chat/AgentFirstWaitTest.kt)和[启动参数展示](../../android/app/src/test/kotlin/app/hapi/companion/feature/chat/AgentLaunchRequestTest.kt)。
- [agent-failures.json](sessions/agent-failures.json) 将错误类型映射到用户可读提示。检查 [DeepSeek Harness](../../cli/src/dsh/dshRemoteLauncher.test.ts)、[Codex](../../cli/src/codex/shared/projection.test.ts)和 [Android 事件展示](../../android/app/src/test/kotlin/app/hapi/companion/feature/chat/blocks/TranscriptEventPresentationTest.kt)。
- [cleanup.json](sessions/cleanup.json) 保存会话 ID、请求与响应。时间戳、元数据版本、助手状态版本及内容修订号共同标记用户核对过的会话状态。检查 [Shared 请求校验](../src/apiTypes.test.ts)、[Hub 清理路由](../../hub/src/web/routes/sessions.cleanup.test.ts)和 [Android 请求](../../android/core/data/src/test/kotlin/app/hapi/data/api/HapiApiTest.kt)。
- [service-tier.json](sessions/service-tier.json) 包含会话、摘要、旧格式摘要和增量更新。核对 [Shared 摘要](../src/sessionSummary.test.ts)、[Hub 路由](../../hub/src/web/routes/sessions.serviceTier.test.ts)、[桌面会话](../../desktop/src/workspace-consistency.test.cjs)和 [Android 摘要更新](../../android/core/protocol/src/test/kotlin/app/hapi/protocol/wire/SummaryPatchingTest.kt)，尤其注意省略字段和显式 `null` 的区别。

### 模式表与实时能力

[modes.json](catalogs/modes.json) 来自 [modes.ts](../src/modes.ts)。`permissionModesByFlavor` 按助手保留 `mode`、`label`、`tone` 及顺序，`codexCollaborationModes` 记录 Codex 协作模式。[Shared 契约测试](../src/stage3Contract.test.ts)重建这两项，递归排序对象键，保留数组顺序，使用四空格缩进和结尾换行，逐字节比较文件。

[dsh-capabilities.json](catalogs/dsh-capabilities.json) 是 [CLI 能力函数](../../cli/src/modules/common/agentCapabilities.ts)返回的 `SessionCapabilitiesResponse`。历史会话仍可解码 `default`、`auto` 和 `plan`。当前 DeepSeek Harness 会话可选模型和推理强度，`permissionModes` 与 `executionModes` 必须显式为空数组，`currentExecutionMode` 必须为 `null`。单次审批与切换整场会话的权限模式分开验证。更新时使用 [CLI 测试](../../cli/src/modules/common/agentCapabilities.test.ts)中的模型、强度输入和固定 `fetchedAt`，同时核对会话和机器两条返回路径。

## 回放格式

[VERSION](VERSION) 当前值为 `1`。带 `fixtureVersion` 的回放文件沿用相应测试支持的版本。新增同格式案例沿用现有版本。改变文档结构或比较字段时，先核对读取端的版本检查并同步更新相关测试。目录表和部分手写案例直接保存接口对象，不额外套一层回放格式。

对象比较时保留值类型、显式 `null` 和缺失字段的区别，数组顺序参与比较。聊天和分页回放文件的 `name` 对应不带扩展名的文件名，`description` 说明场景。

### 聊天

参见[带附件的用户消息](chat/user-text-with-attachments.json)和[连续读取工具分组](chat/tool-group-consecutive-reads.json)。`input` 包含 `messages`、可为空的 `agentState` 和 `options.hasMoreMessages`。测试依次解码、归一化、归并并分组，按[投影实现](../../android/core/protocol/src/main/kotlin/app/hapi/protocol/chat/FixtureProjection.kt)比较 `expected` 的四项。

| 字段 | 比较内容 |
| --- | --- |
| `blocks` | 分组前的消息块，公共字段为 `kind`、`id`、`createdAt`，有调用时间时再带 `invokedAt` |
| `visibleBlocks` | 分组后的可见块。`tool-group` 保留 `firstToolId`、`lastToolId` 和有序 `tools` |
| `hasReadyEvent` | 是否消费过 `ready` 事件，该事件本身不生成消息块 |
| `latestUsage` | `null` 或含 `inputTokens`、`outputTokens`、`contextSize`、`contextWindow` 的对象，窗口大小可以为 `null` |

- 用户文本、助手文本、推理和 CLI 输出保留 `localId` 与 `text`，其中 `localId` 可以为 `null`。CLI 输出另带 `source`。附件保留 `id`、`filename`、`mimeType`、`size`、`path`。
- 审阅块保留 `review`，生成图片保留 `imageId`、`fileName`、`mimeType`，两者也保留 `localId`。助手事件保留 `event` 原始对象。
- `tool-call` 保留 `localId`、`tool` 和非空时的递归 `children`。`tool` 记录 `id`、`name`、`state` 以及存在的 `input`、`result`、`permission`。保留结果中的截断标记。权限记录含 `status` 和可选的 `mode`、`decision`、`allowedTools`、`answers`、`reason`。
- 预览地址、工具耗时、默认展开状态等展示细节不参与这份投影。

### 分页

[分页测试](../../android/core/data/src/test/kotlin/app/hapi/data/store/PaginationFixtureTest.kt)按 `ops` 顺序驱动真实的 [MessageWindowStore](../../android/core/data/src/main/kotlin/app/hapi/data/store/MessageWindowStore.kt)。网络步骤依次消费 `responses`，缺少或剩余响应都会失败。提供 `expectedRequests` 时，逐项比较请求参数和顺序。

| `op` | 关键断言 |
| --- | --- |
| `sync-tail` | 首页请求含 `limit`。追赶新消息时使用 `afterAt`、`afterSeq`、`epoch`、`limit` 和可为空的 `untilAt`、`untilSeq` |
| `fetch-older` | 用 `beforeAt`、`beforeSeq` 和 `limit` 请求旧页。检查 `expectedOutcome`。[纪元变化样例](pagination/older-page-epoch-mismatch-resets.json)还包含同一步触发的重新同步 |
| `sse-messages`、`append-optimistic`、`update-status` | 分别处理实时消息、本地待确认消息和发送状态。乐观消息自身不推进服务端游标 |
| `messages-consumed`、`message-cancelled`、`cancel-invoked` | 分别处理已调用、取消成功和取消时已被调用三种结果 |
| `queued-state` | 对照 `expectedCandidates`，按时间应用 `invoked`，再根据 `queuedLocalIds` 移除已删除项 |
| `set-view-mode` | 核对 `history` 与 `tail` 切换、裁剪及必要的重新同步 |

`expectedState` 比较有序 `messages`、`hasMore`、`epoch`、`viewMode`、`olderCursor`、`newestCursor` 和 `readThroughRevision`。游标为 `null` 或 `{at, seq}`。消息记录 `id`、`localId`、`seq`、`createdAt`、`queued`、`optimistic`，按实际值补充 `contentRevision`、`scheduledAt` 和 `status`。`invokedAt` 有缺失、显式 `null` 和时间戳三种状态。参见[已读位置与实时消息](pagination/read-receipt-latest-and-live-output.json)，内容修订号与位置序号分别维护。

### 会话补丁

从 `initialSession` 开始，按 `patches` 的到达顺序调用 [applySessionDetailPatch](../../android/core/protocol/src/main/kotlin/app/hapi/protocol/patch/SessionPatching.kt)。返回 `null` 时保留原会话并记录 `unchanged`，返回新会话时记录 `applied`。历史样例用 `expectedPatchResults` 逐步记录判定，用 `expectedSession` 记录最终状态。即使最终值相同，也要留意中间是否错误接受了旧补丁。

`metadata`、`agentState`、`todos` 和 `teamState` 只接收更高版本，缺失的后两项版本按零处理。清空 `teamState` 时保留新版本。`updatedAt` 与 `lastUserMessageAt` 不回退。另有[过期版本](sse/metadata-equal-version-dropped.json)、[短间隔保活](sse/keepalive-subminute-active-at-dropped.json)和[清空团队状态](sse/team-state-null-clear.json)等案例。新增场景时同步补上实际读取它的测试，或在现有补丁测试中明确断言。

## 更新与验证

1. 选取能重现问题的最小输入，使用虚构的路径、标识符和固定时间。手写协议案例应明确给出期望值，导出数据时固定会影响结果的时间和模型列表。
2. 对照生产端和消费端核实差异。预期变化时一起更新样例和断言，保留仍需读取的旧格式案例。按文件名读取的目录需要在相应测试中显式接入新文件。
3. 从仓库根目录按影响范围选择命令。[根脚本](../../package.json)提供各包的测试入口。CLI 测试的[全局初始化](../../cli/src/test/globalSetup.ts)会启动隔离的本地测试 Hub。Android 三个模块的单元测试通过 Gradle 注入 `hapi.fixtures.dir`，无需连接设备。

```powershell
bun run test:shared
bun run test:hub
bun run desktop:test
bun run --cwd cli test:win
.\android\gradlew.bat -p android :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest
git diff --check -- shared/fixtures
```

核对结果时记录实际运行的测试和涉及的样例。只检查 JSON 能否解析，无法证明生产端和消费端的行为一致。
