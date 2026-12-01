# v0.2.0 公共接口与持久化契约

日期：2026-11-06。大阶段一设计规格，**以下为完整目标契约，阶段二实现已接入，现行路径映射见下节，实际接入状态见 [EXECUTION](EXECUTION.md)**。与 [DESIGN](DESIGN.md) 一起使用；原生方法及桥接顺序以 [BRIDGES](BRIDGES.md) 为准，页面见 [MOBILE-UI](MOBILE-UI.md)。本文件规定两端及执行适配的共同语义，不是已部署 API 文档，不替换现行 [客户端契约](../../../api/client-contract/index.md)。

## 阶段二实际接口映射

后文保留阶段一的对象/语义设计。实现复用现有会话消息、模型和审批入口，不为每个任务对象另建相同服务；以下是本版本实际调用路径，不能把设计表中每个示意路径都当作已新增的路由。

| 能力 | 实际入口与边界 |
|---|---|
| 主/已有成员模型与思考 | 继续使用 `/sessions/:id/model`、`/sessions/:id/effort`；回读 metadata 中实际模型、可用思考档位和 runtimeConfiguration；部分成功返回实际 applied，未知保持阻塞 |
| 实际配置确认 | `POST /sessions/:id/configuration/confirm`：`operationId,runtimeId,observedAt,action=observe/accept`；accept 仅能接受已观测 partial 的同一组合，unknown 先 observe；不重写旧队列 |
| 当前任务目录刷新 | `POST /sessions/:id/pi-models/refresh`；工作中可能待空闲后刷新，通过原 metadata/SSE 回传结果 |
| 之后新输入的协作配置 | `GET/PATCH /tasks/:id/worker-configuration`；PATCH 为 `operationId,expectedRevision,worker{model,thinking}`，保存新不可变快照，applyBoundary 为 next-input；当前执行和旧队列不变 |
| 项目/电脑默认 | `GET/PATCH /configuration?scope=machine/project&id=`；默认保存与运行中配置分开，task/member 的通用 PATCH 返回明确不支持，使用上面原生回读入口 |
| 声明式角色 | `GET/POST /machines/:id/role-definitions`；写入仅电脑 manager。POST 为 `operationId,definitions[]`，每项含 `roleDefinitionId,name,instructions,allowedTools,model?,thinking?`；不可带程序、环境或执行扩展字段。项目主/工作配置可选择角色 ID；启动快照冻结内容与工具范围 |
| 任务恢复 | `POST /tasks/:id/restore`：`operationId,expectedRevision`；查询原 `/operations/:id`。`POST /tasks/:id/restore/cancel` 携带该恢复 operationId，核对停止相关成员后终结恢复；旧历史和 held 输入保留 |
| 请求/审批 | 继续使用实际成员 `/sessions/:id` 的原请求和权限/问答接口。手机显示 task/member 上下文；不另维护第二份任务请求集合，恢复清除旧代未决请求 |
| 设备 | manager `POST /pairing-grants` 产生 120 秒单次 ahp 授权；原 `/auth` 交换返回 JWT 与初次独立 `deviceAccessToken`。`GET /access-device` 返回本机身份；manager `GET /access-devices`、`POST /access-devices/:id/revoke`、`POST /access-devices/revoke-all`。ahd 刷新凭据与签名 JWT 均受设备撤销状态限制 |
| 独立更新 | 无需任务鉴权：`/.well-known/anyharness-update.json`、`/anyharness/android.apk`、`/anyharness/update`。manifest 的 updateProtocol=1；available=false 明确不可用；有效包包含 packageName/versionName/versionCode/size/sha256/buildType/taskProtocol/apkPath。APK 路径固定，不接收任意服务端文件路径 |

模型配置导入当前支持固定 Pi 1.4.0 声明及 OpenAI completions/responses 自定义接口；headers 凭据、命令求值和未知字段会阻塞相应项。API Key 默认不导入，勾选后通过原秘密通道；环境引用须再次明确允许且可解析。角色定义复用共同配置存储，设备记录增加 schema 35→36 迁移。实际联调覆盖与未验证边界见 EXECUTION。

## 1. 复用边界与通用约定

现有 `/api/auth`、`/api/machines/:id/list-directory`、`/api/sessions` 的消息/附件/权限/模型/队列服务及 `/api/events` 继续作为基础。新任务接口在 Hub 内解析稳定任务和成员后调用同一服务，不创建平行消息库、消息发送器或队列。CLI 仍用带 namespace 的 `/cli`，终端 `/terminal` 不变。桌面管理用本机受控 IPC；不得让任务网页获得管理端能力。

表中 `/projects` 等路由均相对现有 `/api` 前缀；写全 `/api/...` 时指同一路由。身份来自已验证令牌，不能由请求体指定 namespace 或另一个 Hub。ID 是 opaque string，revision 为非负安全整数，时间为 UTC 毫秒；路径使用真实电脑路径，但只在需要该权限的接口返回。`hubId` 是稳定 Hub 身份，`machineId` 是执行电脑身份，不用可变化的 HTTPS 地址代替。

共享配置变更用 `expectedRevision`；运行相关变更另带 `bindingRevision/expectedRuntimeId/expectedExecutionId`。比较失败返回 409 及最新安全状态，**不执行、不覆盖编辑**。API 对未知字段按各请求 schema 拒绝，不能忽略思考等已提交字段后返回成功。

| HTTP/结果 | 确定含义 |
|---|---|
| 200/201 | 返回明确的当前资源；仅当操作已达到终态时可称已生效 |
| 202 + `operation` | 已持久接收，后续查询操作或由 SSE 得知变化；不证明原生执行完成 |
| 400 | 结构/字段无效，不接收操作 |
| 401 | 凭据无效/设备撤销，停止写入和连接，保留本机草稿 |
| 403 | 身份有效但无此项权限或目录范围不允许；不给出其他 namespace 的对象细节 |
| 404 | 当前身份下对象不存在，不回退别的机器/会话 |
| 409 | `revision_conflict / binding_changed / operation_mismatch / request_resolved / execution_active`，附可用最新版本 |
| 422 | `runtime_not_ready / unsupported_capability / invalid_model_config / path_unavailable`，说明具体缺项 |
| 503 | 在受理前发现目标离线；若已持久受理后断线，仍按原 operation 返回待确认，不把操作当未发生 |

错误体为 `{ error: { code, message, retryable, operationId?, latest? } }`，`latest` 仅含调用者有权读取的字段。操作超时不自动生成另一 ID；用户重试查询原操作，只有确认未受理/已终结且需要新动作才创建新操作。

## 2. 对象、身份与快照

| 对象 | 必要公共字段 | 身份/状态规则 |
|---|---|---|
| Project | `projectId, machineId, path, displayName, visibility, pathStatus, revision, defaultsRevision` | `visibility = visible/removed`，`pathStatus = available/missing/denied/unknown`；移除不删除历史/文件 |
| Task | `taskId, projectId, title, mainMemberId, bindingRevision, revision, archived, pinned, executionId?, state, lastSyncedAt, capabilities` | 稳定产品身份，不等于 sessionId；状态由成员/控制事实聚合 |
| Member | `memberId, taskId, parentMemberId?, role, nativeSession, hapiSessionId?, runtimeId?, state, effectiveConfig, capabilities, revision` | `nativeSession = { flavor, profileId, nativeSessionId }`；新建时允许尚无原生绑定并显示 starting，不虚造 sessionId |
| Execution | `executionId, taskId, inputLocalIds, mainMemberId, memberIds, state, revision` | 一批用户输入及主子工作；另记各成员 `nativeTurnId`，不能拿 Pi 内部 turn 当全任务轮次 |
| RuntimeDefinition | `runtimeDefinitionId, machineId, flavor, engineVersion, revision, launchKind, readiness, missingCapabilities` | 手机只读脱敏摘要；程序/参数/环境维护在电脑，具体 launch 见 BRIDGES |
| Connection | `connectionId, machineId, providerId, endpoint, protocol, authMethods, credentialStatus, credentialRevision, catalogStatus, catalogRevision, revision` | 只返回凭据来源类型/存在状态，绝不返回密钥、refresh token 或完整认证文件 |
| ModelChoice | `connectionId, providerId, modelId` | 相同名称不合并；provider 原生 ID 与连接身份并存 |
| ModelCapability | `model, thinking, inputKinds, tools, applyBoundary, source, observedAt, catalogRevision` | `thinking.kind = enum/boolean/budget/none/unknown`；实际 Pi/DSH 只返回其可表达的类型 |
| ConfigSnapshot | `configSnapshotId, runtimeDefinitionId, model, thinking, policyRevision, sourceRevisions` | 接受输入时固化不可变值；队列不得随项目默认改变 |
| Capability | `status, reasonCode?, message?, observedAt, engineVersion` | `status = available/unavailable/unverified`；未验证不等同 available |

枚举思考含 `options[{value,label}], actualDefault?`，预算仅在可表达时含真实 unit/min/max/step；`unknown` 无可提交值。每个能力附来源 `runtime/configured`，用户声明不冒充实测。附件能力按模型与适配器交集返回，`inputKinds` 不支持的按钮不能保持可发送状态。

普通配置覆盖用三态：字段缺省表示本次不修改；`{mode: inherit}` 清除该层覆盖；`{mode: model-default}` 显式选择模型默认；`{mode: value, value: ...}` 保存明确选择。服务端按“成员→任务→项目→电脑”解析，并保留来源版本，不能用 null 同时表示继承、关闭和默认。权限不采用该优先覆盖，按限制交集计算。

任务状态使用 `idle/starting/running/awaiting_input/stopping/stopped/resuming/failed/unknown`，连接新鲜度 `online/offline/syncing` 单独保存。`awaiting_input` 可同时有正在执行的成员；另含 `activeMemberCount/pendingRequestCount/unresolvedIssues`。`idle` 只说明本轮结束或尚未执行，不表示用户目标完成。

## 3. 操作、绑定和幂等

需要异步执行/跨进程的写操作带 `operationId`，Hub 在投递前保存 `{operationId, kind, target, request, state, createdAt, updatedAt, result?, error?}`。`target` 包含任务/成员/连接与当时绑定；操作状态为 `accepted/running/waiting_confirmation/succeeded/partial/failed/cancelled`。`waiting_confirmation` 不是失败，也不触发重发。

同 namespace 下同 operationId、同动作/目标/规范化参数返回原操作；ID 相同而内容不同返回 `operation_mismatch`。revision 在首次受理时检查，已受理操作的相同重试不因 revision 已推进而重新执行或变成另一次请求。不存在“发送超时就换 ID 重试”。操作状态和已处理请求的记录不能在仍可能迟到/重试时清理。

运行绑定变化必须来自受管启动/恢复的真实回执，事务更新 `hapiSessionId/nativeSession/runtimeId/bindingRevision`，taskId/memberId 不变。每条发送、模型设置、审批及控制请求都核对调用时绑定；失败不能静默路由当前最新 session。只读历史没有发送资格，不能靠有 taskId 就生成新原生会话。

`expectedRuntimeId/expectedExecutionId` 在确实未有对应运行/执行时显式为 null，不能用省略字段跳过绑定校验。成员启动后生成新 runtimeId，已受理操作仍按其保存的目标核对；新动作必须读取最新绑定。

`GET /api/operations/:operationId` 返回调用者有权查看的安全结果；撤销设备之后原设备不可继续查询。成员操作结果不能给出未授权的原生文件路径、凭据或另一任务数据。

## 4. 项目、任务及消息接口

| 路由 | 请求要点 | 返回与副作用 |
|---|---|---|
| `GET /projects?machineId=&visibility=&cursor=` | 不以最近项替代清单 | `items,nextCursor,syncRevision`；缓存和分页失败不转换为空清单 |
| `POST /projects/import` | `operationId,machineId,entries[{clientEntryId,path,displayName?}]` | Runner 真实路径校验，Hub 按电脑/真实目录去重；逐项 `created/existing/restored/failed`、project/error；不会复制目录 |
| `PATCH /projects/:id` | `expectedRevision, displayName? / visibility?` | 更新别名/移除显示；不包含删除文件、终止任务 |
| `POST /projects/:id/relink` | `operationId,expectedRevision,path` | 验证开放范围及目录，保留 projectId；若已归属其他项目返回冲突，不自动并项目；运行会话 CWD 不变 |
| `GET /projects/:id/tasks?archived=&cursor=&query=` | 当前项目任务清单；query 搜索元信息 | `items,nextCursor,sources[{source,status,error?}],revision`；历史部分失败保留成功项及错误，不标所有来源已读完 |
| `POST /projects/:id/history-refresh` | `operationId` | 扫描已声明历史根，不执行模型探测；稳定原生身份 upsert，不修改外部历史文件 |
| `POST /projects/:id/tasks` | `operationId,expectedProjectRevision,runtimeDefinitionId,configSnapshotId,initialLocalId` | 用户首次点发送才创建；先核对配置/范围，再事务建立任务、主成员、首条输入 localId 关联及启动操作；此步不提交 prompt，重复提交不建第二份 |
| `GET /tasks/:id` | 无写副作用 | task、成员概要、当前执行、控制与待处理数量；不隐式恢复原生会话 |
| `PATCH /tasks/:id` | `expectedRevision,title?/pinned?/archived?` | 名称/置顶/归档；归档不隐式停止，执行中明确提示工作仍继续 |
| `POST /tasks/:id/restore` | `operationId,bindingRevision,expectedRuntimeId` | 用户明确继续可恢复原生历史；与恢复冻结队列不同，不消费旧队列 |
| `GET /tasks/:id/members` | 成员及执行关系 | 只读协作详情，不提供手机逐成员编排控制 |
| `GET /tasks/:id/messages` | `memberId?` 及原消息分页参数 | 解析成员后复用现有消息分页；默认主对话，子过程显式展开；保留原 localId/消息身份 |
| `POST /tasks/:id/messages` | `localId,bindingRevision,expectedRuntimeId,configSnapshotId,content,attachments` | 复用现有消息接受/消费回执和 localId 去重；执行中自动排队，停止后新输入独立，不解除旧 held 集合 |

新任务未发送前的草稿按 `hubId/machineId/projectId/new-draft` 保存在本机，不为每次点“新任务”创建服务器空会话。首次点发送先以创建 operationId/initialLocalId 取得正式任务和实际主成员绑定，再复用现有 session upload 上传附件，全部确认后向 `/tasks/:id/messages` 发送原 localId 的完整输入。内容在消息受理前仍作为本机待发送草稿，不把创建任务当消息已消费；这条流程只有一次消息写入，不预写占位消息。

若响应丢失，先查询原创建/发送结果。受理后启动失败保留任务和草稿的失败/未知状态，不另建任务重发；应用中断后停在明确的“尚未发送/待确认”状态，不自动续发。附件上传失败保留任务及草稿，重试沿原附件/消息身份核对，服务端派发前确认所有引用属于目标任务且上传完成，失败不发半条输入。

`configSnapshotId` 由配置解析接口产生，Hub 校验其作用域及来源版本，不能信任手机伪造的快照。旧单会话任务使用原 session 消息/附件服务，组织层仅增加映射。已排队消息撤回编辑、删除、steer 等沿现有服务执行，增加 task/member/binding 验证；撤回确认后才移入独立编辑草稿，再发送使用新 localId 和新快照，不能原地改写已派发项。附件移除不删除电脑源文件。

已读使用现有 read-state 服务，对进入任务时**已同步到的真实消息位置**更新；未加载的远端新内容不能标已读，子成员请求数量也不能只因打开主对话清零。正文全文检索沿现有 content-search，项目任务搜索不伪装全历史正文检索已完成。

## 5. 配置、目录和执行控制接口

| 路由 | 请求要点 | 返回/确认 |
|---|---|---|
| `GET /machines/:id/runtime-definitions` | 程序配置摘要 | readiness、版本及逐能力原因；不暴露完整环境 |
| `GET /machines/:id/model-connections` | 安全连接清单 | 凭据状态、目录状态、版本，二者分开 |
| `GET /model-connections/:id/models?runtimeDefinitionId=` | 读取安全目录缓存 | `models,catalogRevision,observedAt,stale,source`；目录可选不证明推理资格 |
| `POST /model-connections/:id/refresh` | `operationId,expectedRevision` | SDK/受管运行端刷新；可能启动进程，显示实际进展/失败，不当纯文件读取 |
| `GET /configuration?scope=&id=` | `scope=machine/project/task/member` | overrides、resolved、sourceRevisions、revision；电脑环境安装参数不从手机普通配置接口写入 |
| `PATCH /configuration?scope=&id=` | `operationId,expectedRevision,changes` | 返回保存结果及运行应用 operation；改默认只影响新任务，改 task/member 按批次边界 |
| `POST /configuration/resolve` | 目标 scope、`expectedRevision,overrides?`；新任务使用 project scope 加新任务角色选择 | 验证模型/思考/权限并保存不可变 configSnapshot；不调用模型，不接受原生 Shell 参数 |
| `POST /tasks/:id/configuration/accept-effective` | `operationId,expectedRevision,bindingRevision,effectiveRevision` | 用户接受刚确认的实际配置，只影响未来新输入；unknown 不可接受，旧队列不改写 |
| `POST /tasks/:id/control` | `action=stop/resume,operationId,expectedRevision,expectedRuntimeId,expectedExecutionId,bindingRevision` | 202 操作/任务控制；stop 与 resume 各有自身 ID，重试用原 ID；逐成员核对见 BRIDGES |
| `GET /tasks/:id/control` | 当前控制事实 | `revision,policy,phase,operationId,executionId,members,heldLocalIds,indeterminateLocalIds`；policy/phase 沿 QueueControl 的 open/held 与 synced/stopping/resuming/unknown |
| `GET /tasks/:id/requests` | 待处理/已处理请求 | `requestId,kind,memberId,executionId,runtimeId,nativeRequestId,policyRevision,revision,state,expiresAt,summary`；kind 为 permission/question |
| `POST /tasks/:id/requests/:requestId/respond` | `operationId,expectedRevision,bindingRevision,expectedRuntimeId,decision/answers` | 先竞争保存唯一决定，再转原生；原生确认后完成。已处理返回 request_resolved，不能再套另一请求 |

任务 control 的 `expectedRuntimeId` 指当时主运行绑定，成员取消集合由运行端登记；各成员可有不同 runtimeId。单会话沿现有 QueueControl 服务，任务汇总保存在同一控制职责内。当前 QueueModeSnapshot 源码已包含 DSH model/effort 与 Pi 不可变输入配置；这不表示持久主子成员或全任务控制已完成。所有旧模式字段按原语义解释，不用当前默认补写旧输入。

2026-11-09 实现接续：任务 control 已有持久化和登记成员停止聚合，多成员 resume 已使用共同的执行许可屏障；execution 生命周期已接入，`expectedExecutionId` 来自当前任务事实。手机还携带 `expectedMainTurnId`（含明确的 null），用来拒绝过期的主会话停止。GET control 返回当前 control、成员、主成员及原请求；POST 同一操作返回其原结果，不将后来的操作结果冒充原回执。受管成员已接 create/inspect/wait、原生结果及同成员接续；跨重启恢复与未知退出清理仍待补齐。


配置应用结果含 `desired,effective,effectiveRevision,fields[{field,status,requested?,actual?,error?}],applyBoundary,pendingSnapshotId?`。`status=applied/adjusted/failed/unknown`，操作结果可为 partial。unknown 先核对；部分成功页面要求接受有效配置或重设后再发新输入，不静默回滚或改写已排队快照。`applyBoundary=idle/next-input/restart-required/unsupported` 来自适配器，不能由客户端假设。

## 6. 授权与配置导入接口

以下是新增窄权限的凭据管理 API，不等同普通模型/任务控制权限。设备权限保存 `manageModelConnections`，仅电脑管理端在配对/设备管理中明确授予；未获准手机只读安全状态并提示在电脑完成。任务或 Agent 本身无权调用凭据写接口，来源不能靠一个客户端 header 声明为管理端。

| 路由 | 请求/返回 | 保护与结果 |
|---|---|---|
| `POST /model-connections` / `PATCH /model-connections/:id` | `operationId,expectedRevision(更新时),providerId,protocol,endpoint,displayName` | 非敏感元信息；地址/协议变化使目录失效，影响当前任务时走配置屏障，不静默更换账户 |
| `POST /model-connections/:id/credential` | `operationId,expectedRevision,kind=api-key,secret` | 专用秘密写入，no-store，不回显；日志/错误/普通事件不得带 body；仅受保护电脑存储 |
| `POST /model-connections/:id/auth-sessions` | `operationId,expectedRevision,method,initiatingDeviceId(服务端确认)` | 返回 `authSessionId,state,expiresAt,revision`；method 必须来自实际 authMethods |
| `GET /auth-sessions/:id` | 状态、`interactionId,interactionRevision,kind,completionLocation,expiresAt,prompt/options/url/userCode?` | 仅发起设备/电脑管理端，敏感交互 no-store；普通订阅仅安全状态变更提示 |
| `POST /auth-sessions/:id/respond` | `operationId,interactionId,expectedRevision,value` | 严格匹配等待中的 SDK 交互；秘密不存通用 operation.request，仅存安全响应状态，重复时不重送 SDK |
| `POST /auth-sessions/:id/cancel` | `operationId,expectedRevision` | 取消等待；与保存竞争顺序及迟到回调见 BRIDGES，不声称本地取消撤销厂商授权 |
| `POST /model-connections/:id/logout` | `operationId,expectedRevision` | 清本地凭据/内存并禁后续派发，返回仍生效的环境来源提示；不删除任务或厂商端账号 |
| `POST /model-imports/preview` | 电脑指定文件引用或手机上传的单一声明文件，`runtimeDefinitionId` | 返回 `importId,format,items,warnings,missing,expiresAt`；不执行内容，不扫描旁边 auth 文件，不回显秘密 |
| `POST /model-imports/:id/commit` | `operationId,expectedRevision,selectedItemIds,connectionConflictDecisions` | 只提交预览确认项，按连接逐项结果；有冲突要求保留/明确替换，不覆盖未选账号 |

秘密请求的幂等记录只保存“该秘密槽已接收/写入”的状态，不保存明文或将秘密纳入错误/回显。相同 operationId 不得再次改变该槽；用户更正密钥需新操作。秘密由原生受保护存储持有；临时输入处理后清理，不能进入 Hub 通用 JSON 操作表。

Pi 配置导入目标是本机 1.4.0 的 `models.json` 声明字段：provider 身份、baseUrl、api、models 与 modelOverrides。内嵌 apiKey/header 秘密仅在用户明确勾选凭据导入后转入秘密存储；环境引用须能在电脑已允许环境中解析。以命令求值的字段（如 `!command`）、执行扩展及未知字段列为阻塞/未支持项，不能先落地到原生配置再提示。需保留的有效非敏感声明原样映射，不把当前上游新增字段默认为 1.4.0 支持；解析失败不写原文件。角色只导入名称、职责、允许工具、模型/思考声明，含执行代码部分不自动启用。

## 7. 目录、设备、连接与更新

| 路由/通道 | 规格 | 边界 |
|---|---|---|
| 既有 `POST /machines/:id/list-directory` | 增加管理模式范围版本和明确拒绝原因；返回目录真实允许范围内子项 | 无 roots 则拒绝，访问时核对链接真实目标，不因项目清单为空开放全盘 |
| 桌面 `workspaceAccess` IPC | `{mode:scoped,roots[],expectedRevision}`，预览后保存 | 只限管理窗口；路径授权不通过任务网页/普通手机 API 扩大 |
| `GET /connection-status` | 本机 Hub、Runner、HTTPS/TLS、当前设备连接各自 status/error/observedAt，支持协议范围 | 只返回安全状态；二维码已生成不表示公网入口已通过 |
| 本机 `createPairingTicket` IPC | 创建绑定 Hub/namespace、可授设备能力、5 分钟单次票据，二维码展示有效期 | 不带 CLI 根 token；票据不进日志，不给普通网页创建权限 |
| `POST /devices/pair` | `ticket,clientRequestId,displayName,appVersion` | 票据单次兑换，事务保存设备后一次响应返回设备凭据与 JWT；手机存入系统保护存储。重复兑换不重发秘密，不可凭 clientRequestId 匿名取令牌 |
| `POST /devices/token` | 设备刷新凭据 | JWT 关联 deviceId/ns；设备有效性每次认证/刷新都检查，撤销不等待 JWT 自然过期 |
| 本机 `listDevices/revokeDevice` IPC | 设备摘要及 `deviceId,expectedRevision` | 撤销只让该设备失效、关闭其活动 SSE/请求与 SDK 授权交互；不停止电脑任务或其他设备 |
| `POST /devices/enroll-legacy` | 已验证旧配对材料 + 明确升级确认 + 新设备身份 | 受控换取设备身份，手机成功保存后删旧共享材料；原共享材料没有被单设备撤销神奇失效，见 DESIGN 9.2 |
| `GET /updates/android` | app versionCode/系统/ABI、更新协议版本；返回配套包的 `packageId,versionCode,versionName,minSdk,abis,signingIdentity,taskProtocolRange,updateProtocol` | 更新协议本版定为 1，产品 v0.2.0 不当 Android versionCode 或任务协议整数；协议不匹配页无需正常任务 Graph |
| `GET /updates/android/:packageId/package` | 有效设备凭据/兼容更新认证 | 仅当前电脑管理选中的包，不接受任意路径；TLS 和撤销检查不豁免，不提供匿名长期下载 |
| `POST /devices/self/version` | 新 App 启动上报实际 versionCode/versionName | 更新设备实际版本；包已下载/系统安装器已打开不是安装成功 |

配对响应丢失且本机未保存凭据时，明确要求电脑重新生成短时票据；电脑按原 clientRequestId 显示该次未完成连接并可撤销，不自动重复兑换或重发秘密。配对票据只保存受保护验证材料，设备刷新凭据使用随机材料并在 Hub 存验证值，不另建加密协议。

配对身份握手同时返回 taskProtocolRange、updateProtocol 和能力，不把规划号写成协议。旧客户端没有设备认证/独立更新通道时，由电脑提供本机 APK 和短时更新二维码；临时下载票据只限指定包、短时一次用途，不可调用任务接口。没有可用网络认证则在电脑直接取得 APK 安装，不关闭 TLS 校验。更新读取与正常任务协议匹配解耦，但不与身份校验解耦。

连接等待有阶段、开始时间与错误，沿现有启动超时/晚到 webhook 规则查询同一次启动；超时只改变观测状态，不另建会话。电脑登录启动、托盘和服务退出通过管理 IPC；关闭窗口保留后台，停止服务与停止某任务分别说明。

## 8. SSE 与离线恢复

沿现有 `/api/events` 游标协议和 `connection-changed` 的 replay verdict；**不新增第二条通知事实链**。新增轻量失效事件 `project-updated/task-updated/task-member-updated/configuration-updated/model-connection-updated/operation-updated/device-revoked`，含对象 ID、machineId、revision、observedAt 及必要安全摘要。秘密、OAuth URL/用户码、原生认证内容不进入广播。授权页按其安全 session ID 获取详情。

SDK 进入新交互或授权阶段改变时，推进原授权 operation 的 revision 并发安全 `operation-updated`；授权页据此读取当前 interaction，不能依赖凭据保存后才发生的连接变化。其他设备收到安全提示也无权取得该交互的秘密字段。

项目列表/跨任务提醒订阅 namespace 内 `all=true`；已有 session/machine 过滤语义保留，新增组织事件必须被明确匹配，不能假设 sessionId 过滤会接收全部项目变化。任务关注服务按关注对象映射和既有过滤维护自己的订阅/游标，App 切项目不改变服务关注目标。不同连接的事件不具有共同顺序，对象 revision 只接收更高值，重复事件幂等处理。

游标按 Hub、namespace、完整订阅过滤集合分别保存，持久处理事件后再前进；heartbeat 无 ID 不清游标。`replay=ok` 使用回放，`gap`（包括 Hub 重启）重新取资源/操作/请求真实状态再恢复在线操作。离线缓存保留最后同步时间，不用缺失事件推断完成、空队列或审批未处理。重新打开只补齐，不将旧历史全部作为新通知，不自动启动旧关注。

## 9. 存储、迁移与公共影响

| 持久职责 | 关联与写入要求 |
|---|---|
| projects / project defaults | namespace+machineId+真实路径身份去重，软移除；显示名与路径可分别变化，真实文件系统比较不简单全部小写 |
| tasks / members / native bindings | 稳定 task/member、原生 profile/session、HAPI session 和 bindingRevision；原生身份唯一映射，不能按标题/CWD 合并独立历史 |
| executions / member executions | 本次参与者、原生 turn、开始/结束/未知事实；创建中的成员也进入停止核对集合 |
| configuration / snapshots | 每层 revision、已解析不可变快照、desired/effective 与字段回读结果；队列项引用快照 |
| operations / delivery associations / requests | 沿现有队列消息/控制记录扩展关联，投递前持久身份；唯一决定、幂等/未知结果不得靠内存保存 |
| connections / auth session metadata | 非敏感连接/版本、发起设备、有效期、安全状态；秘密在电脑受保护存储，不进通用记录 |
| devices / pairing tickets / package metadata | 可撤销设备凭据引用、状态、能力和版本；一次票据状态与并发兑换事务化，APK 路径仅电脑维护 |

现有 `desktop.json.projects` 只作为显式迁移来源：在 Hub 可用后事务导入现有项目并记录迁移结果，再让管理端读 Hub；不得继续双写两份清单。原项目对应的开放范围仅保留原已授权目录，不自动扩大至父目录。零项目时保持 scoped 空范围拒绝。

已有 HAPI session 初次关联按可靠机器/原生身份生成稳定单主任务；缺少机器/目录映射的记录保留在“待关联历史”，不能静默丢弃或猜项目。第三方原历史文件不改写，失败逐来源反馈。草稿以明确旧 session 映射到 task/member，未能确认的草稿留可恢复旧键，不复制到猜测的新任务；手机数据迁移保留配对材料直到新凭据成功持久保存。

迁移在现有数据库版本机制内事务执行，失败回滚该事务并保留原记录；受管进程状态需重新同步，不能只迁移表就标已就绪。不在文档阶段分配假定的最新数据库版本号。普通源码与可重建产物复用版本记录，无额外快照/备份体系。

这些是本版本必要的新增公共接口、共享 schema、权限与迁移影响说明。阶段二需同步 shared、CLI/Hub、Android 及受影响 Web 消费者；命中现有 chat fixture 生成输入时按仓库规则生成，不手改。阶段一只完成语义、字段和失败处理设计，尚无接口实现、数据库迁移或请求实测。

## 10. Hub、Runner 与受管进程的内部契约

以下名称属于拟新增/扩展的 HAPI 内部方法，不是 Pi 原生命令。复用现有 Socket.IO `/cli` 的机器/会话 RPC 注册及回执模式；Hub 先验证 namespace、设备权限与对象关联，CLI 再验证本机和运行绑定，不能直接透传手机指定的 PID/原生文件路径。

| 内部方法/消息 | 路由与最少载荷 | 确认依据 |
|---|---|---|
| 扩展 `SetSessionConfig` | 成员会话；`operationId,taskId,memberId,bindingRevision,runtimeId,configSnapshotId,desired` | 成员互斥区提交后的字段回读和 effectiveRevision，不是 write stdin 成功 |
| 扩展 `QueueControl / QueueSnapshot` | 主运行端；既有控制/sync 字段加 `taskId,executionId,bindingRevision` 及逐成员/快照关联 | 保留现有 revision/prepare-observe-commit，新增关联不能删旧语义；任务全部停止由成员结果与在途记录共同确认 |
| 新增 `ModelConnectionControl` | 机器 Runner；`operationId,connectionId,expectedRevision,action,payload`，action 为 credential/auth-begin/auth-respond/auth-cancel/logout/refresh/import | Runner 路由到同版本 SDK 工作进程；授权/输入另带 authSessionId/interactionId，秘密 payload 不进通用日志或 operation.request |
| 新增 `TaskMemberControl` | 任务主运行端；`operationId,taskId,parentMemberId,executionId,bindingRevision,action,memberId?,roleDefinitionId?,configSnapshotId?,assignment?` | action 为 create/inspect/wait；create 保存 memberId/启动关联后才派发 assignment，不能从调用者接受任意程序/环境/权限 |
| 运行事实上报 | 已认证机器/会话；`taskId,memberId,runtimeId,executionId,nativeTurnId?,revision,kind,data` | Hub 核对绑定后保存成员/操作/队列事实；未知旧 runtime 事件不覆盖新绑定状态，原消息历史仍按原会话保留 |

原生 RPC 命令统一关联 `commandId → operationId/deliveryId/memberId/runtimeId`；Pi 命令补齐 id 和相应响应类型，多个待响应不能仅凭 response.command 或到达顺序匹配。stdout 只按 JSONL 协议解析，stderr 只作脱敏诊断；SDK 工作进程也使用受控 stdin/stdout 请求/响应，秘密不通过进程参数。其进程退出意味着待交互失败/待确认，不意味着登录成功或已退出厂商账号。

Pi 受管成员扩展运行在 Pi 子进程，不能直接调用 Runner 内存方法。采用主 CLI wrapper 持有的**仅回环地址、随机端口、每次运行随机 capability token** 的窄本机通道，提供成员 create/inspect/wait 及安全结果读取；token 只在受管进程启动环境中传递，绑定 task/member/runtime/允许动作，不使用 CLI 根 token，不进入工具参数、模型上下文或日志。请求核对 token、调用成员和执行代次，浏览器来源/CORS 不予开放，接口不接受任意 Shell/文件路径/密钥写入。该通道仅转同一受管成员服务，不保存第二份任务状态。

现有 `runner/controlServer.ts` 只绑定 127.0.0.1，当前没有远程鉴权层，**不能因是本机地址就把秘密写入或高权限成员管理直接加到现有开放处理器**。新增窄通道复用现有 Fastify/校验依赖，不暴露到 Hub 反向代理。wrapper 关闭或重启即使旧 token 失效；重启后成员恢复须通过重新核对和显式新绑定，旧请求不能切到新 runtime。该措施隔离误路由与普通客户端，不声称阻止同一 Windows 用户下的恶意程序。

成员扩展的工具调用由主模型提出分工，Runner 依据已经确认的角色/模型/权限创建成员；成员启动、出队、steer 与停止共用屏障。停止先取得屏障则 create 返回受阻，不产生进程；create 已登记则必须被 stop 集合核对。子进程中的工具审批仍沿其自己的 Pi extension UI→HAPI session→Hub 请求服务回传，不能借成员通道绕过审批。

本节定义接口目标。当前已有 shared schema、SDK 授权进程、wrapper 私有成员通道及 CLI 凭据认证的 `/cli/sessions/:id/harness-runtime` 内部入口；原生 Pi 不支持的接口仍不伪装成原生命令。成员调用固定当前 task/member/runtime/execution/localId，普通输入用 begin/settled，内置命令用 permit 核对屏障；localId 区分同一批次内多次成员工作，迟到回执不可覆盖后一次。创建、原操作查询及结果读取沿同一受管成员服务。
