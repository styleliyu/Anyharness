# v0.2.0 原生接口与能力核对

日期：2026-11-06。范围：HAPI 现有源码、本机已安装程序的公开包元信息/接口源码、Pi 官方 RPC/扩展/子 Agent 参考源码。只读核对及 Codex 版本/帮助查询；没有执行模型请求、登录账号、扫描私人会话内容、调用可能创建会话的模型探测、安装或实现桥接。

本文回答“接口是否存在、现有适配能否直接落实、缺口如何处理”。**源码可行不等于已在这台电脑完成 RPC 联调，也不等于本版本已经实现。** 对应 [PRD](PRD.md)、[DESIGN](DESIGN.md)、[EXECUTION](EXECUTION.md)。

阶段一设计补充已完成：[BRIDGES](BRIDGES.md) 将 N01–N16 落到启动/授权/配置/成员/控制方案，[API-CONTRACT](API-CONTRACT.md) 规定公共接口与必要迁移，[MOBILE-UI](MOBILE-UI.md) 规定页面和状态。本文仍保留只读事实与未验证边界，不因设计完成改成“原生已可用”，本次没有重跑分发程序或模型核对。

## 1. 实际核对对象

| 对象 | 当前证据 | 结论边界 |
|---|---|---|
| Pi Desktop | 桌面快捷方式指向 `D:\Pi\Pi Agent Desktop\Pi Agent Desktop.exe`；只读其 `resources/app.asar`，外壳包 `@dlyzzt/pi-desktop` 0.4.3 | 桌面外壳版本与引擎版本不同，不能按截图或外壳版本推定 CLI |
| 本机 Pi 引擎 | 同一归档内 `@earendil-works/pi-coding-agent`、`pi-ai`、`pi-agent-core` 均为 1.4.0；核对 `dist/modes/rpc/`、`core/model-runtime.d.ts`、`core/extensions/types.d.ts` 和 provider 实现 | 当前 PATH 未找到 `pi`；归档中有 CLI 入口不代表独立 Node/Bun 可直接执行私有 Electron 归档。未启动 Pi CLI/RPC，未改 Pi Desktop |
| 本机 DSH | `D:\DLH\resources\app.asar` 中 `dsh-acp`、`dsh-acp-app`、`dsh-desktop-host` 为 0.2.1-rc.2；存在官方 `dsh.cmd` ACP 入口 | `agentInfo.version` 在 ACP 实现中是 0.0.1，不能用它覆盖实际包版本；本次没有重新执行旧模型联调 |
| 本机 npm Codex | 包元信息与无副作用 `codex --version` 均为 0.166.0，`codex app-server --help` 确认 stdio 入口 | 未启动 app-server 握手/模型列表/线程，也未以当前桌面 App 自带的另一份 Codex 二进制混作同版本 |
| 当前 HAPI 接入 | 本仓库 `cli/src/pi/`、`cli/src/dsh/`、`cli/src/codex/`、通用模型/历史模块与共享契约 | 是实际适配源码证据；未运行完整测试、构建或能力探测 |

本机归档只读取程序分发文件，没有打开 `auth.json`、用户聊天或密钥。上游 `main` 文档用于补充接口语义，不能取代本机 1.4.0 的接口核对，也不表示未来任意版本保持兼容。

## 2. Pi：可复用能力与缺口

| 编号 | 本机/源码确认的事实 | 能否直接落实方案 | 处理办法 |
|---|---|---|---|
| N01 启动 | Pi 引擎 1.4.0 包含 CLI/RPC；HAPI `runPi` 用 `getAgentLaunchCommand('pi')` 启动 `--mode rpc`，本机 PATH 无独立 `pi` | **当前电脑未满足启动条件**，不能把已装 Desktop 显示为 HAPI 已可运行 | 环境页区分 Desktop/SDK/CLI；后续接入独立受支持 Pi CLI，或明确兼容的本地宿主。启动规格需包括程序、参数、环境，不能把 Desktop EXE 当 CLI，也不能只指向 node 而漏掉入口。安装/宿主实现均后置 |
| N02 模型与思考 | 原生有 `get_available_models`、`set_model`、`get_state`、`get_available_thinking_levels`、`set_thinking_level`；HAPI 已有模型切换/思考设置，但命令类型尚无 `get_available_thinking_levels` | 模型可复用，准确档位与实际生效回读**需要补适配** | 使用当前模型返回的真实档位，扩展命令/共享能力；思考设置后读 `get_state`。1.4.0 会将不支持的思考值钳到实际档位，成功 ACK 不能证明请求值原样生效 |
| N03 参数形式 | 原生 RPC 的思考参数是 ThinkingLevel 枚举，不接受任意厂商的数值预算字段 | **不能统一承诺预算滑块/输入框** | 本版本按运行端实际可表达的枚举/关闭状态展示，保留服务商有效标签；不能表达的预算控件隐藏并说明，不自造 RPC 参数。模型与思考分两次提交，处理非原子部分成功 |
| N04 登录与刷新 | 本机 RPC 命令联合及处理分支没有通用 login/logout；1.4.0 SDK `ModelRuntime` 有 `login`、`logout`、`setRuntimeApiKey`、`refresh`，`AuthStorage` 主要是存储接口。`get_available_models` 只取当前运行进程的可用目录快照 | **不能把 `/login` 当普通 prompt/RPC 发送，也不能只导入配置就认为所有运行进程刷新了** | 后续用版本匹配的 SDK/受管宿主桥接 AuthInteraction，把 URL/设备码/输入/取消投递到两端；不是新增推理引擎。明确写入的私有认证目录，并刷新当前任务进程；无现成刷新通道时在空闲且队列受控后重启/恢复同会话，不能中断当前轮或重放输入 |
| N05 权限 | Pi 原生没有 HAPI 可直接切换的权限模式；本机 `ToolCallEventResult` 可阻止调用，RPC 支持 confirm/input 等扩展交互，HAPI 有对应 UI 请求桥接 | **有扩展实现依据，当前不具备完整标准策略** | 增加受管执行前扩展，范围检查和 one-shot 经已有请求通道返回；所有成员使用同一策略。钩子不约束任意扩展直接调用 fs/进程，私有运行配置不能自动加载未授权执行扩展；不把它称作 OS 沙箱 |
| N06 子 Agent | 上游示例以 `--mode json -p --no-session` 启子进程；JSON 模式无交互 UI，示例不保存原生子会话；取消使用对子进程的 SIGTERM/SIGKILL | **示例不能原样兑现手机审批、持久成员历史、重连和完整任务级停止** | 在已有 Pi 接入上建设受管成员扩展：子成员使用持久 RPC 会话，登记 task/member/原生会话及本轮关联，转发其扩展审批。取消先逐成员原生 abort/settled，再核对已登记执行；Windows 异常清理复用已有受管进程树机制并检查结果，不能只凭父进程退出判停 |
| N07 队列与停止 | 本机原生有 `clear_queue` 和 `abort`，`abort` 只结束当前操作；上游说明队列不清除可继续执行。HAPI Pi 的 Abort 处理结束后仍调用 `pumpPromptQueue()`，没有 DSH 那套 QueueControl/QueueSnapshot 处理 | **当前不满足停止冻结旧队列与明确恢复** | Hub/CLI 控制屏障、冻结及幂等回执要扩展到 Pi；原生已接收项与 HAPI 未投递项分别核对。在屏障内取回/确认原生队列并按原 localId 保存，不能把 clear_queue 的文本直接重建为新消息；状态未知不重放，未完成前不开放受控停止/恢复能力 |
| N08 模型发现副作用 | HAPI 机器级 Pi 模型探测会启动 RPC，保留扩展加载；并非只读取程序文件。Pi 历史默认从 `PI_CODING_AGENT_SESSION_DIR`、`PI_CODING_AGENT_DIR/sessions` 或 `~/.pi/agent/sessions` 查找 | **不能把刷新目录/发现历史当作无条件纯文件扫描** | 程序发现仅核对入口/元信息；模型刷新使用明确受管配置和允许的扩展。历史根目录单独声明，可从用户指定的 Desktop/CLI 配置确定，不能因默认根为空就说 Desktop 没有任务；本次未扫描用户会话 |

### 2.1 登录提供方的实际情况

本机 1.4.0 的 provider 源码有以下声明；没有进行账号登录、模型列举或付费请求验证：

- `openai` 同时声明 API Key 与 ChatGPT 订阅 OAuth；另有 `openai-codex` legacy provider。不能因两个名字都含 OpenAI 就混用路由/认证。
- `deepseek` 声明 API Key，不据此提供虚构 OAuth。
- `kimi-coding` 同时声明 API Key 和 Kimi Code 订阅 OAuth；Moonshot/区域端点仍是各自连接，不能互换认证。之前仅写 Kimi Key 的范围可扩充为实际声明的登录路径，实际登录仍待联调。
- SDK 登录交互类型包括 auth_url、device_code、文本/秘密/选项及 manual_code；这是可桥接输入类型，不保证每个服务商都采用设备码，也不保证手机能接收电脑的 localhost 回调。

采用对目标版本 SDK 的薄授权桥接，不向模型发送密钥，不把 TUI 登录指令包装为普通消息。导入后需要处理当前运行端模型缓存，凭据保存、目录刷新、实际可调用仍是不同状态。

### 2.2 模型与思考的部分应用

本机原生把模型与思考作为独立操作，HAPI 也先提交模型再提交思考。可能模型已更换、后一步失败，或思考被原生钳制。此前“失败一律保留整组旧配置”的表述不能由现有接口保证。

采用：在运行端互斥区提交并回读实际模型/思考；能确认的字段按实际显示，未应用字段保留原值，部分应用清楚提示。超时/读回失败保持待确认并禁止按猜测配置继续派发，先核对；只有明确成功才能写有效配置。若要回滚必须单独确认回滚成功，不能自动声称全部恢复。已有排队批次仍保留原配置快照。

### 2.3 受控队列的实现方向

停止冻结不能只新增一个 abort 按钮。设计以 HAPI 队列和原 localId 为事实源，受控模式下普通后续输入保留在 HAPI，准备实际执行时才派发单个 prompt；停止先关闭出队和成员派发，再处理原生操作。避免同时维护一份未登记的 Pi follow-up 队列。

已经进入 Pi 的 steer/follow-up 需要可核对的投递账目；`clear_queue` 返回文本没有 HAPI localId，重复文本不能仅按正文匹配成消息身份。若不能可靠关联原生剩余项，就保持 unknown 并禁止自动重放，不能清空后以新消息 ID 重建并宣称已冻结。后续必须覆盖重复文本、取消时正在派发、超时和进程重启这些具体竞争条件。

## 3. DSH 与 Codex

| 编号 | 核对结果 | 不支持/未验证与处理办法 |
|---|---|---|
| N09 DSH 模型/思考 | DSH ACP 0.2.1-rc.2 通过 `session/set_config_option` 返回 configOptions，有 model 和 `thought_level` 选择；提供方默认思考值可能是空字符串 | 接口核对时 HAPI 静默 ignore effort。2026-11-09 源码已增加原生选项桥接、setter 回包回读、输入模型/思考快照和手机控件；空字符串在公开选择中映射为 null，在原生调用中保留。回包缺少实际配置时保持未知并停止派发，不退回旧缓存假装成功。已有定向检查和编译结果，尚未做 DSH 真实模型/设置联调 |
| N10 DSH 登录/恢复 | ACP initialize 声明 `authMethods: []`，authenticate 是空完成；有 list/resume/close，resume 会拒绝已经活跃的会话 | 不能把空 authenticate 成功当作模型已登录，也不能把另一个 DSH Desktop 正在运行的会话直接 resume 接管。登录仍由真实凭据/原生服务配置处理；未接管活跃记录只读，保留原对象，不强制关闭后假装无缝恢复 |
| N11 DSH 取消与队列 | `session/cancel` 是通知，返回发送成功不证明停下；当前 HAPI DSH 有 QueueControl/QueueSnapshot、轮次退出核对 | 复用既有 DSH 控制实现与首版证据；本次不重跑模型。多成员任务仍需新成员关系/汇总，不从单会话取消推出全部子成员停止。DSH 机器级目录探测会 newSession，本次未调用，不当作纯版本检查 |
| N12 Codex 原生接入 | CLI 0.166.0 自报及帮助确认 app-server/stdio；HAPI 包含 model/list、thread/resume、turn/interrupt 和 supportedReasoningEfforts/沙箱审批类型 | 本次未做该二进制方法握手，不能把 HAPI 类型定义写成已联调。继续使用当前线程/模型列表真实能力；不能直接复用 Pi 登录/任意服务商给已有 Codex 线程，思考由当前 model/list 实际返回决定 |
| N13 跨运行端与历史 | HAPI 有 Pi/Codex/OpenCode 本地发现和 Pi 原生 switch/fork/clone 等入口 | 不存在把任意 Pi/DSH/Codex 原生上下文互换的通用接口；读取、恢复、活跃接管分别判定。Codex/Pi 也没有查到 DSH 式现成 QueueControl 处理，不能扩大其冻结语义承诺；未补齐时明确缺失且不伪装成受控停止 |

DSH 的原生版本与旧联调相同，但本次只是分发代码核对；既有通过结果按历史范围复用，不把这次审查写成新的模型实测。Codex Desktop 同时有自己的执行文件，本记录只确认 npm CLI 0.166.0。

## 4. 原生接口之外的产品能力

| 编号 | 缺口 | 处理办法 |
|---|---|---|
| N14 项目/配置/设备/更新 | 原生程序并不提供 AnyHarness 的统一项目清单、跨手机配置 revision、单设备撤销和独立 APK 更新服务；当前 HAPI 管理也未全部具备 | 这些按 DESIGN 由 Hub/桌面/Android 的新组织与管理接口实现，不能因为原生没有就取消项目驱动目标，也不能称原生已支持 |
| N15 零项目与浏览范围 | 当前桌面要求至少一个项目才启动；Runner 无 roots 有不限制语义 | 需要明确的管理模式空范围拒绝策略、独立浏览根与项目清单，不能只删除启动校验或省略根参数 |
| N16 附件与工具配置 | 本机 DSH ACP 声明 audio/embeddedContext 为 false，image 按实际模型判定；HAPI DSH 启动明确传空 mcpServers，不能直接注入通用 MCP 列表 | 手机显示了附件/技能/MCP 设置不代表各原生入口支持同一协议。DSH 电脑文件引用沿用已验证路径，图片按能力；PDF/音频不能一律伪装 ACP 原生输入。工具/扩展配置按运行端分别接入，缺失项说明不可用，不静默忽略 |

这些属于后续版本实现工作。本次没有新建 API/数据库迁移、修改 CLI、提取/复制引擎到项目、安装依赖或更新服务。

## 5. 对阶段计划的影响

接口级结论：单会话模型/历史/流式与部分配置有复用基础；GUI 登录、准确思考回读、标准权限、持久多成员及停止冻结**都需要桥接**。没有发现可直接宣称的“装上 Pi Desktop 即满足全部新任务能力”路径。

本轮只读核查完成，但并未达到运行就绪。后续优先顺序：受支持启动入口与目标版本 → 私有运行/认证配置和权限钩子 → 受管 RPC 成员与稳定历史 → 队列冻结/全部停止与配置回读 → 两端界面及管理。每项按已定产品规则实现，真实协议联调、拒绝/取消效果与模型调用仍后置；未经验证不标可用，不用隐式降级替代目标。

阶段一现已把上述顺序补成设计规格：独立 CLI/RPC + 同版本 SDK 授权工作进程，不以 Desktop 私有包作为启动入口；部分配置应用需回读并明确接受/重设；受管成员与出队共享停止屏障。接口字段、迁移和手机页面已定，**阶段一设计完成、阶段二尚未开始**。实际入口/方法握手在阶段二接入时核对，模型/登录/执行效果在阶段三验证，不把安装或运行测试塞入当前文档授权。

## 6. 资料入口

本地 HAPI 源码：

- [Pi 运行/配置/停止](../../../../cli/src/pi/runPi.ts)、[RPC 类型](../../../../cli/src/pi/types.ts)、[Pi 扩展交互](../../../../cli/src/pi/extensionUiHandler.ts)、[模型字段解析](../../../../cli/src/pi/schemas.ts)。
- [Pi 机器模型探测](../../../../cli/src/modules/common/piModels.ts)、[Pi 历史根与读取](../../../../cli/src/modules/common/piSessions.ts)、[DSH 模型探测](../../../../cli/src/modules/common/dshModels.ts)。
- [DSH 入口与配置处理](../../../../cli/src/dsh/runDsh.ts)、[DSH 模型/队列/取消](../../../../cli/src/dsh/dshRemoteLauncher.ts)、[ACP 配置与取消](../../../../cli/src/agent/backends/acp/AcpSdkBackend.ts)。
- [Codex app-server 适配](../../../../cli/src/codex/codexAppServerClient.ts)、[类型](../../../../cli/src/codex/appServerTypes.ts)、[现有 Windows 进程处理](../../../../cli/src/utils/process.ts)。

本机 Pi 归档内部核对的具体条目：`node_modules/@earendil-works/pi-coding-agent/package.json`、`dist/modes/rpc/rpc-types.d.ts`/`rpc-mode.js`、`dist/core/model-runtime.d.ts`、`dist/core/agent-session.js`、`dist/core/extensions/types.d.ts`；pi-ai 的 `dist/auth/types.d.ts` 及相关 providers 源码。DSH 核对 `dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js` 与各包 package.json。只读这些分发内容，不执行模块。

上游补充语义：[Pi RPC](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc.md)、[RPC commands](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/rpc-commands.md)、[扩展](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md)、[子 Agent 示例源码](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/examples/extensions/subagent/index.ts)。上游分支会变动，本次依据为 2026-11-06 读取内容与本机 1.4.0 对照，未冻结或安装上游版本。
