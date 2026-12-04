# AnyHarness v0.8.0 分阶段执行手册（EXECUTION · 第二轮）

- **文档角色**：`v0.8.0`（三轮演进第 2 轮）第一实现权威与阶段门禁
- **触发口令**：用户说 **「开始第二轮」** 即直接从本文件首个非 `Done` 的 Stage 起步执行（先核验 `v0.7.0` 归档交接基线）。
- **状态**：Archived · 只读（Stage 0–2 全部签收，双端统一打包留待 v0.9.0 末期）
- **最近更新**：2026-12-03
- **渐进式披露铁律**：进入任一阶段前，**只读本文件对应 Stage 节**，并仅加载该 Stage 列出的 `PRD.md#anchor` 与 `DESIGN.md#anchor`（始终包含 `DESIGN.md#rl-all`）。

---

## 阶段总览与进度矩阵

| Stage | 阶段目标 | 必读切片 | 状态 |
|---|---|---|---|
| **Stage 0** | 原生 CLI（`agy`/`codex`/`dsh`）能力单源驱动、全链路 SSE 实时流式提速与 `@` 文件引用修复 | [PRD#fr-stage0](PRD.md#fr-stage0) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage0](DESIGN.md#arch-stage0) | Done |
| **Stage 1** | Codex 便携式 `[改动]` Diff 审查工作台 + 对话流 `Edit`/`MultiEdit` 工具卡片内联 Diff | [PRD#fr-stage1](PRD.md#fr-stage1) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage1](DESIGN.md#arch-stage1) | Done |
| **Stage 2** | 文件传输全链路原子化、字节级进度条、可取消/重试、统一缓存治理与 `v0.8.0` 回归归档（不含双端出包） | [PRD#fr-stage2](PRD.md#fr-stage2) · [PRD#nfr-all](PRD.md#nfr-all) · [DESIGN#rl-all](DESIGN.md#rl-all) · [DESIGN#arch-stage2](DESIGN.md#arch-stage2) | Done |

---

## Stage 0 · 原生 CLI 能力单源驱动与全链路 SSE 提速

- **必读切片**：`PRD.md#fr-stage0`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage0`
- **实施清单**：
  1. **统一能力目录契约**：在 `shared/src/*` 与 `android/core/protocol` 落地统一 `SessionCapabilities` 结构，收口碎片模型查询 RPC。
  2. **全链路流式提速**：改造 `agyHeadlessDriver` 实现 100ms 节流合帧实时吐字与 `tool ACTIVE` 立即推送；收紧 `codex` / `dsh` 节流窗口；Hub `SSEManager` / `SyncEngine` 支持流式中间帧同 ID 覆盖合并；消除 Android `MessageWindowStore` 冗余全量重拉。
  3. **三主力 CLI 深度映射**：
     - `agy`：动态 `agy models`、5 档 Effort、3 种 Mode（`accept-edits`/`auto`/`plan`）、`--sandbox`、MCP & 插件（含 `gdrive`）只读状态与健康检查，完成本机真链路实测；
     - `codex`：对齐动态目录、修复 `codex/shared/projection.ts` 的 `turn_diff`/`CodexPatch` 映射、接入原生 `codex login status` / `--device-auth`；
     - `dsh`：ACP 动态能力完整上报与标题同步接入。
  4. **Android 消费与交互修复**：`SessionCapabilityController` 单源驱动输入框内联胶囊与右上角浮层；修通 `agy`/`dsh` `@` 文件引用并按 `STEERING_SUPPORTED_FLAVORS` 精准控制 Steer。
- **Stage Exit Gate**：
  - `shared` / `cli` / `hub` `tsc --noEmit` 与 `bun test` 全绿（含 `agy` 实时吐字与 `ACTIVE` 工具推送单测）；
  - Android `:core:protocol`（含全部 Golden Fixtures）、`:core:data`、`:app` 编译与单测全绿；
  - 本机实测 `agy` / `codex` / `dsh` 至少各跑通 1 次真实流式回合与能力目录拉取，核验 `NFR-2.1` / `NFR-2.2`（LAN 流式推送 P95 ≤ 300ms、缓存命中 ≤ 50ms、零冗余 REST 重拉）。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 0：shared/Android 落地统一 SessionCapabilitiesCatalog 与 SteeringSupport；Hub 新增 upsertMessage 原地流式覆盖、SSEManager 同 message.id 重放环去重合并及 GET /api/sessions/:id/capabilities / execution-mode / sandbox / codex-device-auth；CLI 落地 agentCapabilities.ts 共享 TTL 缓存（agy models/mcp/plugin、codex login status/mcp/--device-auth、dsh ACP 能力与标题同步）、agyHeadlessDriver 100ms 实时吐字与 ACTIVE 工具立即推送（支持 --mode/--sandbox）、Codex 100ms 增量流与 turn_diff/CodexPatch 规范化、ACP/DSH 100-120ms 节流；Android SessionCapabilityController 单源消费统一能力目录，SessionConfigSheet 补齐执行模式/沙箱/只读扩展与认证健康状态，解锁 agy/dsh @ 文件引用，按 STEERING_SUPPORTED_FLAVORS 精准控制 Steer，MessageWindowStore 跳过中间流式帧冗余落盘，ToolBodies 修复 CodexPatch 渲染。验证：cli/hub tsc 0 error；Hub SSE/sessionHandlers 40/40 pass；CLI Vitest 70/70 + agyHeadlessDriver 3/3 pass；本机真链路实测 agy（8 模型/3 MCP/2 插件/缓存 0ms）与 codex（2 模型/ChatGPT 登录态）；Android :core:protocol:test（全套 Golden Fixtures）/:core:data:test/:app:compileDebugKotlin 全绿。`

---

## Stage 1 · Codex 便携式 Diff 审查与工具卡片内联 Diff

- **必读切片**：`PRD.md#fr-stage1`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage1`
- **实施清单**：
  1. 落地跨 Agent 通用 `DiffScope`（`LAST_TURN` / `UNCOMMITTED`）文件归集逻辑。
  2. 在 `android/core/protocol` 实现纯 Kotlin Intra-line Word Diff 算法；升级共享 `DiffView.kt` 支持默认软换行（偏好归位「设置 → 外观与阅读」）、左侧红绿竖条、词级高亮、轻量语法着色与 `N unmodified lines` 点击原地展开。
  3. 在 `feature/diff/` 落地 `DiffTopToolbar`、`DiffFileTreeSheet`（搜索 + 折叠目录树 + 跳转展开）、手风琴文件流与 `DiffReviewDraftBar`（行级 `+` 批注，支持单条回填或多条打包发送）。
  4. 升级 `ToolBodies.kt` 对 `Edit` / `MultiEdit` 及新版 `CodexPatch` 的内联红绿 Diff 渲染（保留历史 `CodexDiff` 兼容）。
- **Stage Exit Gate**：
  - Intra-line Word Diff、Hunk 间隙展开、批注格式化均具备纯 Kotlin JVM 单测并通过；
  - Android `:core:protocol` 与 `:app` 单测及编译全绿；
  - 超大文件与二进制文件安全降级验证通过（验证 `RL-6` 与 `NFR-2.3` 词级 Diff 后台计算及渲染耗时目标）。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 1：android/core/protocol 新增纯 Kotlin InlineWordDiff（词级 LCS 高亮 + >500 字符降级）、DiffGapExpander（N unmodified lines 间隙计算与按需切片）与 SyntheticDiffBuilder；升级共享 DiffView.kt 支持默认软换行（偏好归位「设置 → 外观与阅读」LocalDiffSoftWrapEnabled）、左侧红绿竖条、Dispatchers.Default 后台词级高亮与轻量语法着色、2000 行/二进制安全降级、间隙原地展开与行级选区 + 批注回调；feature/diff/ 落地 DiffScopeCollector（跨 Agent 上一轮/未提交范围归集）、DiffTopToolbar、DiffFileTreeSheet（搜索+折叠目录树+跳转展开）、DiffReviewDraftBar（单条回填/多条打包发送）及完整 SessionDiffPanel；ToolBodies.kt 升级 Edit/MultiEdit/CodexPatch 为内联红绿 Diff 并保留 CodexDiff 兼容。验证：Android :core:protocol:test（含 InlineWordDiffTest 与全套 Golden Fixtures）、:app:compileDebugKotlin、SessionDiffModelsTest、SessionDiffReviewTest 与 ChatViewModelInteractionTest 全部通过。`

---

## Stage 2 · 文件传输原子化、进度展示、缓存治理与 `v0.8.0` 归档

- **必读切片**：`PRD.md#fr-stage2`、`DESIGN.md#rl-all`、`DESIGN.md#arch-stage2`
- **实施清单**：
  1. **上传链路改造**：升级 `/api/sessions/:id/upload` 为低内存二进制流上传、关闭大帧 deflate 并独立设置 120s 超时；CLI `uploads.ts` 改 `.part`+`rename` 原子写、修 Windows 大小写路径校验与启动孤儿清扫；Android 接入 `ProgressRequestBody`、可取消、失败重试、EXIF 方向矫正与长文件名截断。
  2. **预览与生成媒体改造**：Hub 文件读接口补 `ETag`/`304` 与去二次拷贝；Android `FilePreviewCache` 改 `.tmp` 原子写 + 锁 + 移出主线程 IO + 字节上限 LRU，图片解码加 `inSampleSize`；`GeneratedMedia` 改可取消流式进度下载、补失败重试与图/视频/音频「保存到手机」；CLI 生成媒体改 LRU。
  3. **设置内统一存储治理**：在 Android「设置 → 存储与诊断」落地 6 目录统一统计与一键清理。
  4. **回归与归档**：执行全仓自动化测试回归，更新交接快照并将 `v0.8.0` 三件套归档为只读（双端统一出包留待第三轮 `v0.9.0` 末期）。
- **Stage Exit Gate**：
  - 新增单测覆盖：原子写/中途取消无残文件（`RL-7`）、Windows 路径大小写校验、`ETag/304` 命中、字节级进度与协程取消、6 目录缓存统计与清理，核验 `NFR-2.4`（上传内存峰值、主线程 0 IO 与 16 MiB LRU 上限）；
  - 全仓验证（`shared` / `cli` / `hub` / `desktop` / `android`）全绿，本地 `git diff` 干净；
  - `v0.8.0` 三件套归档只读，交接就绪等待触发「开始第三轮」。
- **Handoff Snapshot**：`2026-12-03 完成 Stage 2 并归档 v0.8.0：上传链路升级为低内存 multipart/form-data 二进制流（Hub 关闭 >256 KiB 默认 deflate 并设 120s 独立上传超时；CLI uploads.ts 改 .part + rename 原子落盘、0 字节支持、Windows 大小写路径前缀校验与启动孤儿清扫；Android 落地 ProgressRequestBody 流式分块进度、remove 即取消上传协程、失败一键重试、EXIF 方向矫正与 UTF-8 255 字节长文件名截断）；预览与生成媒体链路补齐 GET /sessions/:id/file ETag/304 与零二次拷贝，Android FilePreviewCache 改 .tmp 原子落盘 + 锁 + 16 MiB 内存字节上限 LRU，FileViewerViewModel 移出主线程 IO/解码并支持图片 inSampleSize 降采样，GeneratedMedia 改可取消 64 KiB 流式进度下载 + 一键重试 + 图/视频/音频保存到手机，CLI generatedImages 改真 LRU；Android 设置「存储与诊断」落地 6 目录 AppCacheInventory 统一扫描与一键清理。验证：shared/cli/hub tsc --noEmit 0 错；CLI uploads.atomic.test.ts（3/3）、Hub fileTransfer.stage2.test.ts + sseManager.streaming.test.ts（5/5）、Desktop config/network.test.cjs（23/23）、Android :core:protocol:test、:core:data:test 及 :app 目标单测（AppCacheInventoryTest、feature.diff.*、feature.files.*、feature.chat.attachments.*、GeneratedMediaTest）全部通过。v0.8.0 三件套已归档只读，就绪等待触发「开始第三轮」（v0.9.0）。`
