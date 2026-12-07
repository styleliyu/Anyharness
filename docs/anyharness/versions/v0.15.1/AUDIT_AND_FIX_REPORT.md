# AnyHarness v0.15.1 全量实机排查与架构修复交接报告

> **生成时间**：2026-12-07  
> **基线版本**：`v0.15.0 (versionCode = 15)` · 本地 Git `main @ dcbfd09c`（纯本地仓库，**严禁 `git push`**）  
> **报告定位**：供新对话窗口直接承接实施的**单一事实源交接文档**。包含全部 25 项实测/真机问题清单、现场取证、全链路代码与数据流根因、精确到文件行号的 6 大修复工作流蓝图，以及阶段 3 全量复测与发版验收标准。  
> **协作红线**：新窗口在用户明确说出**「开始工作」**之前，仅做方案讨论与答疑，**严禁提前改代码或重启进程**。

---

## 1. 测试基线与已确认正常模块（回归保护基线）

本轮在 **Windows 真实桌面环境（`D:\Tools\AnyHarnessDesktop\AnyHarness.exe` + 实机运行中 Antigravity 2.38 桌面端）+ 用户荣耀真机 + Android 15 Pixel 6 模拟器（`v0.15.0 (15)`）** 完成了全模块实机排查与底层数据库/磁盘取证。

以下功能实测**确认正常**，后续改动须保持零回归：
- **双通道测速与局域网自动切换**：局域网直连（`6ms · 极佳`）与公网中继自动竞速切换正常；
- **主题深浅色切换与持久化**：`宣纸暖白` / `炭墨暖黑` 杀进程重开后稳定持久化；
- **设置页基础诊断**：局域网 OTA 指纹核验、脱敏诊断包一键复制、Hub 存储空间看板（`Native-First`）、提醒与通知 6 档样式弹窗均正常；
- **Codex / DSH 基础链路**：新建窗口、正常回复、忙时队列撤回（`DELETE /messages/:localId`）、中途 `abort` 停止、归档/取消归档、删除与 30 秒墓碑防复活均正常；
- **灵动岛基础悬浮窗**：开启关注后后台悬浮胶囊正常展示，`⇄` 会话切换列表及 Agent 筛选正常。

---

## 2. 全部 25 项真实问题总账（实机测试 + 真机反馈合并去重）

### 2.1 P0 级（闪退崩溃 / 核心链路不可用）

| 编号 | 模块 | 现象与实测证据 | 归属工作流 |
|---|---|---|---|
| **B01** | Android 后台保活 | **【P0 闪退】** 后台任务启动时 `TaskWatchService` 抛出 `ForegroundServiceDidNotStartInTimeException` 直接把整个 App 炸退（`logcat` 实抓：`TaskWatchService.kt:588 ← AppGraph.kt:409`），同时 Android 15 日志告警 `Foreground service start for UID does not have any types`。 | 工作流 1 |
| **B02** | AGY 桌面桥接 & 队列 | **输出中发消息未排队、图文滞留电脑输入框却误报已发送**：电脑端正在生成时，手机发送图文直接被提前塞进电脑输入框，因停止按钮替代了发送按钮点不到，兜底空发 `Enter` 不报错导致谎报 `delivered: true`、手机显示“已发送”，电脑框里图文孤零零没发出去；上次失败残留的图片还会被下一条无关消息顺带发出去。 | 工作流 2 |
| **B03** | AGY 桌面桥接 | **电脑未发草稿被误发又还原 + 手机多行消息被截断**：电脑输入框留有草稿 `111` 时手机发两行字，结果电脑把 `111` 拼在手机首行一起发出去、第二行被彻底截断丢失、发完后 `111` 还留在电脑输入框里。 | 工作流 2 |
| **B04** | AGY 新建窗口 | **手机端新建 AGY 对话无法直连电脑桌面端**：新建 AGY 窗口直接跳过桌面桥接退化成孤立 CLI 会话（`PB EXISTS: false`），电脑端看不到新窗，且 `createConversation()` 还彻底丢弃了首条图片附件 `filePaths`。 | 工作流 2 |
| **B05** | 手机队列状态机 | **幽灵队列消息永久卡住不消退**：电脑 `hapi.db` 中所有消息均已打上 `invoked_at`（0 条未消费），但手机顶部仍一直挂着 `2 条队列消息` 消不掉。 | 工作流 3 |
| **B06** | 聊天发送体验 | **空闲态发送消息瞬间“被吞掉”闪烁**：发出的消息先从正文流消失，退出窗口重进才重新出现。 | 工作流 3 |

### 2.2 P1 级（数据错乱 / 重要功能缺失或失效）

| 编号 | 模块 | 现象与实测证据 | 归属工作流 |
|---|---|---|---|
| **B07** | 会话同步（CLI/Hub） | **5 个真实 AGY 历史会话（每个 300–570 步）被静默隐藏**：`hapi.db` 共 47 行，其中 5 个完整 AGY 会话被错误降级为 `localSessionMirror.messageCount = 0` 导致 Android 端彻底消失。 | 工作流 4 |
| **B08** | 会话同步（CLI/Hub） | **CLI 孤儿会话错误打上「本地桌面」徽标并被错误钉死**：无 `.pb` 的 CLI 会话（如 `你好`）显示 `本地桌面`，连带误触发桌面身份锁定。 | 工作流 4 |
| **B09** | AGY 权限对齐 | **AGY 权限未对齐电脑端三档且不双向同步**：Antigravity 2.38 桌面端真实权限为 `询问审查` / `智能体自主决定` / `无限制`；手机仅 2 档、桌面在 `无限制` 时手机仍显示 `请求审查` 且切换无法驱动桌面端。 | 工作流 2 |
| **B10** | 模型与思考强度面板 | **当前模型未勾选 + 重复两个「极高」+ 底部药丸原始字符串**：会话存 `gemini-4-neon-high` 匹配不到目录项 `gemini-4-neon` 导致全部单选框空选、思考强度落回「默认」、`xhigh` 和 `max` 都映射成「极高」出现双「极高」、底部药丸直接显示 `gemini-4-neon-me...`。 | 工作流 6 |
| **B11** | 灵动岛 | **悬浮胶囊不自动跟随正在运行的新任务**：后台有 Codex 正在运行（`thinking=true`）时，悬浮胶囊仍死死停在已停止的旧会话上，且单活跃任务时横滑切换失效。 | 工作流 1 |
| **B12** | 用量与额度（Hub/App） | **Token 缓存命中率算出 `1571.8%` + DSH 累计 0 + 缺 5h/周额度**：`Token 用量` 页输入 `44M`、缓存命中 `686M`、命中率 `1571.8%`；DSH 显示 `累计输入 0 · 输出 0`；窗口内缺少上下文 % 与 5h/一周额度查看（而 Codex 磁盘其实已有现成 `payload.rate_limits`）。 | 工作流 4 & 6 |
| **B13** | 聊天状态提示 | **AGY 休眠桌面会话误报「桌面端已断开 / 转后台 CLI 继续聊」**：Antigravity 桌面端明明正常运行，打开休眠态桌面会话却常驻红色/橙色断开横幅，顶部弹窗也报 `桌面直连已断开`。 | 工作流 6 |
| **B14** | 改动 Diff 页 | **「改动」页按系统返回键直接踢回工作台首页**：未拦截 `BackHandler`，侧滑返回直接退出整个聊天页而不是返回对话。 | 工作流 6 |
| **B15** | 窗口删除 | **活跃会话直接 `DELETE` 返回 `409`**：聊天页菜单和工作台「清理历史」批量清理未处理活跃会话删除冲突。 | 工作流 4 |
| **B16** | 设置页状态 | **离线/502 时状态矛盾 + 半成品「界面语言」假切换**：顶栏红条「正在重新连接…」时下方仍绿点显示 `Liyu · 在线`；语言切 English 后 95% 界面仍是中文（仅相对时间变英文）。 | 工作流 6 |

### 2.3 P2 级（高频交互体验、预览与视觉打磨）

| 编号 | 模块 | 现象与实测证据 | 归属工作流 |
|---|---|---|---|
| **B17** | 工作目录 & 新建窗口 | **新建弹窗夹带 `0 窗口` 空目录（如 `NEWGasCheck-push`）+ 缺少全部已有目录快捷选**：`自由对话（不绑定项目目录）` 芯片占半屏宽度，已有活跃目录未按近期排序列出。 | 工作流 5 |
| **B18** | 选择电脑目录弹窗 | **切目录时弹窗高度剧烈坍塌闪回 + 排版简陋难读**：每次点文件夹 `loading=true` 直接卸载 260dp 列表换成 1 行文字，几十毫秒闪缩又弹开。 | 工作流 5 |
| **B19** | 输入框图片预览 | **预览弹窗小、糊、遮挡输入框且不能切图**：点缩略图弹出模态 `Dialog` 显示 512px 模糊图、挡住键盘无法边看图边描述。需改为**输入框正上方非遮挡高清预览（1440px）+ 左右滑切 + 双指缩放**。 | 工作流 6 |
| **B20** | 已发气泡图片 | **已发消息里多张图竖向堆在文字下方刷屏**：需改为**图片在文字上方 + 紧凑 `72dp × 72dp` 方形小格子（一行最多 3 格）**，点击复用非遮挡高清预览器左右切图。 | 工作流 6 |
| **B21** | 助手消息末尾 | **每条回复下方的 `(i)` 图标点开弹窗只显示一行 `Model: ...` 多余**：去掉 `(i)` 与「消息详情」弹窗，直接用一行轻量浅灰小字显示格式化模型名。 | 工作流 6 |
| **B22** | 聊天输入框上方 | **删除「遇到限流？点此预约自动续跑 ×」横条**：正常聊天提到 `5h`/`限流` 即误触发广告横条，直接删除（保留 `+` 菜单手动限流续跑）。 | 工作流 6 |
| **B23** | 折叠工具组摘要 | **工具组摘要把 `\n` 剥掉反斜杠渲染成乱码 `n`**：如 `nif (Test-Path ...)"、n& $emu ...`。 | 工作流 6 |
| **B24** | 浅色弹窗状态栏 | **浅色模式（`宣纸暖白`）下 `ModalBottomSheet` / `Dialog` 状态栏变白底白字**：`DialogWindowProvider` 独立窗口未同步 `isAppearanceLightStatusBars = !isDark`。 | 工作流 6 |
| **B25** | 视觉主题统一 | **残留多处旧版浅绿底色芯片**：工作目录「全部」、工作台筛选条、新建弹窗「自由对话」、Token 用量「近 7 天」/说明横幅均继承了浅绿 `secondaryContainer`，需统一为暖陶土色系。 | 工作流 5 & 6 |

---

## 3. 六大架构工作流与精确代码级修复蓝图

---

### 工作流 1：Android P0 崩溃根治 + 灵动岛自动跟随（覆盖 B01、B11）

#### 根因剖析
1. **`TaskWatchService` 5 重 FGS 竞态导致 P0 闪退**：
   - `AppGraph.kt:261, 293-298, 319-330`：`mutableActiveHubGraph` 初始为 `null`，`startKeepAliveAndLocalAlerts()` 立即对 `null` 调用 `TaskWatchService.releaseKeepAlive()`（`TaskWatchService.kt:600` 调用 `startService(ACTION_RELEASE_KEEP_ALIVE)` 拉起服务）；毫秒后缓存会话到达，`AppGraph.kt:409` 调用 `ensureKeepAlive()`（`startForegroundService(ACTION_KEEP_ALIVE)`，AMS 标记 `fgRequired=true`）；随后 `ACTION_RELEASE_KEEP_ALIVE` 执行**裸 `stopSelf()`**（`TaskWatchService.kt:114`）直接销毁服务，导致排队的 `startForegroundService` 永远没来得及 `startForeground()` → **炸出 `ForegroundServiceDidNotStartInTimeException`**。
   - `TaskWatchService.kt` 中**全部 12 处 `stopSelf()`**（L105, 114, 124, 141, 147, 178, 196, 208, 218, 254, 309, 414）全为裸 `stopSelf()`；`TaskWatchService.stop()`（L634）直接调 `context.stopService()` 与 `TaskWatchRuntime.mutableTarget.value = null` 触发的 `AppGraph` 重拉 FGS 形成正面竞态；`HapiApp.kt:47-54` SafeMode 异步评估与 `appGraph.start()` 并发竞态。
   - `TaskWatchService.kt:181` 的 `if (!isForegroundStarted)` 在重复 `startForegroundService()` 时跳过 `startForeground()`；`AppGraph.kt:370-424` 未对 `shouldRunForegroundService` 做 `distinctUntilChanged()` 且未拦截后台拉起 FGS；`ACTION_KEEP_ALIVE` 返回 `START_STICKY`（L129）。
   - `ForegroundServiceTypeLoggerModule` 告警源于：一是 `startForeground` 没跑成功时类型为 `NONE`；二是 Android 14/15 AOSP 对 `specialUse` 本身 `convertFgsTypeToApiTypes` 返回空集（在 `startForeground` 成功执行时该日志为无害遥测）。
2. **灵动岛不跟随运行中任务**：
   - `TaskWatchService.kt:72, 211-225, 386-402` 的 `overlayTargetFlow` 静态锁死初始 `sessionId`；
   - `TaskWatchState.kt:116-120` 雷达仅统计 `pendingRequestsCount > 0`，完全忽略 `thinking == true`；
   - `CapsulePanel.kt:350` 判断 `if (activePeers.size > 1)`，当锁定的旧会话已停止、仅有 1 个新会话（如 Codex）活跃时 `activePeers.size == 1` 导致连手动横滑也切换不了。

#### 修复方案
- **`android/app/src/main/kotlin/app/hapi/companion/feature/taskwatch/TaskWatchService.kt`**：
  1. 在 `onStartCommand()` **最顶部**（任何分支和异常逻辑之前）：只要 `startedAsForeground || !isForegroundStarted`，立即用**零外部依赖、绝不抛异常的极简保底通知**调用 `startForeground(ID, minimalBootstrapNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)`（API 34+），随后再异步/常规 `notify()` 升级成完整通知。
  2. 增加伴生原子标志 `@Volatile var isRunning: Boolean = false`（`onCreate` 置 `true`、`onDestroy` 置 `false`）；**彻底移除 `context.stopService()` 与所有裸 `stopSelf()`**：
     - 服务未运行时，`releaseKeepAlive()` / `stop()` 直接 `return`（**绝不再用 `startService()` 去拉起一个没运行的服务来关它**）；
     - 服务运行时，通过 `ACTION_RELEASE_KEEP_ALIVE` / `ACTION_STOP` 进入 `onStartCommand()`，调用 `stopForeground(STOP_FOREGROUND_REMOVE)` + `stopSelf(startId)`。
  3. `ACTION_KEEP_ALIVE` 改为返回 `START_NOT_STICKY`；实现 Android 15 `onTimeout(startId: Int, fgsType: Int)` 安全降级停止。
  4. `WatchTarget` 新增 `autoFollow: Boolean = true`（用户通过 `⇄` 手动指定会话后置 `false`）。在 `monitorFocusedSession()` 中监听 `store.sessions`，按优先级 **`待审批 > 执行中 > 活跃闲置`**，当当前关注会话已停止/闲置且胶囊未展开打字时，自动平滑将 `overlayTargetFlow` 切换到新的待审批或执行中会话。
- **`android/app/src/main/kotlin/app/hapi/companion/di/AppGraph.kt` + `HapiApp.kt`**：
  1. `HapiApp.kt` 先等待 `evaluateSafeModeOnLaunch()` 完成再启动 `startKeepAliveAndLocalAlerts()`；
  2. `AppGraph.kt:319` 跳过初始未加载的 `hub == null` 占位（仅在之前确实有 `hub` 变更为 `null` 时才 `releaseKeepAlive`）；
  3. `AppGraph.kt:370-424` 对 `(hub.hubUrl, decision.shouldRunForegroundService)` 加 `distinctUntilChanged()` 边沿触发；当 `!foreground && !TaskWatchService.isRunning` 时不盲目后台强拉 FGS，改为记录待保活状态在回到前台或显式手势时启动。
- **`TaskWatchState.kt` + `CapsulePanel.kt`**：
  1. `TaskWatchState` 新增 `otherRunningCount` / `otherRunningSessionId`；
  2. `CapsulePanel.kt:350` 将 `activePeers.size > 1` 改为 `activePeers.any { it.id != model.sessionId }`。

---

### 工作流 2：AGY 桌面 CDP 桥接原子化、草稿真隔离、多行不截断与权限三档双向同步（覆盖 B02、B03、B04、B09）

#### 根因剖析
1. **新建窗口跳过桌面 & 丢弃附件**：
   - `cli/src/agy/headless/agyHeadlessDriver.ts:487-491`：`if (!this.conversationId) return this.isPinnedDesktopConversation()` → 新建会话无 `conversationId` 恒返回 `false`，直接走 CLI 无头模式。
   - `cli/src/agy/headless/agyHeadlessDriver.ts:546`：连接成功即写入 `bridgeTarget: 'antigravity-desktop'`，过早锁定会话。
   - `cli/src/transports/cdp/electronCdpTransport.ts:1149-1294`：`createConversation()` 完全忽略了 `options.filePaths`，且 `L1222` 跳过纯图首条消息。
2. **输出中抢跑注入 + 误判已发送 + 串图**：
   - `agyHeadlessDriver.ts:925` 固定 `4.5s` 宽限结算定时器、`L34` 过短 `350ms` 思考后结算、`L769` 审批未取消结算定时器；且 `createConversationFromMobile()` 先发消息再装 Observer，初始 `lastThinkingState = true` 导致永远不触发 `turn_state: 'started'`。
   - `electronCdpTransport.ts:546-552`：`MutationObserver` 仅挂在 `messageListRoot` 且**不含 `attributes`**，当 `[data-testid="agent-input-box"]`（含 `input-cancel-button`）位于消息列表外时，停止按钮消失根本不触发事件；`L345` `isVisible` 漏查 `opacity === 0`。
   - `electronCdpTransport.ts:1046-1140`：`injectPrompt()` 注入前**无空闲栅栏**；`attachFiles()` 在 `400ms` 默认超时（`cdpClient.ts:8`）下跑 `DOM.getDocument({ depth: -1, pierce: true })` 极易超时，又被 `agyCdpBridge.ts:370-384` 统统误判为 `CDP_DISCONNECTED` 拆掉健康连接；点不到 `sendButton` 时兜底 `sendViaEnter()` 不报错且**无发送后清空核验**，谎报 `delivered: true`！
3. **草稿 `111` 隔离失败 + 多行 `\n` 截断**：
   - `electronCdpTransport.ts:1018-1044`：`readAndClearComposerDraft()` 用 `document.querySelector`（未过滤可见节点）+ `document.execCommand('delete')`（Lexical 富文本编辑器不认，导致 `111` 根本没清掉，发完又被 `L1127` 还原一遍，且恢复未包在 `try/finally` 里）。
   - `electronCdpTransport.ts:1084`：`Input.insertText(text)` 直接发送包含 `\n` 的多行文本，Lexical 遇到原始 `\n` 截断第二行或提前触发提交。
4. **权限三档缺失与未联动**：
   - Antigravity 2.38 桌面端实测 `[data-testid="permissions-selector-trigger"]` 真实三档为：**`询问审查` (`Ask for review` / `request-review`)**、**`智能体自主决定` (`Agent decides` / `agent-decides`)**、**`无限制` (`Turbo` / `Unrestricted` / `always-proceed`)**。
   - `shared/src/modes.ts:22` 只有 2 档；`runAgy.ts:134-185` 改配置未通知 `AgyHeadlessDriver`；`shared/src/schemas.ts:217` 已声明 `agyDesktopPermissionLabel` 但全库 0 读写。

#### 修复方案
- **协议层（`shared/src/modes.ts` + `shared/src/agyModels.ts` + `android/core/protocol/.../Modes.kt` + 对应单测）**：
  1. `AGY_PERMISSION_MODES` 扩为 `['request-review', 'agent-decides', 'always-proceed'] as const`，补齐 `PERMISSION_MODES` / `LABELS` / `TONES`；Android `Modes.kt` 新增 `PermissionMode.AgentDecides("agent-decides")` 并更新 `PermissionModes.AGY` 与 `CatalogTest.kt`；
  2. `shared/src/agyModels.ts` 增加展示名 ↔ wire ID 双向解析 helper，统一 `agySelectedModel` 存规范化 wire ID。
- **CDP 传输层（`electronCdpTransport.ts` + `cdpSelectors.ts` + `selectorSchema.ts`）**：
  1. **选择器集中管理与 mtime 缓存**：把 `composerRoot`、`modelSelectorTrigger`、`permissionsSelectorTrigger`、`permissionsMenuContainer`、`permissionsMenuItem`、`fileInput`、`newConversationButton`、`projectNewConversationButton` 纳入 `selectorSchema.ts`（可选字段）与 `cdpSelectors.ts`，按 `mtimeMs` 缓存热加载。
  2. **双作用域 Observer + 空闲栅栏**：同时监听 `messageListRoot` 与 `composerRoot`（含 `attributes`）；`buildDomSnapshotScript` 统一校验 `opacity === 0`；新增 `readTurnBusyState()` 与 `waitForComposerIdle(timeoutMs)`（`input-cancel-button` 不可见且 `sendButton`/编辑器可交互后才允许动输入框）。
  3. **零超时精准挂载 + 附件回滚**：`attachFiles()` 改用 `Runtime.evaluate(returnByValue:false)` 定位 `[data-testid="agent-input-box"] input[type="file"]` → `DOM.setFileInputFiles({ objectId, files })`（显式 `timeoutMs >= 3000`），并实现 `clearComposerAttachments()`（触发器移除按钮 + 清空 file input），提交失败时立刻回滚清理，杜绝孤儿图污染下条消息。
  4. **Lexical 草稿真隔离 + 多行 `Shift+Enter` + 提交后核验**：
     - `readAndClearComposerDraft()` 仅操作可见唯一输入框，改用 CDP 真实按键 `Ctrl+A` + `Backspace` 清空并二次校验文本为空；外层 `try/finally` 仅在确认清空且发送完成后还原草稿；
     - 多行文本按 `\r?\n` 拆行，逐行 `Input.insertText(line)`，行间派发 **`Shift+Enter`**（`modifiers: 8`，`timeoutMs >= 3000`）；
     - 抽出共用 `focusInjectAndSubmit({ text, filePaths, submitMode })` 给 `injectPrompt()` 和 `createConversation()` 共同调用；
     - 轮询 `sendButton` 可点（探针模式绝不误发 `ui_mismatch`），提交后**必做清空核验**（输入框已清空 OR `input-cancel-button` 出现 OR `userMessages` 增长）；未清空则清理本次桥接残留并抛 `BRIDGE_SUBMIT_UNCONFIRMED`，绝不谎报 `delivered: true`！
  5. **权限三档 CDP 读写**：实现 `readPermissionTriggerLabel()` 与 `selectPermissionPreset(matchers)`（检查是否已选中 → 点触发器 → 等菜单弹出 → 严格唯一匹配中英双语文案 → 读回二次校验；运行期间桌面禁用权限切换时优雅返回明确提示）。
- **桥接与驱动层（`agyCdpBridge.ts` + `agyHeadlessDriver.ts` + `session.ts` + `runAgy.ts`）**：
  1. `shouldPreferDesktopBridge()` 在 `!this.conversationId` 时默认优先走桌面桥接 `createConversationFromMobile()`；延迟写入 `bridgeTarget` 直到桌面会话实际附着/创建成功；`isCliOnlyAgyConversation()` 改用 `this.homeDir`；
  2. `startStreamObserver()` 返回初始 `thinking` 状态；结算定时器到期前先调用 `readTurnBusyState()` 复核，仍在生成或待审批则续期；`approval_request` 立即取消结算定时器；
  3. `agyCdpBridge.ts` 按 `transport.isConnected` 严格区分 `CDP_DISCONNECTED` 与 `BRIDGE_INPUT_FAILED`/`BRIDGE_SUBMIT_UNCONFIRMED`，附件或提交失败不拆健康连接；
  4. `AgySession` 增加 `onConfigChange` 钩子：`runAgy.ts` 收到移动端权限/模型变更即通知 Driver 驱动桌面端；连接/切窗/回合结束时双向同步桌面最新 `permissionMode`、`agyDesktopPermissionLabel` 与规范化 `agySelectedModel`。

---

### 工作流 3：手机队列状态机闭环（覆盖 B05、B06）

#### 根因剖析
1. **幽灵队列不消退**：`WindowMessage.isQueuedForInvocation` 仅看 `hasExplicitNullInvokedAt`；若 `messages-consumed` 在页面关闭/SSE 瞬断期间错过，`applyLatestResponse()`（`MessageWindowLogic.kt:277`）永久保留 `isOptimistic` 行，`trimPreservingQueued()` 永久豁免淘汰；而 `reconcileQueuedState()` 仅在 `resume: gap` 或取消冲突时触发，不在 `thinking: true→false`、`retry()` 或 `resume: ok` 后运行，且 `isQueuedReconcileCandidate()` 漏掉了 `Sending`/`Indeterminate` 乐观行。
2. **`POST` 返回覆写 `Sent → Queued`**：`ChatQueueController.kt:419` 在 HTTP 返回后无条件调用 `store.updateStatus(localId, successStatus())`，而 `successStatus()` 此时读到 SSE 推来的 `thinking == true` 返回 `Queued`，`MessageWindowLogic.updateStatus()`（L553）无单调性检查，把已被 `messages-consumed` 标为 `Sent` 的行回写成 `Queued`。
3. **空闲发送瞬间“被吞掉”闪烁**：`buildOptimisticMessage()`（`WindowMessage.kt:159`）对空闲即时发送也填 `invokedAt = Present(null)`，`ChatViewModel.kt:998` 的 `visibleMessages = window.messages.filter { !it.isQueuedForInvocation }` 立刻把它从正文流藏掉，直到异步 SSE 回执到达才冒出来。

#### 修复方案
- **`android/core/protocol/.../MessageWindowLogic.kt`**：
  1. `updateStatus()` 严格单调：若行当前已是 `MessageStatus.Sent` 或 `invokedAtOrNull != null`，禁止回写为 `Sending`/`Queued`/`Indeterminate`；
  2. `isQueuedReconcileCandidate()` 放行 `Indeterminate` 及非发送中的 `Sending` 乐观行；
  3. 保持 `shared/fixtures` 黄金分页测试 100% 通过（不破坏协议层既有契约）。
- **`ChatQueueController.kt` + `ChatViewModel.kt`**：
  1. `performSend()` 在 `api.sendMessage()` **之前**快照 `val wasThinkingBeforeSend = isSessionThinking()`，不拿发完后的 racy 状态去覆盖；
  2. UI 列表分区优化：对于空闲即时发送的乐观行（`isOptimistic && (status == Sending || status == Sent) && scheduledAt == null && !wasThinkingBeforeSend`），**直接保留在正文流 `visibleMessages`**，绝不隐藏或跳进顶部队列条（彻底消除发送瞬间被吞闪烁）；
  3. 增加自愈对账触发点：`session.thinking` 由 `true → false` 且 `queuedRows.isNotEmpty()` 时、`ChatViewModel.retry()` 时、以及任意 `syncTail()` 完成后仍有队列候选时，自动调用 `store.reconcileQueuedState()` 核销幽灵行。

---

### 工作流 4：Hub 会话扫描、删除与 Token/5h 周额度数据流（覆盖 B07、B08、B12、B15）

#### 根因剖析
1. **5 个真实 AGY 会话误藏**：`cli/src/modules/common/localAgentSessions.ts:223-224` 执行 `SELECT DISTINCT conversation_id FROM conversations_fts WHERE archived = 1`，而 `conversations_fts` 同一 `conversation_id` 有多行历史记录（如 7 行 `archived=0` + 1 行历史 `archived=1`），误将 5 个 300–570 步的活跃会话剔除并被 `localSessionSync.ts:233-253` 降级为 `messageCount = 0`。
2. **CLI 会话误标「本地桌面」**：`defaultAgyHomes()`（`localAgentSessions.ts:128`）先扫 `~/.gemini/antigravity` 再扫 `~/.gemini/antigravity-cli`；桌面端 `conversation_summaries.db` 含无实体 `.pb/.db/brain` 的幽灵记录，与 CLI 记录时间戳相同时 `upsert()`（L582）严格 `<` 让幽灵 `local-gui` 胜出，随后 `localSessionSync.ts:97` 将错误 `sessionOrigin` 永久固化。
3. **`1571.8%` 缓存命中率 + DSH 累计 0 + 5h/周额度缺失**：
   - AGY `transcript.jsonl` 的 `input_tokens` **不含** `cache_read_tokens`，Codex/DSH **包含**；`usageService.ts:293-312, 402-412` 全按 inclusive 处理，导致 AGY 缓存读被从 `totalTokens` 丢弃、未缓存 token 被钳成 0、`UsageMath.cacheHitRate()`（`UsageMath.kt:48`）算出 `1571.8%`；
   - `.dshw-usage.json` 只有人民币余额/消费字段无 token 字段，而 DSH 实时 ACP 用量发的是 `info.total` + `info.modelContextWindow`，`usageService.ts:151, 158` 只读 `info.last` 导致 DSH 实时用量全被丢弃，`dshRemoteLauncher.ts:385` 也未传 `model`；
   - `~/.codex/sessions/**/*.jsonl` 每条 `token_count` 均已自带 `payload.rate_limits`（`primary` 300 分钟 5h 窗口 + `secondary` 10080 分钟 7 天周窗口 + `resets_at`），`extractCodexFileUsage()`（`usageService.ts:225-267`）完全没采集。
4. **活跃会话删除 409**：`hub/src/web/routes/sessions.ts:1562` 拒绝直接删除活跃会话；Android `ChatScreen.kt:1261` 未判断 `!header.active`，`WorkbenchTab.kt:790` 批量清理也未过滤 `!it.active`。

#### 修复方案
- **`cli/src/modules/common/localAgentSessions.ts` + `hub/src/sync/localSessionSync.ts`**：
  1. FTS 归档查询改为 `GROUP BY conversation_id HAVING MIN(COALESCE(archived, 0)) = 1`；
  2. `scanSingleAgyHome()` 校验本地实体文件（`conversations/<id>.db` / `.pb` / `brain/<id>`），无实体文件的幽灵索引跳过（或权重低于实体记录），确保仅桌面实体归 `local-gui`、仅 CLI 实体归 `local-cli`；
  3. `localSessionSync.ts` 允许刷新非活跃镜像的 `sessionOrigin` 与 `localSessionMirror.file`，重扫出现时清除误标的 `messageCount: 0`，并清理/过滤死掉的 0 消息空壳镜像。
- **`hub/src/sync/usageService.ts` + `cli/src/dsh/dshRemoteLauncher.ts` + `shared/src/apiTypes.ts` + `UsageApi.kt` + `UsageMath.kt`**：
  1. `extractAgyFileUsage()` 统一归一化 `inputTokens = uncachedInput + cacheReadTokens + cacheCreationTokens`；Android `UsageMath.cacheHitRate()` 加防御分母并 `coerceIn(0.0, 100.0)`；
  2. `recordLiveUsageEvent()` 兼容读取 `info.total` 与 `info.modelContextWindow`，`dshRemoteLauncher.ts:385` 透传当前 `model`；DSH 账本无 token 时在 `UsageScreen.kt:227` 隐藏无意义的 `累计输入 0 · 输出 0`，改展示余额/今日花费与近 7 日花费；
  3. `extractCodexFileUsage()` 提取全量 Codex 日志中时间戳最新的 `payload.rate_limits`，在 `/api/usage/summary` 中返回可选字段 `quotaWindows`（含 `agent`、`label`、`usedPercent`、`windowMinutes`、`resetsAt`、`planType`），同步到 `UsageApi.kt`。
- **`hub/src/web/routes/sessions.ts` + `ChatScreen.kt` + `WorkbenchTab.kt`**：
  1. `DELETE /api/sessions/:id` 支持 `?force=true`（服务端原子先归档停机再删除并写墓碑）；
  2. `ChatScreen.kt` 对活跃会话提供「停止并删除」（调用 `force=true`），`WorkbenchTab.kt:790` 批量清理严格增加 `&& !it.active`。

---

### 工作流 5：工作目录、新建窗口快捷目录 & 「选择电脑目录」零闪回重构（覆盖 B17、B18、B25）

#### 根因剖析
- `QuickNewWindowSheet.kt:90-156` 绕开 `buildDirectoryGrouping`，把含 0 窗口的 `workspaceRoots`（`NEWGasCheck-push` 等）全部平铺进快捷栏，且 `"自由对话（不绑定项目目录）"` 占去半屏宽度；
- `MachineFolderBrowserDialog`（`QuickNewWindowSheet.kt:485-605`）每次切换目录设 `loading = true` 并直接卸载 `260dp` `LazyColumn`，导致对话框高度骤缩闪回；
- `Theme.kt:24` 定义浅绿 `secondaryContainer = 0xFFE3ECE4`，导致 `DirectoriesTab` / `WorkbenchTab` / `QuickNewWindowSheet` / `UsageScreen` 中未传自定义 `colors` 的 `FilterChip` / `SegmentedButton` 全部发绿。

#### 修复方案
- **`QuickNewWindowSheet.kt`**：
  1. 复用 `buildDirectoryGrouping(projects, sessions, machines)`，过滤出全部**有真实会话的非空目录**按最近活跃时间倒序横向排布（绝不硬编码、不夹带 0 窗口目录）；将 `自由对话（不绑定项目目录）` 精简为紧凑药丸 **`自由对话`**（完整说明挪入副标题行）；
  2. **重构 `MachineFolderBrowserDialog`（零闪回 + 现代文件浏览体验）**：
     - 列表容器固定高度 `320.dp`（外框永不缩水跳动）；
     - 切目录时**保留旧目录列表不清空**，异步返回后原子替换；仅当加载耗时超过 `150ms` 才在列表顶部浮现 `2.dp` 细 `LinearProgressIndicator`；
     - 顶部改为紧凑路径面包屑 + 固定占位「↑ 上级」按钮（根目录置灰不消失）+ 快捷目录过滤输入框；列表项改为「文件夹图标 + 清晰单行目录名 + `Git` 轻标签 + `›`」紧凑分隔行。
- **全站清除浅绿残留**：统一抽公用暖陶土芯片色 helper，应用到 `DirectoriesTab.kt:262`、`QuickNewWindowSheet.kt:283`、`WorkbenchTab.kt:284-308`、`UsageScreen.kt:113, 139`。

---

### 工作流 6：聊天全套体验打磨、全局浅色弹窗状态栏与设置页诚实化（覆盖 B10、B12、B13、B14、B16、B19–B24）

| 子项 | 涉及文件 | 精确修法 |
|---|---|---|
| **输入框上方非遮挡高清预览 + 已发气泡小格子互通（B19、B20）** | `AttachmentPolicy.kt`、`AttachmentPreparer.kt`、`ComposerAttachments.kt`、`AttachmentThumbnails.kt`、`ChatComposer.kt`、`ChatScreen.kt`、`UserTextBlockView.kt` | ① 新增 `HIGH_RES_PREVIEW_MAX_DIMENSION = 1440`（仅存本地内存 `highResPreviewBytes`，绝不进 wire `previewUrl`，后台线程解码）；② 删除 `ChatComposer.kt:558-591` 遮挡模态 `Dialog`，把预览状态提升到 `ChatScreen`，在 `ChatComposer` 正上方用非遮挡 `AnimatedVisibility` 面板渲染高清大图：`HorizontalPager` 左右滑切（放大时锁定翻页防冲突）+ `<` `1 / N` `>` 导航 + 双指缩放/双击放大 + `×` 关闭 + `BackHandler`，底部输入框与键盘全程可打字；③ `UserTextBlockView.kt:67-85` 将已发消息的图片移到**文字上方**，改为 `FlowRow(maxItemsInEachRow = 3)` 的 `72dp × 72dp` 圆角方形缩略图格，点击同样唤起上述非遮挡高清预览面板（同条消息多图左右切 + 边看边打字）。 |
| **模型/思考强度/权限面板（B10、B09）** | `SessionCapabilityController.kt`、`SessionConfigSheet.kt`、`ModelLabelFormatter.kt`、`ChatScreen.kt` | ① 拆分 AGY 复合 slug（`gemini-4-neon-high` → 基础模型 `gemini-4-neon` + 思考强度 `high`），修复单选框勾选与思考强度默认选中；② `SessionCapabilityController.kt:536` 区分 `"xhigh" -> "极高"` / `"max" -> "最高"` 并去重；③ 增强 `ModelLabelFormatter` 美化 `gemini-*`/`claude-*`/`gpt-*` 药丸文案（如 `Gemini 4 Neon · 高`）；④ 统一 AGY 权限三档文案 `询问审查 / 智能体自主决定 / 无限制`，修复 `SessionConfigSheet.kt:156` 在 `null/default` 时不勾选的 bug。 |
| **窗口内上下文 & 5h/周额度卡片（B12）** | `ChatScreen.kt`（`WindowStatusPopover` L1007–1267） | 替换纯文字 `ctxLabel` 为顶部紧凑卡片：Row 1 展示当前会话上下文进度条（`usedPercent%` + 已用/上限）；Row 2 懒加载缓存 `/api/usage/summary`（60s TTL），展示 Codex 5h/周额度进度条与重置倒计时（或 DSH 余额与今日花费），无数据时优雅隐藏不显示假 0。 |
| **假断开横幅 / Diff 返回 / 去限流条 / 工具摘要 / 模型小字（B13、B14、B21–B23）** | `ChatScreen.kt`、`ToolGroupBlockView.kt`、`ChatTranscript.kt` | ① `ChatScreen.kt:541-548` 休眠桌面会话不弹 `BridgeDisconnectedBar`，`WindowStatusPopover` 改中性 `桌面同步 · 待唤醒`；② `ChatScreen.kt:190` 增加 `BackHandler(enabled = showChangesTab \|\| chatSearchOpen)`，顶栏返回键同步先退回对话；③ 删除 `ChatScreen.kt:551-567` `CooldownAutoHintPill` 自动横条（保留 `+` 菜单手动限流续跑）；④ `ToolGroupBlockView.kt:49-69` 分桶格式化，`commandTargets` 规范化 `\\n` 为空格而不执行 `.substringAfterLast('\\')`；⑤ `ChatTranscript.kt:274-286` 移除 `(i)` 图标与 `消息详情` 弹窗，直接渲染轻量浅灰小字格式化模型名。 |
| **浅色弹窗状态栏 + 设置页诚实化（B24、B16）** | 新建 `SyncDialogSystemBars.kt` + 全部 9 处 `ModalBottomSheet` & 自定义 `Dialog`、`HomeScreen.kt`、`UnifiedSettingsTab.kt` | ① 新增 `SyncDialogSystemBars()`（通过 `DialogWindowProvider` 同步 `isAppearanceLightStatusBars/NavigationBars = !MaterialTheme.hapi.isDark`）与薄包装 `HapiModalBottomSheet` 替换全站 9 处 sheet 及自定义弹窗；② `HomeScreen.kt:115` + `UnifiedSettingsTab.kt` 联合检查 `Global SSE Connected` 与重连状态，呈现三态 `在线 / 重连中 / 离线`；③ 隐藏未完成翻译的半成品 `界面语言` 假切换入口（见 §4 决策确认）。 |

---

## 4. 两项小决策（新窗口开工前请用户 10 秒确认）

1. **设置页「界面语言」假切换（B16）**：业务页面现有 692 处硬编码中文（设置页本身 0 处 `stringResource`）。**默认推荐**：本轮先隐藏该半成品开关（专注纯简体中文体验），避免切 English 出现 95% 中文 + 5% 英文的割裂感。
2. **仅剩已归档会话的目录（如 `DLH`）**：修复 AGY FTS bug（B07）后被误藏的 5 个真实 AGY 会话会自动回来；`NEWGasCheck-push` / `GasCheck` / `DS-PET` 空壳等 0 窗口目录默认隐藏；`DLH` 的 1 条已归档对话保留在「工作台 → 已归档」，恢复后 `DLH` 自动重现「工作目录」。**默认推荐**：保持该干净语义，不把仅剩已归档的目录塞回工作目录主列表。

---

## 5. 新窗口执行顺序、全量实机复测矩阵与交付收口标准

### 5.1 推荐实施顺序
1. **阶段 A（共享协议 + CLI/CDP + Hub）**：工作流 2 协议与桥接 + 工作流 4 扫描/删除/Token 归一化/Codex 5h 周额度 → 跑通 `tsc --noEmit`（`cli`、`hub`）+ `bun test`。
2. **阶段 B（Android 核心稳定性）**：工作流 1（`TaskWatchService` P0 崩溃根治 + 灵动岛自动跟随）+ 工作流 3（队列状态机防幽灵防闪吞）→ 跑通 `:core:protocol:test` + `:core:data:test`。
3. **阶段 C（Android 目录与聊天 UI）**：工作流 5 + 工作流 6 → 升级版本号 **`versionName = "0.15.1"` / `versionCode = 16`**（同步更新 `android/app/build.gradle.kts` 与 `desktop/package.json` 确保荣耀真机可直接一键 OTA 升级）→ 编出 `:app:assembleDebug` + `bun run --cwd desktop package:win`。

### 5.2 阶段 3 必跑全模块实机复测矩阵（真实 Windows 桌面 + Android 15 模拟器）
- [ ] **P0 崩溃压测**：冷启动 + 后台连续启停 Codex/DSH/AGY 任务 + 开启/关闭灵动岛 + 切前后台，`adb logcat -b crash` **0 崩溃**；
- [ ] **AGY 桌面桥接并发压测**：① 生成中手机连发「多图+多行文字」+「纯文字」→ 电脑输入框不被抢跑侵入，停稳后按序原子发出、手机队列条立即归零；② 电脑输入框预填草稿 `111` + 手机发两行图文 → `111` 不被误发、两行完整不截断、发完 `111` 还原回电脑框；③ 新建 AGY 窗口（含首条图文）真实在电脑端开窗落 `.pb`；④ 权限三档与电脑端双向实时联动；
- [ ] **全模块功能回归**：① 灵动岛自动跟随运行中/待审批任务 + 横滑直达；② 工作目录 0 窗口隐藏 + 新建弹窗动态列出已有目录 + 「选择电脑目录」连续点 5 层零闪回；③ 输入框上方非遮挡 1440px 大图预览 + 左右切图 + 键盘照常打字 + 已发气泡图在文上小格子互通预览；④ 模型面板精准勾选且无双「极高」+ 窗口状态菜单展示上下文 % 与 Codex 5h/周额度；⑤ 休眠桌面会话无假断开横幅、Diff 页返回回到对话、无 `(i)` 弹窗、无限流横条、工具摘要无 `nif`、浅色弹窗状态栏深色图标、无浅绿残留；⑥ Token 缓存命中率合理（0–100%）、离线状态诚实显示「重连中」、活跃会话「停止并删除」无 409、删除后 30s 墓碑防复活。

### 5.3 强制收尾交付例行（遵循 `AGENTS.md`）
1. 彻底清理实机测试产生的临时会话、测试图片、Codex rollout 与 DSH 测试目录；
2. 同步新打包桌面端至 `D:\Tools\AnyHarnessDesktop` 并刷新桌面快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`；
3. 清理全部中间构建产物（`desktop/.runtime/`、`desktop/dist/`、`cli/dist-exe/`、`%TEMP%\AnyHarness-desktop-package` 等）；
4. 检查 `git status` / `git diff --stat`，在 `main` 上执行**纯本地 `git commit`**（严禁 `git push`）；
5. 在最终回复中突出给出可点击的 Android APK 路径（`android/app/build/outputs/apk/debug/app-debug.apk`）并注明已内嵌至 `D:\Tools\AnyHarnessDesktop\resources\updates\android.apk` 支持 `v0.15.1 (16)` 一键局域网/公网 OTA。
