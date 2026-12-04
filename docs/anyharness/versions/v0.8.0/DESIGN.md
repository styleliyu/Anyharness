# AnyHarness v0.8.0 技术架构设计（DESIGN · 第二轮）

- **文档角色**：`v0.8.0`（三轮演进第 2 轮）技术架构、协议契约与刚性红线
- **触发口令**：**「开始第二轮」**
- **状态**：Archived · 只读
- **最近更新**：2026-12-03
- **渐进式阅读提示**：任何阶段实现均必须加载 `#rl-all`，并按 [EXECUTION.md](EXECUTION.md) 仅读取当前阶段对应的 `#arch-stageX` 切片。

---

## 1. 技术红线（Technical Red Lines，全阶段必读） {#rl-all}

| 编号 | 刚性红线 | 守卫方式 |
|---|---|---|
| **RL-1** | **纯本地 Git，严禁推送远端** | 所有变更与阶段提交仅保留在本地仓库。 |
| **RL-2** | **零凭证读写与日志脱敏** | 仅允许调用 CLI 原生只读状态命令（如 `codex login status`），严禁读取或拷贝任何原始 OAuth/API 凭证文件。 |
| **RL-3** | **纯 SSE 实时流，零高频 HTTP 轮询** | 实时流式吐字与工具状态均走 SSE 推送，禁止前端轮询拉取。 |
| **RL-4** | **原生 CLI 单源能力驱动，不造假开关** | 所有模型/档位/模式/权限/扩展均由 CLI 动态上报经 `@hapi/protocol` 透传；前端严禁展示底层不支持的空壳选项。 |
| **RL-5** | **流式合帧与背压保护** | CLI → Hub → 手机增量流采用 80–120ms 轻量节流合帧与同 ID 覆盖合并，严禁高频单 token 撑爆 SSE 256 条 / 2 MiB 重放环或导致 Compose 卡顿。 |
| **RL-6** | **只读 Diff 边界与防大文件卡死** | Diff 仅提供只读审查、上下文展开与引用/批注回对话，禁止移动端写文件或 Git 提交流；超长单文件或二进制文件安全截断降级。 |
| **RL-7** | **全链路原子落盘与零主线程大 IO** | 所有附件上传落盘、预览缓存与媒体下载一律走 `.part`/`.tmp` + 原子 `rename`，禁止直接覆盖写入；Android 磁盘读写与图片/Base64 解码严格在后台调度器执行。 |
| **RL-8** | **设置归位与代码扁平化** | 新增偏好（如 Diff 默认自动换行、统一缓存清理）严格归位至设置中心；延续早返回、单一职责与无硬编码 flavor 散落分叉要求。 |
| **RL-9** | **保持跨包契约与 Golden Fixtures 同步** | 扩展 `shared/src/*` 协议时同步更新 `android/core/protocol` 解析与全套 Golden Fixtures 单测。 |

---

## 2. Stage 0 架构 · CLI 单源能力目录与全链路 SSE 实时流 {#arch-stage0}

### 2.1 统一能力目录契约（收口 19 个碎片模型 RPC）
- 在 `shared/src/{schemas,types,modes}.ts` 与 `android/core/protocol` 定义统一 `SessionCapabilities` 结构（向后兼容历史字段）：
  - `models`: `{ id, label, group?, effortLevels? }[]`
  - `effortLevels`: `string[]`
  - `executionModes`: `{ id, label }[]`（如 AGY `accept-edits`/`auto`/`plan`，Codex `default`/`plan`）
  - `permissionModes`: 校准后当前 flavor 原生可用集合
  - `sandboxSupported`: `boolean`
  - `extensions`: `{ mcpServers, plugins, skillsCount?, authStatus?: { ok, provider, hint?, supportsDeviceAuth? } }`
- 在 CLI 与 Hub 层收口为统一的机器/会话级能力查询接口（如 `GetAgentCapabilities` / `GET /api/sessions/:id/capabilities`），淘汰冗余的按 flavor 复制粘贴的 10 套 TTL 缓存模板；保留三主力实现差异点：
  - `agy`：异步缓存探测 `agy models` / `agy mcp list` / `agy plugin list`，支持 `--mode accept-edits|auto|plan`、`--effort low|medium|high|xhigh|max`、`--sandbox`。
  - `codex`：对接 `codexAppServerClient` 动态目录，补充 `codex login status` 与受控 `codex login --device-auth`（仅回传验证 URL 与一次性设备码）；在 `cli/src/codex/shared/projection.ts` 补齐 `turn_diff` / `CodexPatch` 规范化输出。
  - `dsh`：在 `DshRemoteLauncher` 初始化完成时读取 ACP 全量 `availableModels` / `effortOptions` / `configOptions`，补齐 `registerAcpSessionTitleSync`。

### 2.2 全链路流式同步提速
- **`agy` 实时增量改造**：
  - 修改 `cli/src/agy/headless/{agyHeadlessDriver,agyNdjsonParser}.ts`：
    1. `planner-delta` 通过 100ms 节流器按稳定 `stepLocalId` 持续发送流式 upsert 快照，`isDone` 发送最终定稿；
    2. `tool` 的 `ACTIVE` 事件立即上报 `running` 态工具消息，`DONE` 到达时按同一 `callId` 原地更新结果。
- **Hub & Android 端增量合并**：
  - Hub `SyncEngine` / `SSEManager` 支持按 `localId` 对流式中间帧做同 ID 覆盖合并，避免中间态堆积写爆 SQLite 与 256 条重放环；
  - 收紧 `codex` / `dsh` 流式节流窗口至 80–120ms 档位；
  - 审计 Android `MessageWindowStore` 处理 `MessageReceived` / `SessionUpdated` 的增量路径，消除非必要 REST 全量重拉；
  - 在 `android/.../feature/chat/composer/Mentions.kt` 移除 `codex`/`copilot` 硬编码白名单，改为按会话文件搜索能力动态启用 `@` 提及；`SessionCapabilityController` 依据 `STEERING_SUPPORTED_FLAVORS` 精准控制 Steer 可见性。

---

## 3. Stage 1 架构 · Codex 便携式 Diff 审查与内联 Diff {#arch-stage1}

### 3.1 跨 Agent 通用「上一轮」范围与按需展开上下文
- **范围模型**：`DiffScope = LAST_TURN | UNCOMMITTED`。
- **「上一轮」文件追踪**：按优先级归集本轮变更路径：① CLI 原生回合 diff（如 Codex `turn_diff`）；② 该回合文件修改类工具调用提取的规范化相对路径；③ 兜底以回合开始时间戳结合工作区 `git status` 变更文件 mtime 过滤——确保 `agy` / `codex` / `dsh` 通用。
- **上下文原地展开**：根据相邻 Hunk 行号间隙自动生成 `N unmodified lines` 占位条；点击时利用 `FilesGateway` + `FilePreviewCache` 读取目标文件切片按需填充前后 20 行或全部未改行。

### 3.2 共享精细 Diff 渲染内核
- 在 `android/core/protocol/.../git/` 新增纯 Kotlin **Intra-line Word Diff** 算法（相邻删增行配对的轻量 LCS 词元切分，单行超阈值自动降级行级对比确保 60fps），并附完备 JVM 单测。
- 升级 `android/app/.../ui/components/DiffView.kt`：
  - 默认 `softWrap = true`（读取设置中心偏好，并支持工具栏临时一键切换横滑）；
  - 左侧固定宽实心红/绿竖条 + 行号槽 + 右侧自适应换行代码区（含轻量语法着色与深浅双层词级高亮）；
  - 行点击 / 连续多行选区回调，触发行级 `+` 批注入口。
- `ToolBodies.kt` 对 `Edit` / `MultiEdit`（及修复后的新版 `CodexPatch`）在 `Dispatchers.Default` 协程合成 `DiffFile` 后直接复用精简版 `DiffView`，同时保留历史 `CodexDiff` 渲染分支。

### 3.3 `feature/diff/` 组件装配
- `DiffTopToolbar`（`上一轮`/`未提交` 切换 + `+X -Y` + 全展/全折 + 自动换行 + 文件树按钮 + 刷新）；
- `DiffFileTreeSheet`（`ModalBottomSheet`：搜索过滤框 + 折叠目录树 + 单文件 `+X -Y`，点击回调跳转 `LazyColumn` 并展开目标文件）；
- `DiffReviewDraftBar`（批注草稿池：支持单条直接回填输入框，或暂存多条形成底部 `待发批注 (N)` 汇总条，一键组装为带 `文件路径:行号` 与改动片段的结构化审查意见发送）。

---

## 4. Stage 2 架构 · 文件传输原子化、进度与缓存治理 {#arch-stage2}

### 4.1 上传链路（Android → Hub → CLI）
- **流式/低内存化与超时对齐**：
  - 将 `POST /api/sessions/:id/upload` 升级为 `multipart/form-data` 二进制流上传（同步提供流式/分块转发至 CLI，关闭 `/cli` 大二进制帧 `perMessageDeflate` 压缩拖慢，独立设置大文件上传 RPC 超时至 120s），彻底消除 50 MiB 文件 200 MiB 峰值 RAM 与 30s 误超时；
  - Android 端使用自定义 `ProgressRequestBody` 向上暴露 `Flow<TransferProgress(bytesTransferred, totalBytes)>` 并支持 `Call.cancel()` 协程联动取消；
  - `AttachmentPreparer` 补充 EXIF 方向矫正、>255 字符文件名安全截断与 0 字节文件友好处理；`ComposerAttachments` 与 `CompactChatComposer` 统一支持失败重试与取消清理。
- **CLI 原子落盘与孤儿清扫**：
  - `cli/src/modules/common/handlers/uploads.ts` 写入 `<target>.<rand>.part` 后 `fs.rename` 原子落盘，失败/取消立即清理 `.part`；修复 Windows `isPathWithinUploadDir` 大小写不敏感比较；
  - CLI 启动时异步清扫超过 24h 且无活跃进程占用的 `<tmpdir>/hapi-blobs/*` 孤儿目录；Android 启动时异步清扫残留 `camera-*.jpg` 与孤立 `.part` 文件。

### 4.2 下载/预览与生成媒体链路（CLI → Hub → Android）
- **预览缓存原子化与 ETag/304**：
  - Hub `GET /api/sessions/:id/file` 基于 `size + mtimeMs`（或内容摘要）返回 `ETag` 并响应 `If-None-Match` → `304 Not Modified`，避免未改动文件重复全量传输；
  - Android `FilePreviewCache` 引入读写互斥锁 + `.tmp` 原子重命名 + 内存字节上限 LRU（如 16 MiB）；`FileViewerViewModel` 将缓存读取、JSON 解析、Base64 解码与带 `inSampleSize` 的图片解码全迁至 `Dispatchers.IO`/`Default`，并追踪取消 `contentJob` 消除并发竞态。
- **生成媒体进度、取消、重试与保存**：
  - `GeneratedMedia.kt` 改用可取消 OkHttp `enqueue` / `suspendCancellableCoroutine`（取消时立即 `call.cancel()`），64 KiB 流式读取循环内上报字节进度并检查 `ensureActive()`，写 `.part` 后使用 `Files.move(..., ATOMIC_MOVE, REPLACE_EXISTING)`；
  - `GeneratedImageBlockView.kt` 补齐进度指示、失败一键重试、以及 `IMAGE`/`VIDEO`/`AUDIO`/`FILE` 全类型「保存到手机」动作；取消 OkHttp 磁盘缓存对已落盘 `generated-media/` 的双份重复缓存；
  - CLI `generatedImages.ts` 改为 LRU 淘汰，Hub `git.ts` 移除多余 `Uint8Array.from(Buffer.from(...))` 二次拷贝。
- **统一存储管理**：在 Android「设置 → 存储与诊断」新增统一 `AppCacheInventory`，精确统计并支持一键清理全部 6 个缓存目录（`file_preview_cache`、`hub-images`、`generated-media`、`attachments`、`updates`、`text-exports`）。
