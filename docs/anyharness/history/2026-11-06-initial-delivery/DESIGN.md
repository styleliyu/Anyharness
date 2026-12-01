> 历史记录：首版实现与交付阶段，归档于 2026-11-06。本文保留当时的需求、方案、验证和限制，不作为当前实施指令；其中旧导航、任务与会话一一对应、桌面任务中心等规则已由[产品整体设计](../../PRODUCT.md)及 [v0.2.0 需求](../../versions/v0.2.0/PRD.md)替代。当前入口见[文档导航](../../README.md)，本轮仅获授权整理文档，未恢复功能实现。

# AnyHarness 技术设计（Design Doc）

更新：2026-11-06。作者/维护：当前项目执行者；产品决定来自用户。状态：队列控制阶段的共享契约、Hub持久化/投递约束及CLI控制已接通，本地闭环检查完成；Android界面与APK已接入；真实DSH电脑端核心链路通过，荣耀实机仍待连接；检查范围与剩余步骤见EXECUTION。

需求来源：[PRD.md](PRD.md)。具体改动步骤、依赖、验证和执行状态：[EXECUTION.md](EXECUTION.md)。本文件维护方案、接口、数据、取舍和风险，不承担逐步施工清单。

## D1. 目标、非目标与依据

目标：复用 HAPI 的认证、会话和消息链路，为 PRD R01–R12 提供可确认、不会串任务或丢草稿的通知与胶囊；按真实能力接入 Agent，优先验证 DSH。
本次设计不另建 Agent 传输协议，不重做已有文件/Git完整产品，不承诺任意既有 DSH 会话接管或全部厂商原生岛能力。
目标部署为手机原生 Android 客户端与用户自己的 Hub/电脑 CLI；厂商入口属于条件增强，不使产品核心依赖其审核结果。

文档组织参考 [Software Engineering at Google 的文档章节](https://abseil.io/resources/swe-book/html/ch10.html#design-docs) 与 [Google 文档实践](https://google.github.io/styleguide/docguide/best_practices.html)：说明目标、方案和取舍，避免重复过时描述，并随实现更新。
PRD / DESIGN / EXECUTION 的具体三文件划分是本项目按用户要求采用的约定，不声称 Google 公布了统一强制的三文件模板。

## 当前能力与缺口

- HAPI Android 已有 Kotlin/Compose、REST/SSE、文件/Git 界面、FCM、通知审批与直接回复。
- 现有通知以事件为主；AndroidManifest 原先主动移除前台服务，没有悬浮窗权限。
- 会话提供 active/thinking/activeTurnStartedAt、待处理请求和版本化更新；不能据此推导任务成功率。
- HAPI 的 DSH ACP 接入为 remote-only。本机0.2.1-rc.2实测已收到tool_call、tool-call-result和reasoning，不能继续将旧版本缺口概括为所有DSH均无遥测；仍只展示实际收到的事件。
  DSH 会话恢复依赖配置的 ACP 服务支持 session/resume。
  不能将 HAPI 启动的会话等同于任意已运行的 dsh web/桌面会话。
- 第一轮 UI 面向 HAPI 已管理会话；任意既有 DSH 会话接管仍需单独验证和适配，禁止标记完成。

资料入口：`android/README.md`、`docs/guide/agents.md`、
`android/app/src/main/kotlin/app/hapi/companion/fcm/`、`android/core/data/src/main/kotlin/app/hapi/data/sse/`。

## D2. 系统结构与复用边界

- 共用任务/消息/队列/审批/状态展示，通过 HAPI 现有 Agent 标识和真实能力决定可用操作，避免 DSH 专用判断散落在界面。
- / 命令、权限语义、恢复和工具事件允许按 Agent 不同；缺失能力明确不可用，不静默替换操作语义。
- 优先扩展 HAPI 已有接入，不为多 Agent 目标另建无实际需要的插件框架。
- 验证按 Agent 分别记录；DSH 验证通过不代表其他 Agent 同样通过，接入顺序与测试对象后续确定。
- 复用 HAPI 的 HubSession、认证、SseEngine、SessionStore、版本化事件与已有操作接口。
- 关注期间的数据生命周期需要独立于聊天页面，避免页面关闭就释放胶囊所需的订阅/详情。
  具体连接所有权、多任务缓存及后台运行方案，留待用户要求恢复实现后核实；当前不开始实现。
- 通知与悬浮窗共用任务状态；保留 hubUrl + sessionId 身份，不伪造 App 可见性或压掉必要推送。
- 悬浮窗需要 SYSTEM_ALERT_WINDOW；后台运行可能需要前台服务及匹配用途的类型声明。
  已有代码草稿选择 specialUse，但尚未接入验证，不代表类型适用性或 Google Play 审核已通过。
- 悬浮输入需要处理键盘焦点与尺寸变化；折叠状态不抢输入焦点。
- 锁屏隐私、窗口边界、权限拒绝/撤回、系统回收与恢复必须设计；不能保证任意页面永远显示悬浮窗。
- 尽量复用依赖和公共协议；若确需改变公共接口、增加依赖或权限，先说明实际影响。
- 私有构建需要匹配的推送配置；无 GMS 的设备推送覆盖尚未解决。
- 原生 Live Updates 和厂商岛已完成本轮公开资料核查，见后文品牌研究；实际场景资格、模板按钮与设备支持仍待验证，不作为通用方案的前置依赖。

平台参考：
[通知](https://developer.android.com/develop/ui/compose/notifications/create-notification)、
[Live Updates](https://developer.android.com/develop/ui/views/notifications/live-update)、
[悬浮窗](https://developer.android.com/reference/android/view/WindowManager.LayoutParams)、
[前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types)。

### 数据职责与运行关系

电脑 CLI 包装 Agent，通过既有 Socket.IO /cli 与 Hub 通信；Android 使用 REST+SSE，后台事件由现有推送链路处理。
Hub 保存会话、消息和队列控制事实；CLI 执行取消和出队；Android 共用任务状态给通知、App与胶囊，不能用界面状态代替运行端回执。
任务身份至少包含来源 Hub、session 和请求身份；目录身份包含电脑和实际路径。恢复返回新会话标识时按服务端替代关系迁移，不向旧对象继续发送。
胶囊生命周期独立于聊天页面，展开、收起或换任务不应销毁未提交的输入、附件和队列编辑状态。原生系统布局和权限行为以设备验证为准。

## HAPI/DSH 源码能力核对（2026-11-05）

### 核对范围与结论

本轮基于本地 `b81a043f` 的 Hub、CLI、共享协议及 Android 源码，只读核查调用链；未启动 Hub/DSH、未运行现有测试、未构建 Android 或连接真机。以下“已有”只表示代码中存在相应能力，不表示手机端到端验证通过。
首轮以 HAPI 管理的 DSH 会话为验证对象，继续保留多 Agent 设计；其他 Agent 仅按共享接口和实际能力判断，不承诺同批全量验收。

主要结论：基础会话、历史、发送、单次审批和队列取消有复用基础；停止后冻结旧队列是现有 DSH 代码与 PRD 的直接差距；模型切换后端已实现，Android 与部分接口文档落后；电脑文件引用不能等同于现有手机附件上传或 DSH 原生多模态输入。

### 功能—接口—缺口—首版范围

| 功能 | 已有接口/代码 | 差距与首版建议 |
|---|---|---|
| 会话列表、完整对话及实时状态 | `GET /api/sessions`、`GET /api/sessions/:id/messages`、REST+SSE；Android [GlobalSsePipe](../../../../android/core/data/src/main/kotlin/app/hapi/data/sse/GlobalSsePipe.kt) 与 [SessionStore](../../../../android/core/data/src/main/kotlin/app/hapi/data/store/SessionStore.kt) | 可复用数据链路，新增胶囊展示与页面外生命周期；HubGraph 存活不代表系统后台已保活。首版核心 |
| 目录→任务及空目录 | `GET /api/machines`、`POST /api/machines/:id/list-directory`；Android 已有最近路径和机器级目录浏览 | 会话目录、workspaceRoots、最近路径可复用，尚不是已接入目录清单；没有会话的目录保留、同名来源详情及稳定分组需补客户端管理。首版核心，不扫描全盘 |
| 新建任务 | `GET /api/machines/:id/agent-availability`、`POST /api/machines/:id/spawn`；[NewSessionGateway](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/newsession/NewSessionGateway.kt) | 已有目录与 Agent 启动链路，改为目录已确定、只选择 Agent 的紧凑流程；可用性检查不等于已登录或运行成功。首版核心 |
| App 自动保存模型默认值 | [NewSessionPrefs](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/newsession/NewSessionPrefs.kt) 已保存每机器/Agent 启动偏好；NewSessionViewModel 在启动成功后保存 | 现有记忆不等于用户要求的设置页即时自动保存；需新增设置入口并让新建流程读取，DSH 默认值也需正确传至 spawn。首版补齐 |
| 普通发送与执行中排队 | `POST /api/sessions/:id/messages`；[runDsh](../../../../cli/src/dsh/runDsh.ts) 接收消息后加入 MessageQueue2，轮次结束再消费 | 可复用并按执行状态展示发送反馈，不新增直接/排队选择；相同模式的多个排队项可能合并为一轮 prompt，不承诺一条队列消息对应一个独立轮次。首版核心 |
| 队列取消与撤回编辑 | DELETE 消息、`messages/queued-state`、retry 接口；[messageService](../../../../hub/src/sync/messageService.ts)、[ChatViewModel](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/ChatViewModel.kt) 已有取消/编辑逻辑 | 后端确认结果可复用；Android 目前先乐观移除再确认，编辑会回填文字，未实现我们的普通草稿/编辑草稿双份保留，附件也不能仅变为文件名后当作恢复。首版按 PRD 补齐 |
| 停止本轮、冻结旧队列与单独新输入 | `POST /api/sessions/:id/abort` 调 CLI abort；初始源码中[DSH handleAbort](../../../../cli/src/dsh/dshRemoteLauncher.ts)通过[queue.reset](../../../../cli/src/utils/MessageQueue2.ts)清空队列。E02已将DSH停止改为保留式控制 | CLI与Hub持久化确认、全入口冻结约束及重连核对已接通；本地闭环验证完成，真实DSH验收仍待阶段三。冻结事实由Hub/CLI保存，不由手机缓存重建 |
| 立即补充 | `POST .../messages/:messageId/steer`；[syncEngine](../../../../hub/src/sync/syncEngine.ts) 用 session 能力控制 | 当前 DSH 不在 steer 支持范围，不为其实现立即补充；按既定规则置灰说明，其他支持的 Agent 后续分别验证。不是普通队列发送的替代 |
| 审批与问题回答 | `/permissions/:requestId/approve`、`deny`；[AcpPermissionHandler](../../../../cli/src/modules/common/permission/AcpPermissionHandler.ts)、Android 问答组件与 resolving 状态 | DSH 有 one-shot 审批桥接；胶囊改为仅允许/拒绝且等待权威状态。通用 ACP 映射在缺少 allow_once 时可能选 allow_always，后续必须保证不扩大授权；DSH 结构化问答事件是否实际出现需端到端核实，不把普通问句伪装成结构化审批。审批首版核心，问答按实际请求呈现 |
| 恢复、置顶和归档 | resume/reopen、pin、archive 接口均存在；[DSH 指南](../../../guide/agents.md#deepseek-harness) 与 launcher 有 `session/resume` | 原生会话恢复依赖 ACP 服务，失败时代码会新建并发状态消息，不能声称上下文已恢复。恢复后需迁移返回的新 HAPI sessionId；归档有进程清理影响。首版保留控制，明确失败与新会话结果 |
| DSH 模型查询与切换 | Hub 已有 `/sessions/:id/dsh-models`、`/machines/:id/dsh-models`，通用 POST model 支持 DSH；CLI 用 `session/set_config_option` 按轮切换 | Android [Flavors](../../../../android/core/protocol/src/main/kotlin/app/hapi/protocol/catalog/Flavors.kt) 仍将 DSH 能力设为空，ChatViewModel 模型列表仅处理 Claude/Codex，需补查询、能力和 UI。已入队消息保留入队时的模型模式；新设置不是正在运行轮次立即换模型。首版补齐 |
| 运行模式与权限策略 | [共享 modes](../../../../shared/src/modes.ts) 对 DSH 返回空权限模式列表，DSH 为 remote-only | + 中保留入口但按能力说明策略由 DSH composition 管理，不伪造可切换的 Plan/权限选项。其他 Agent 使用真实目录，不统一套一套模式 |
| 电脑附件、图片与 PDF | `/directory`、`/files`、`/file` 可读电脑文件；`/upload` 接收手机上传内容；共享 AttachmentMetadata 含 path | Android 现有选择器为相册/相机/手机文件。DSH 通过 [attachmentFormatter](../../../../cli/src/utils/attachmentFormatter.ts) 把附件变为 `@path`，launcher 发送的是 text prompt，未把图片/PDF 转成 ACP image/resource。首版应补电脑文件选择及路径引用并验证 DSH 可读取；缩略图、PDF 类型信息不代表已实现视觉理解，原生图片/PDF接收支持不作保证 |
| 引用、草稿与附件持久化 | [DataStoreChatDrafts](../../../../android/app/src/main/kotlin/app/hapi/companion/di/DataStoreChatDrafts.kt) 已按 Hub+session 保存文字；[ComposerAttachments](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/attachments/ComposerAttachments.kt) 明确不保存附件草稿 | 补消息片段引用、编辑/普通草稿及附件引用状态，切任务/收起不能因销毁原页面而丢附件或删除电脑原件；进程恢复也不能只还原文件名。首版核心，复杂预览继续后置 |
| / 命令、技能与 MCP/应用 | slash-commands、skills 接口存在；DSH 有技能目录和自身 skill 工具，Android 无 skills picker UI | 首版补设置选取、紧凑菜单及技能引用；MCP 由 DSH 服务配置，HAPI 不注入 MCP servers，不能承诺从 + 动态安装/挂载任意 MCP。复杂配置仍留 App/电脑 |
| 上下文与用量 | Android [ContextUsage](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/ContextUsage.kt) 可计算已报告/估算窗口；UsageApi 为 owner namespace 汇总统计 | 上下文细线可复用计算，但 DSH 无专用默认窗口、无可靠 usage 时不画假比例；用量不是账户余额。首版显示真实可得数据，缺失明确未知 |
| 进入即读 | 现有 read-state API 带 revision/version；Android 已有读取确认与共享 read state | 胶囊需按“进入任务”的时机提交当前已知 revision，不复用必须读到尾部的触发条件，也不提前标记未来内容。蓝点界面规则按 PRD，不必改底层协议。首版补齐调用时机 |
| 通知回复、审批与多 Hub 绑定 | [PushActionRunner](../../../../android/core/data/src/main/kotlin/app/hapi/data/push/PushActionRunner.kt)、FCM workers 已实现回复和审批；通知正文 intent 只带 sessionId | 当前后台操作按 active Hub 起逐个寻找，通知点击也依赖当前 Hub；需把胶囊及通知来源、动作与正确 Hub/session/request 显式绑定，保持重复提交幂等。通知能发出不等于冻结队列语义已满足。首版核心 |
| 悬浮胶囊与手机后台 | [AndroidManifest](../../../../android/app/src/main/AndroidManifest.xml) 没有悬浮授权，且明确移除前台服务权限；taskwatch 仅是未接入草稿 | 浮层、输入焦点、局部模糊、后台连接所有权及通知/关注生命周期尚未实现。首版需实现并实机验证，旧草稿不能视为可运行基础 |
| 任意电脑 DSH 桌面/Web 会话接管、实时工具详情与原生岛 | DSH 当前集成为 HAPI 管理的 remote-only ACP 会话；本轮无任意既有会话接管证据，本机0.2.1-rc.2已实测工具/推理事件，旧版及其他工具仍需按实际能力判断 | 第一版验证对象限定为 HAPI 管理会话，不代表原始接管目标已完成；可靠事件缺失时不编造工具过程。原生岛仍为可选增强，按前述品牌资料验证，不能阻塞通用控制链路 |

### 发现的文档与代码差异

[客户端 REST 文档](../../../api/client-contract/rest.md) 仍将 DSH 排除在通用 model 路由之外，模型查询列表也漏了 DSH；实际 [Hub 路由](../../../../hub/src/web/routes/sessions.ts)、[机器路由](../../../../hub/src/web/routes/machines.ts)、[共享能力](../../../../shared/src/flavors.ts) 和 DSH launcher 已包含支持。本轮只在本设计文档记录差异，不修改上游接口文档或生产代码。
现有 `dshRemoteLauncher.test.ts` 包含恢复与模型目录等测试定义，本轮未运行，不引用为本次已通过结果。

## 队列控制协议与最小改动设计（2026-11-05，阶段一代码已实施）

本节细化 PRD R05 的停止/冻结/恢复/独立新输入规则。共享字段按 `shared/src/queueControl.ts` 落实；HTTP控制、Hub回执持久化及CLI启动/重连核对已接通。prepare/commit承担重连出队屏障，observe只核对运行中事实；操作身份保存于v33的queue_operations，其他事实保留于原会话/消息记录。代码和本地模拟检查完成，不能据此宣称真实DSH或手机验收通过。实际进度见EXECUTION E01–E04。

### 已查到的关键路径

- [DSH launcher](../../../../cli/src/dsh/dshRemoteLauncher.ts) 原handleAbort取消prompt后调用queue.reset；E02已改为先关闭出队并保留旧项，再取消及等待轮次退出，不再reset。控制器同步记录实际出队边界；取消失败或10秒未确认均保持屏障，避免finally/下一轮绕过停止。
- [messageService](../../../../hub/src/sync/messageService.ts) 中 sendMessage 会保存消息并发送给 CLI；replayImmediateQueuedMessages 在 CLI 重新挂接时重放待发消息，releaseDeliverableQueuedMessages 与定时消息释放也有投递入口。
- 同一文件的 sweepImmediateQueuedOnSessionEnd 会为一部分未调用消息补 invokedAt，用于清理队列显示。受控队列不能通过这条路径把未执行的冻结消息伪装成已处理。
- [MessageQueue2](../../../../cli/src/utils/MessageQueue2.ts) 按模式合并批次，并通过 onBatchConsumed 回报 localIds；[AgentSessionBase](../../../../cli/src/agent/sessionBase.ts) 将其转为 messages-consumed。消息身份、模式快照和实际出队边界必须保留，不能重新生成 localId 后重发。

### 最小状态与持久化

Hub 持久化队列控制事实，CLI 负责实际停止和出队；手机只展示已确认状态，不用手机内存作为冻结队列的唯一存储。

| 对象 | 拟增加/保留的信息 | 用途 |
|---|---|---|
| Session 的 Hub 管理状态 | queueControl：revision、policy（open/held）、phase（synced/stopping/resuming/unknown）、当前 operationId；受控运行端/轮次关联信息 | policy=held 表示保留旧队列，不等于禁止用户的新输入；stopping/resuming/unknown 期间阻止未经确认的投递。与 CLI 任意覆盖的 agentState 分开管理 |
| 未执行消息 | 保留原 localId、顺序、正文、附件；增加 queueHeld 标记；保存出队所需的模式快照 | 区分旧的冻结项和之后明确发出的新要求；模型三态（未指定/显式默认/指定值）不能因恢复被压成同一种值 |
| 投递不确定的消息 | 复用/扩展现有 indeterminate 判定，不改成 invoked 或 cancelled | 已进入运行端但是否执行不明时保持待确认，禁止自动重复发送 |

queueHeld 与“是否已开始执行”的 deliveryState/invokedAt 分开：冻结不是删除、失败或已处理。原有消息记录为唯一消息来源，不另建一套正文队列存储。
DSH 入队模式目前只在 CLI 内存中确定；控制快照/接收回执需将其同步到 Hub。未取得可恢复快照的项不得在重启后擅自采用当前新模型；同一队列操作的消息状态和模式快照应在 Hub 事务中落地后再确认完成。

### 拟议接口与回执

- 新增 `POST /api/sessions/:id/queue-control`，动作仅 `stop` 或 `resume`，携带 operationId 与 expectedRevision。stop 还应绑定当前已展示的轮次标识，防止延迟控制误停另一个新轮次；受控路径需提供稳定轮次关联信息，不能仅用 thinking 布尔值猜测。
- 查询复用 Session REST/SSE，增加 queueControl 状态与受控队列能力声明；版本过期返回 409 和当前可同步状态，不自动套用用户旧操作。
- HTTP 接受操作只表示已登记，可返回 202 与操作身份；只有当前 CLI 的执行回执已被 Hub 持久化后，才能显示“已停止”或“队列已恢复”。离线、超时及回执不明显示处理中/待确认，不默认成功。
- Hub↔CLI 在现有认证、namespace 和 session RPC 通道上增加受控队列操作及状态核对，携带操作身份、revision 和当前运行端身份。旧连接/旧轮次回执不能完成新操作；同一会话内控制与出队变更串行处理，不另建远控传输通道。
- 同一 operationId 的重试查询/接续同一操作；已被后续版本替代的旧操作只能报告现状，不能重新执行。手机不得在结果未知时换 operationId 再停止/恢复。
- 普通输入继续使用现有 POST messages，保持原 localId 幂等；不新增用户可选的“独立发送”按钮，也不复用 steer。服务端根据队列事实决定是否为冻结后的新输入。
- 取消、编辑前撤回及 queued-state 继续复用现有接口，扩展其返回使客户端可保留冻结和待确认标记；不能因回复不是 cancelled 就进入编辑并发送副本。

### 停止的执行顺序

1. Hub 验证能力、版本、目标轮次与操作身份，持久化 stopping 意图并关闭正常投递；已入库的未执行项暂时保留，不提前显示冻结已生效。
2. CLI 在开始等待取消结果之前，先同步关闭出队入口并识别当前已取走的批次；该边界之前已开始的项属于本轮处理中，不能退回待发队列。尚未出队项按原身份和模式进入保留快照。
3. CLI 取消实际 prompt 和本轮待处理请求，不清空未执行队列；等待本轮退出路径结束，阻止 finally/下一次循环偷偷取走旧消息。
4. CLI 回报停止结果、实际已取走的 localIds 和保留项快照；Hub 与真实消费回执对齐后，在事务中保存 held 状态与原队列，发布 SSE，再显示“已停止”。无法判定的项单独保持 indeterminate。
5. 若目标已变化、取消失败或断线，不宣称停止成功，不盲目恢复投递；先重新核对当前运行端和权威消息状态。停止有可能只部分生效，需要保留真实状态。

stopping/resuming/unknown 期间，新 localId 的普通发送请求明确返回 control_unsettled（409），客户端保留草稿和附件；不是静默丢弃或先显示已发送。已存在 localId 的重试先按持久化消息身份核对，不能因控制状态改变而把原先成功的提交当成全新发送。

### 冻结后的新输入与明确恢复

- policy=held 且 phase=synced 时，用户明确发送的新 localId 可作为可投递的新要求；旧 queueHeld 项保持冻结，即使新一轮结束也不自动恢复。
- 用户在这个新轮次执行中继续发送内容，仍按既定规则排队，排在可投递的新输入之后；不受旧冻结项阻塞。仍是一份按身份管理的队列，出队只选择可执行项，不给用户增加队列分类界面。
- 同一 localId 的重传保持最初的 held/可投递事实，不能将重传伪装成独立新要求。附件及入队模式同样保留，不能由当前配置重写历史项。
- 明确 resume 后才解除旧项的 queueHeld；通过同一控制屏障同步 CLI，按原有消息顺序恢复。正在执行的新轮次不被打断，恢复项参与其后的正常出队；同模式合批仍遵循既有逻辑。
- 手机仍采用原有单状态按钮，明确恢复旧队列属于已设计的队列/执行控制操作，不增加第二个常驻停止键或发送方式开关。

### 断线、重启与既有客户端

- 手机退出、隐藏、结束关注只影响手机展示/订阅，不修改 Hub 的冻结状态；重开或换手机从 Hub 读取，不自动恢复队列。
- Hub 或 CLI 重连后先同步 queueControl、当前轮次和未执行消息状态，再允许消费。所有重放、普通投递、显式重试、定时释放及 session-end 清理入口都必须尊重 queueHeld/控制屏障，不能只改一条发送路径。
- Hub 重启时未完成的操作保持待核对，不因 CLI 暂不可达改为 open；CLI 重启不加载未确认的本地旧队列直接执行。投递边界结果不明时使用 indeterminate，不承诺崩溃期间自动精确一次执行。
- 若原生 DSH 上下文恢复失败，沿用现有错误信息但禁止顺势把冻结消息投到新建的原生上下文中；需先明确当前会话实际结果。返回新 HAPI sessionId 时只按已确认的替代关系迁移控制状态，不复制并双重投递队列。
- 所有客户端和内部调用应经过同一 Hub 控制规则；对声明受控队列能力的 DSH，会话 abort 入口也须走停止并冻结逻辑，不留下网页/通知可绕过的清队列路径。没有该能力的 Agent 不宣称支持此语义，也不静默调用旧 abort 当作完成。
- 首轮验证只对 DSH 实现能力声明；其他 Agent 保留现有链路，待验证后接入相同契约，不为通用定位一次性改写所有运行器。

### 最小改动范围与实现后需要验证的场景

| 层 | 后续拟改范围 | 本轮状态 |
|---|---|---|
| shared | 受控队列能力、控制请求/响应、Session/SSE 状态和消息冻结/模式快照类型，Hub↔CLI RPC 声明 | 契约、方法、DSH能力声明及路由已接入 |
| Hub store/sync/routes | sessions/messages 的必要持久化字段及迁移；控制事务与回执；投递/重放/取消/重试/会话清理统一约束 | 独立存储、v32/v33迁移、控制回执与全部投递约束已接入并以临时数据库验证；不迁移用户真实数据 |
| CLI | API session 接收与核对、MessageQueue2 可投递项选择/冻结快照、DSH 出队屏障与取消处理；保留原身份/模式 | 本地控制RPC、运行端/轮次身份、取消确认及模式接收已实现；旧abort不再reset。启动/重连与Hub持久化核对、能力启用已接入，相关本地检查通过 |
| Android | 读取真实能力及 queueControl，停止/恢复请求复用操作身份、状态呈现、通知与胶囊共用规则、结果未知保留草稿 | 仅设计，未改按钮或 worker |

实施后针对真实行为验证：停止与下一批出队竞争；停止回执丢失后重试；Hub/CLI 分别重启；冻结旧项时独立新要求执行且旧项不动；明确恢复后的顺序；取消/编辑与已消费竞争；重复 localId/过期 revision；旧端绕过与其他 Agent 行为不受误改。
验证复用现有测试并补能区分这些行为的针对性用例，按实际触及的shared/跨组件与Android范围执行项目要求的检查；E01及E02实际检查结果见EXECUTION，不将本地模拟结果当作真实DSH/手机验收。

## D3. 关键方案与替代方案取舍

| 决策 | 采用/拟采用方案 | 替代方案及不采用原因 |
|---|---|---|
| 队列事实保存位置 | Hub持久化、CLI执行、Android展示 | 只放手机会在换设备/进程回收后丢失；取消后缓存重发会改变身份和顺序，不是真实冻结 |
| 停止实现 | 先关出队入口，再取消当前轮次，保留未执行项并核对回执 | 直接复用现有 DSH reset 会清空队列；只删除 reset 无法阻止 finally/下轮出队 |
| 新输入与旧冻结项 | 同一消息来源中区分可投递与保留项，不隐式解冻 | 将全部后续输入一并阻塞不满足 PRD；全部恢复则会让旧消息意外执行 |
| 原生岛承载方式 | 按模板提供状态/摘要/可靠操作，自有窗口承接完整流程 | 将完整聊天窗口强塞进系统岛缺少通用公开能力；厂商资格失败不能阻塞通用胶囊 |
| 多Agent适配 | 共用会话/消息/队列/审批状态，按能力显示操作 | 写死DSH会限制扩展；一次性增加插件框架或改写所有Agent没有当前需求依据 |

以上为设计取舍；产品语义由 PRD 决定。协议与平台候选不因写入本文件而被视为运行验证通过。

## D4. Android 数据、输入与通知接续

- 复用现有 HapiApi、SessionStore、SSE 路由与文字草稿；补 DSH 模型目录及能力、App默认值自动保存、目录管理与稳定任务排序。
- 双草稿分别保存普通输入和队列编辑，问题答案不覆盖普通草稿；附件引用与消息引用需要独立状态及正确的生命周期。上传临时件与电脑原文件引用必须区分，移除引用不能调用删除原件。
- 通知动作、打开入口、工作任务与胶囊必须显式绑定来源；不能仅凭当前选中的 Hub 打开另一来源的 session。
- 悬浮服务/窗口只承接已授权的当前关注；手机侧结束关注不修改电脑执行或旧队列冻结状态。
- 显示/操作用同一真实任务状态，键盘/模块返回不提交消息，审批保留真实请求身份。界面行为与视觉规格直接引用 PRD，避免在设计中复制另一套布局标准。

### 菜单、上下文与用量的数据来源

本轮只读调查本地 HAPI 源码，未修改业务代码：

- 网页有会话技能查询/引用入口，Android README 明确 skills `$` picker 尚无原生 UI；胶囊技能入口需补界面。
- Android 已有 ContextUsage 与 ContextUsageChip；已知窗口、估算窗口、未知窗口需要区分，不能全部显示成确定百分比。
- HAPI UsageApi 的用量汇总提供 token/请求/会话统计，并有限定访问权限；不是账户余额或订阅剩余额度。
- 已见特定 Agent 的限额告警解析，但尚未核实覆盖所有 Agent 的账户余额/剩余额度接口。
- DSH ACP 文档明确 HAPI 不注入 MCP servers；不能将新增菜单理解为已能为 DSH 动态挂载任意 MCP。

资料：[Android 说明](../../../../android/README.md)、[Agent 接入说明](../../../guide/agents.md)、
[上下文逻辑](../../../../android/app/src/main/kotlin/app/hapi/companion/feature/chat/ContextUsage.kt)、
[用量接口](../../../../android/core/protocol/src/main/kotlin/app/hapi/protocol/wire/UsageApi.kt)。

已确认布局：+ 默认依次访问电脑附件、模型、Agent 功能（命令/技能/MCP/应用）、运行模式与权限、用量；支持已确定的显示与顺序配置。
技能作为输入引用待发送，MCP 按当前 Agent 真实暴露的工具/连接能力展示；选定布局不代表所有能力已实现。
上下文已拆到正文/输入分界线；已用 token 与账户额度分别展示，缺失数据说明未提供，估算值带标识并注明更新时间。
主设置承担安装、认证和连接配置；复杂操作交给 App/电脑，胶囊优先用于当前任务的查看、输入和控制。

## 各品牌原生岛接入调查（2026-11-05）

本节为资料核查与微调建议，不是已完成适配、场景审核通过或用户已确认的新架构。覆盖主要 Android 品牌，并单列华为原生鸿蒙；机型、系统版本、地区和应用资格仍会影响结果。
最新范围决定：中兴/努比亚/红魔、ASUS 等此前未核实厂商专属接口的补充品牌暂不做适配，不纳入当前厂商接入排期或验证承诺；保留调查记录不代表承诺支持。
区分四件事：手机存在该功能、厂商提供接入方式、本应用的 Agent 场景获准、具体设备实际可用。本轮只核查前两项，未申请厂商权益或使用真机验证。

### 分品牌结论与微调建议

| 品牌/系统 | 已核查信息与证据范围 | 针对现有设计的微调建议（未定稿） |
|---|---|---|
| 小米/Redmi，HyperOS | 小米超级岛有客户端通知扩展参数与 MiPush 两种路径、大小岛/展开态模板及场景提报流程；Agent 场景是否获准未知。资料：[接入流程](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2132)、[开发指南](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2131) | 原生摘要态展示短任务名/状态，展开态只放必要摘要和模板支持的控制；完整输入、目录和任务列表进入自有胶囊或厂商允许的小窗。POCO、国际版和不同 HyperOS 版本分别验证，不能因同属品牌生态就默认通用 |
| OPPO，ColorOS | OPPO 开放平台有流体云设计规范与服务接入入口；Google 官方说明 Live Updates 与 OPPO Live Alerts 的协作方向。本轮未完整取得 OPPO 模板、场景审批和输入限制详情。资料：[开放平台](https://open.oppomobile.com/)、[Google 官方说明](https://blog.google/products-and-platforms/platforms/android/android-16/) | 有资格的系统入口优先承接状态与摘要；点击/下拉行为按厂商规范，自有操作窗口保留原设计。不能预先承诺岛内自由输入或审批按钮 |
| 一加，国行/海外系统 | Google 官方明确提到 OnePlus Live Alerts；一加公开系统资料确认该形态。不能把 ColorOS 与海外系统的具体入口、资格和版本支持混为一套。资料：[Google 官方说明](https://blog.google/products-and-platforms/platforms/android/android-16/) | 使用同一任务状态数据，按实际系统选择标准 Live Updates 或厂商接口；不把系统切换服务的滑动手势当作本应用的目录内任务切换，完整任务切换仍在自有窗口 |
| 真我，realme UI | 官方系统介绍和手册确认 Live Alerts，支持情况因机型/服务而异；未找到可据以确认本应用场景获准的完整公开接入协议。资料：[官方系统介绍](https://www.realme.com/in/realme-ui-7)、[官方手册](https://r1.realme.net/general/20241205/17333644113579195f6bbed2049d5a8bb468f4250c172.pdf) | 先验证设备对标准 Live Updates 的真实支持；不可用时沿用通知与自有胶囊。不因外观接近 OPPO 就直接复用其未验证的私有字段或资格假设 |
| vivo/iQOO，OriginOS | vivo 原子通知文档入口存在，但本轮正文未直接读取成功；阿里云移动推送的集成文档提供本地创建/更新/结束参数、场景字段、普通/原子胶囊及多种卡片模板。资料：[vivo 参数入口](https://dev.vivo.com.cn/documentCenter/doc/896)、[集成文档](https://help.aliyun.com/zh/document_detail/3030718.html) | 不支持原子岛的设备可能呈现普通胶囊，应按实际形态缩减文字；摘要优先提示执行/待审批。完整对话和选择器留在自有窗口；Agent 场景与按钮回调待核实，海外系统另测 |
| 荣耀，MagicOS | YOYO 建议全局触达有设计和配置指南，规定胶囊/动态通知的样式及原型提报。官方索引内容可读取，部分正文页面依赖动态加载。资料：[设计指南](https://developer.honor.com/cn/doc/guides/101538)、[配置指南](https://developer.honor.com/cn/doc/guides/101455) | 接受黑色/彩色胶囊随系统/机型适配，不强求原生岛使用自定义玻璃。胶囊短状态、动态通知摘要和可用操作；多任务与输入使用自有界面，先核实开发场景可否提报 |
| 三星，One UI | 官方说明 Now bar 为受支持应用提供实时展示和部分控制；Google 明确其与 Live Updates 的协作。具体显示受通知、锁屏、Live notifications 开关及机型/地区影响。资料：[三星官方说明](https://www.samsung.com/ie/support/mobile-devices/how-to-use-the-now-bar-on-the-lock-screen-of-your-samsung-galaxy-device/)、[Google 官方说明](https://blog.google/products-and-platforms/platforms/android/android-16/) | 优先标准 Live Updates 适配；按系统分配的状态栏/通知栏/锁屏位置展示，不强行居中到摄像头。锁屏继续隐藏敏感内容，批准需解锁；完整操作回自有窗口 |
| Google Pixel/标准 Android | Live Updates 的公开接口和资格规则明确，通知不允许自定义 RemoteViews，状态栏 chip 空间有限；系统和用户仍决定能否提升展示。资料：[Android 官方文档](https://developer.android.com/develop/ui/views/notifications/live-update) | 折叠显示优先短状态，完整任务名放通知；用系统通知样式承接摘要与允许的操作，不向 chip 塞入整个胶囊 UI |
| Nothing/CMF | Nothing 官方系统公告确认兼容应用的 Live Updates 可显示状态栏胶囊并展开为通知；不能推断所有机型和旧系统均支持。资料：[官方公告](https://nothing.community/d/61730-nothing-os-50-new-features-explained?pubDate=20261012) | 先用标准 Live Updates；系统决定同时显示数量和形态，本应用只维护当前关注任务，不依赖多枚系统胶囊实现全部任务列表；不为 Glyph 另增首轮功能 |
| 魅族，Flyme | 官方推送 SDK 发布记录注明增加实况通知支持，但这不足以确认任意第三方可实现自由布局的原生岛或本业务获准。资料：[官方 SDK 文档](https://open-res.flyme.cn/fileserver/upload/file/202505/8a03286b43f34f28b379d0cfc11d622c.pdf) | 首轮以通知和自有胶囊保留体验；取得具体实况通知模板与权限资料后再做原生增强，不先承诺岛内输入/任务列表 |
| Motorola | 官方系统更新说明确认 Live Updates 可在状态栏/通知中连续更新；机型、地区和实际系统版本需区分。资料：[官方说明](https://en-emea.support.motorola.com/app/answers/detail/a_id/193166/~/whats-new-in-android-17) | 走标准通知/Live Updates 路线；不依赖固定岛位置。联想其他系统不能仅因集团关系直接套用 Motorola 的结论 |
| 索尼 Xperia | 官方 Android 16 介绍说明支持实时进度通知，未据此确认可以自由定义居中原生岛。资料：[官方说明](https://www.sony.co.uk/electronics/support/articles/00368364) | 使用标准通知/Live Updates，自有胶囊承担完整交互，不要求特定岛外形 |
| 中兴/努比亚/红魔、联想其他系统、ASUS 等（当前排除） | 本轮未找到足以确认本业务可接入的厂商原生岛公开协议；用户已决定这些补充品牌先不做 | 当前不安排专门适配或验证，不据此承诺原生岛、通知或自有胶囊在这些设备上已兼容 |
| 华为，原生 HarmonyOS | 有 Live View Kit 实况窗服务和权益申请路径；官方样例为 ArkTS/HarmonyOS 路线，不能把 HAPI 的 Kotlin/Compose Android 客户端直接视为已完成鸿蒙适配。部分官方正文依赖动态加载，具体模板仍需核实。资料：[权益入口](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/liveview-rights)、[样例](https://gitee.com/harmonyos_samples/push-kit-sample-code-clientdemo-arkts/blob/master/README.md) | 作为独立客户端适配工作，复用 Hub 的任务数据和交互原则，按实况窗规范重做系统呈现；兼容 Android 的旧设备与原生鸿蒙分别评估，不将 Android 版验收算作鸿蒙完成 |

### 各品牌共同的设计调整建议（未定稿）

- 保留现有完整胶囊；将原生岛视为可选的状态/摘要/快捷控制入口，按厂商允许的点击或下拉路径进入自有胶囊或应用小窗，不承诺所有系统一击直达或动画无缝接管。
- 系统摘要态优先短状态，空间足够才带任务名；展开摘要只展示现有主要回复的必要片段。完整历史、四行编辑、附件、/ 菜单、模型和目录/任务选择留在自有窗口。
- 允许/拒绝、停止等操作只有模板能正确绑定当前任务/请求并返回可靠结果时才直接放入原生岛；否则提供进入对应模块的入口，不能把点击摘要当作批准。
- 系统对其他应用/服务的切换与本应用内部任务切换分开；其他任务事件不抢当前胶囊任务。原生增强生效时避免再叠一枚重复的自有折叠胶囊，具体切换机制需验证。
- 原生岛的材质和圆角服从系统；我们的近透明灰黑玻璃仅控制自有窗口。模糊只在胶囊覆盖区域，不模糊或压暗外部界面。Android 跨窗口模糊也受设备能力和系统状态影响，不能只根据版本号保证效果。资料：[窗口模糊说明](https://source.android.com/docs/core/display/window-blurs)。
- 上岛业务应真实描述为用户主动关注、有明确开始/结束的 Agent 执行过程；普通聊天、长期空闲和永久控制入口不默认符合 Live Updates 资格。获准与否需实际核实，不伪装导航/配送，不编造进度。

建议候选优先级为标准 Android 与小米，再按真实设备和场景资格扩展；实际步骤与条件见 EXECUTION E15，不将调查顺序当作已承诺的品牌排期。

## D5. 权限、隐私、性能与运行风险

- 保留现有鉴权与 namespace 隔离；不在日志或文档输出访问令牌、推送密钥。涉及跨组件状态更新时保留版本化更新和过期拒绝。
- 锁屏内容与批准解锁遵循 PRD；来源绑定和 one-shot 权限语义必须贯穿通知、Hub及ACP映射。缺少安全的单次批准选项时不能静默扩大授权。
- 局部跨窗口模糊与输入焦点取决于系统能力，不能通过静态图片证明。模糊不可用时只调整胶囊范围内的可读性，不模糊/压暗整个屏幕；具体表现待设备验证。
- 长历史分页，工具流式更新合并，同一请求不反复提醒；沿用既有事件订阅，不新增无依据的高频轮询或额外模型调用。
- 复用应用语言与系统字体机制，图标有可访问名称和足够点击范围；紧凑布局不能以无法点击或文字不可读为代价。
- 无GMS推送、厂商后台限制、签名/场景资格、DSH上游能力差异，以及恢复失败新建上下文均是实际依赖，不隐瞒、不默认成功。

## D6. 验证策略与尚未确定的技术点

产品验收见 PRD A01–A11；具体检查在 EXECUTION 对应步骤执行，不在文档整理时启动代码测试。
修改 shared/跨组件行为按仓库要求运行类型检查、测试和受影响的 conformance；Android 按原生 README 使用可用工具链。命中生成夹具输入规则时通过生成命令更新，禁止手改夹具。
重点验证停止/出队竞争、重复操作、旧回执、断线/重启、旧队列与新输入隔离、草稿与附件保留、通知来源不串线，以及真实手机窗口行为。

稳定运行端/轮次标识、模式快照字段及存储迁移已落实。Hub控制回执、快照持久化及重连/未知结果核对已接入；窗口/后台所有权已接入通用Android实现，具体原生岛映射留待E15，真实DSH与设备结果仍待后续联调。它们是工程步骤的输入，不需要重新讨论已确认的产品行为；若实际能力要求改变行为或扩大权限/依赖，应先说明影响。

## D7. 设计变更记录

- 2026-11-05：按最新要求将源码调查、队列协议、平台研究与技术风险从 PRD 迁入本文件；产品交互与图稿仍由 PRD维护，执行顺序迁入 EXECUTION。
- 产品规则已确认；E01存储与E02的CLI本地控制已实施，E01–E04本地闭环已接通，Android通用版实现已完成，下一大阶段为真实DSH/荣耀端到端验证；未运行真实设备验收。荣耀为首个适配对象，按用户要求先开发、后真机调试。


## D8. Android通用版实际实现（2026-11-06）

- 入口为目录→任务；目录只来自真实会话、电脑workspaceRoots、成功近期目录及用户显式添加，不扫描磁盘。快捷新建复用当前目录、真实Agent可用性和保存的启动配置。明确进入任务即按当前revision已读；滚动位置单独保留。
- `TaskWatchService`持有独立HubGraph，不借用当前Activity的连接；App切Hub不会改变所关注的来源。当前窗口使用同一ChatViewModel/聊天分页和检查组件。小型窗口偏好放HarnessPrefs，输入及问题答案仍用Hub/session隔离的DataStore；App和胶囊活动输入通过进程内共享状态接续，不将自己发出的旧快照回灌到新输入。
- 普通草稿与队列编辑分开保存，撤回确认后才进入编辑。保存文本、附件路径/所有权、引用和光标选区；进行中的手机上传不持久化大块字节，进程重建保留待处理条目供移除/重新选择。电脑原件引用不走上传删除接口，发送前校验当前目录内的文件存在，未知或失效时保留输入。
- 控制操作沿用Hub/CLI阶段的operationId、revision、runtimeId、turnId。202/unknown只表示尚未确认，后续查询原操作；不会据此新建一次停止/恢复。DSH模型来自真实会话/机器目录目录，默认选择自动保存；已排队消息模式快照仍由Hub保持。
- 窗口使用用户授予的SYSTEM_ALERT_WINDOW和主动开始的specialUse前台服务；隐藏或结束关注不控制电脑任务。返回顺序为键盘→模块→折叠，锁屏隐藏窗口。只调用Window的background blur，并清除dim；不使用blur-behind。Compose窗口显式提供LifecycleOwner和SavedStateRegistryOwner，弹出的引用/任务详情窗口沿用悬浮窗口权限。资料：[Window接口](https://developer.android.com/reference/android/view/Window)、[ComposeView要求](https://developer.android.com/reference/kotlin/androidx/compose/ui/platform/ComposeView)、[前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types)。
- 通知先只读确认来源，只有唯一且可达来源才启用动作。通知tag、PendingIntent、Worker、导航都携带来源；同一sessionId出现在两个Hub时不猜测。HTTP写请求永不以另一个Hub作回退。按钮按本地通知快捷配置排序；批准要求解锁；未知结果不显示确认，409回复保留为草稿。
- 当前APK缺少google-services.json，使用项目既有无Firebase构建分支；用户关注任务的前台服务本地通知可用，非当前任务FCM需要后续私有Firebase配置/实测。没有改官方推送服务或申请厂商权益。
- 本地协议/data及相关App检查通过，具体数量与完整App套件在Windows上的失败见EXECUTION E12。真实DSH电脑端控制与恢复已联调，范围见E13；未连接手机，键盘/模糊/后台回收及荣耀原生岛仍未宣称验收完成，图片/PDF按本次具体文件结果记录。


## D9. 真实DSH联调补充（2026-11-06）

本机复用已安装的DeepSeek Harness 0.2.1-rc.2，CLI为 `D:\DLH\resources\runtime\cli\bin\dsh.cmd`，ACP通过独立profile和`--patch`组合启动。已验证真实模型、冻结/独立新输入/恢复、真实Hub进程重启、Runner spawn与归档reopen、原生上下文恢复及失败重建后的旧输入保留。没有把任意既有桌面会话视为已接管，也没有公开临时Hub或改动官方推送服务。

0.2.1-rc.2的审批请求可能只带toolCallId，名称和参数在先前tool_call事件内。桥接现在等待已接收的事件处理完成，只取当前ACP session及相同call的缓存，补全缺失字段；请求已提供的字段优先，不把其他session/call信息拼入审批。授权选项及one-shot映射保持原规则。CLI相关74项测试和类型检查通过，真实审批详情及允许/拒绝效果已复查。

审批是否出现由DSH实际服务配置和工具调用决定。联调在独立profile用read-only策略确认单次授权，不将一次通过或界面按钮推断成所有工具/路径均受同一沙箱约束。批准只代表该请求获准，工具仍可能因“文件未先读取”等规则失败；重试产生新请求时重新审批，不能自动放行。

文件验证仅覆盖本轮样例：只读profile下，DSH调用read_image后准确返回PNG的四象限颜色；简单文本PDF通过Shell读取文件内容返回随机标记。没有把路径引用改为ACP image/resource，也未验证扫描件、复杂PDF或任意图片。默认workspace-write要求工作目录为当前用户所有，并具备WRITE_OWNER/WRITE_DAC以应用低完整性标签；FullControl满足这些权限。原D盘测试目录与当前仓库继承Modify，发生SetNamedSecurityInfoW / Win32 5；用户授权修复后，当前项目根目录已为当前Windows用户加入可继承FullControl，未改上级目录。真实Hub/CLI/DSH在当前项目中保持默认workspace-write，pwsh确认目录、新建子目录、写入和读回随机文本均通过；仅对该项目确认修复，不扩展为其他D盘目录均可用。默认ACP组合未注册tool-ask-user，实际模型也报告ask_user_question不可用，故当前配置的结构化问答不适用，不能将普通文字问句冒充表单。

电脑端真实SSE已验证DSH回复与会话状态传递，以及断线期间回复的游标补发（resume=ok）。Android订阅/后台通知与悬浮交互仍留给后置的真机阶段，本机验证不替代设备验收。

## D10. 长期桌面工作台与手机配套（2026-11-06）

用户将目标扩大为多Agent桌面环境与配套手机应用，已新增desktop工作区。管理窗口通过受控IPC管理本机服务与配置，任务窗口复用内置网页及同一Hub/Runner；远程任务窗口没有本机管理preload。Agent程序不在启动工作台时强制运行，实际创建会话才选择Agent；持久目录独立于源码和临时联调材料。窗口关闭进入托盘，服务停止不归档或取消Agent任务，登录启动为用户可选。

手机复用同一机器目录和Agent发现接口，增加首屏新建入口与离线提示，保留现有任务/队列/草稿/来源隔离。没有新造第二套任务服务或把手机绑定到DSH。配对使用既有hapicompanion deeplink，访问凭据及JWT材料一起轮换，只有经过中继TLS就绪的地址才展示二维码。端口和中继身份保存以供后续重连；地址变化仍需更新配对。

Windows沙箱会让工作区文件继承Low完整性。桌面宿主与安装器应从正常的用户构建/安装目录运行，不能把在沙箱工作区构建成功等同于可运行；本轮已通过最终安装版本检查。实现和使用边界详见[desktop/README](../../../../desktop/README.md)，结果见EXECUTION阶段四。
