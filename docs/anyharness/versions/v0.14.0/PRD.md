# AnyHarness v0.14.0 产品需求规格（PRD · 全链路稳态加固、干净双向同步与秒级热更新）

- **文档角色**：`v0.14.0` 功能需求（FR）与非功能验收标准（NFR）
- **前置依赖**：建立在已归档 `v0.11.0`–`v0.13.0` 基线及当前工作区第一轮现场热修（14 个未提交文件，详见 [EXECUTION.md](EXECUTION.md#baseline-hotfix)）之上。
- **核心定位**：
  - 从「能通」走向「**长期稳定、不出错、出错能自愈、更新不折腾**」：覆盖 **手机 App ↔ 双通道网络 ↔ Hub/SQLite ↔ 桌面宿主/Runner ↔ AGY / DSH / Codex** 整条链路；
  - 优先采用 **事前防错（不让状态写坏）** 而非事后兜底重试：锁死桌面会话身份、坚持原生文件单一事实源、引入删除墓碑、消除系统提示词噪音；
  - 建立 **电脑 3 秒增量热更 + 手机一键应用内升级** 闭环，彻底告别每次小改都重打 250MB 安装包。
- **触发口令**：**「开始 v0.14.0」**（Stage 0 网络与发信稳态 → Stage 1 三大连接器防呆与远程自救 → Stage 2 单一事实源同步与墓碑 → Stage 3 秒级热更新与 UX 收口 → Stage 4 真实场景验活与双端发版）
- **状态**：已发布并归档（Read-Only）
- **最近更新**：2026-12-06
- **渐进式阅读提示**：按 [EXECUTION.md](EXECUTION.md) 当前 Stage 的锚点索引切片读取，无需一次预载全篇。

---

## 1. 功能需求（按 Stage 切片）

### Stage 0 · 双通道网络稳态、SSE 心跳与发信幂等 {#fr-stage0}

- **FR-0.1 探测连接池复用与局域网无感热升舱（LAN Auto-Upgrade）**
  - Android 端点测速（`EndpointRouter`）复用共享 `OkHttpClient` 连接池，避免每次探测冷启动 TCP+TLS 握手导致的高延迟误判与耗电；
  - 当手机已连接 Wi-Fi 且当前错误停留在 `PUBLIC` 公网通道（如亮屏瞬间 Wi-Fi 尚未稳定触发降级）时，后台按低频退避策略静默探测局域网地址；一旦局域网恢复可达，自动平滑切回 `LAN` 直连并重绑 SSE（保留游标零丢帧），避免长时间卡在 `1500ms` 跨网隧道。
- **FR-0.2 SSE 主动保活跑赢隧道空闲掐流**
  - 将 Hub SSE 默认心跳间隔从 `30s` 缩短至 `20s`，主动压在 Cloudflare Tunnel 与运营商 NAT 常见的空闲断流阈值之内，减少无谓重连（如 `stream canceled by remote with error code 0`）。
- **FR-0.3 休眠发信原子唤醒与 `localId` 强幂等**
  - 手机向休眠窗口发送消息时，合并为单次请求（由 Hub 内部串行原子完成「单飞唤醒 + 投递」），跨公网往返从 2 次 RTT 降为 1 次 RTT；
  - 同一会话的并发唤醒请求合并复用，若唤醒返回了替换后的 `sessionId`，投递必须准确落到新 ID；
  - 网络抖动重试携带相同 `localId` 时，Hub 必须幂等去重，严禁把同一句话重复发给 Agent 执行两次。
- **FR-0.4 公网绕行代理智能诊断提示**
  - 桌面端连接诊断在检测到公网通道 RTT 持续 `> 800ms` 时，给出清晰可操作的中文提示（例如检测到 `cloudflared.exe` 可能被本机代理 / TUN 劫持绕行海外节点，建议在代理规则中将 `cloudflared.exe` 设为 `Direct` 直连以降低延迟）；
  - 本机回环与局域网健康探测严格绕过系统 HTTP 代理，不受代理波动干扰。

### Stage 1 · 三大 Agent 连接器防呆、宿主温控与远程自救 {#fr-stage1}

- **FR-1.1 AGY 桌面身份不可变锁与自动重连**
  - 凡来源于 Antigravity Desktop（`sessionOrigin === 'desktop'` 或原生库位于 `.gemini/antigravity`）的会话，**严禁**在 `127.0.0.1:9333` 不可达（如 Antigravity 崩溃自重启变为 `--remote-debugging-port=0`）时静默降级到 `agy.exe` 覆写 `agySessionId`，彻底杜绝窗口永久与桌面脱钩；
  - `9333` 断连时返回结构化错误码 `AGY_DESKTOP_BRIDGE_OFFLINE`，明确区分「Antigravity 未运行」与「Antigravity 正在运行但未开启 9333 调试端口」；
  - CDP WebSocket 闪断时自动重连并重新发现 `/json/list` 主渲染页 target；修复软拒绝匹配正则，避免误命中普通英文单词（如 `"it"`）。
- **FR-1.2 手机端直接新建 Antigravity Desktop 对话窗口**
  - 支持在手机端向已开启 `9333` 直连的 Antigravity Desktop 发起新建自由对话（`new-conversation-button`）或项目内新建对话（`项目内新建对话`），创建后自动捕获并绑定桌面 `/c/<uuid>`。
- **FR-1.3 手机端远程一键重挂电脑 Antigravity `9333` 调试端口**
  - 桌面端心跳持续监测 `9333` 端口健康状态；发现 `Antigravity.exe` 丢失调试端口时仅记录日志并主动更新状态灯，**后台巡检绝不自动结束用户进程**；
  - 提供受控的远程维护动作（桌面设置提供总开关，默认开启）：用户在手机报错卡片上**主动点击「在电脑上重挂调试端口」并完成二次确认**后，先检查是否存在正在进行的 AGY 桌面生成，再执行温和关闭（优先 `CloseMainWindow` / 非强制退出），随后自动附带 `--remote-debugging-port=9333 --remote-debugging-address=127.0.0.1` 拉起 Antigravity 并验活；仅当温和关闭超时且用户显式勾选清理卡死托盘残留时，才允许强制清理无响应孤儿进程。
- **FR-1.4 DSH ACP 抗噪握手与回合间自动续接**
  - DSH ACP 传输层在 `initialize` 握手完成前自动忽略 stdout 非 JSON 启动横幅（如 `Checking for update`），防止误报 JSON-RPC 解析失败；
  - 回合间隔中若 `dsh` 子进程意外退出，下次发消息前自动重拉起进程并通过 `session/load` 续接同一 `dshSessionId`；若续接失败，完整透传 stderr 与错误详情至手机端。
- **FR-1.5 Codex App-Server 断连对账**
  - Codex 在 `codex app-server` / Desktop Daemon Proxy 闪断导致 `INDETERMINATE`（不确定回合是否已提交）时，重连后先调用 `thread/read` 核对最后一条用户消息是否已落盘：已落盘则仅重订流，未落盘再决定补发，避免重复执行命令或重复计费。
- **FR-1.6 宿主 RPC 假死探针与闲置 Runner 温控回收**
  - Hub 向会话投递 RPC 前若发现旧 Runner 句柄超时假死，自动清理陈旧在线态并允许干净重拉起，不再把僵死会话的 `409/503` 直接甩给手机；
  - 长时间闲置（默认 `30min` 无活跃回合与交互，可配置）的后台 CLI 包装子进程自动优雅休眠释放内存；历史由原生文件承载，下次发消息按需毫秒级唤醒且零丢数据。

### Stage 2 · 单一事实源双向同步、删除墓碑与 DSH 全窗口补齐 {#fr-stage2}

- **FR-2.1 AGY 零双存流式同步与完整 Markdown 还原**
  - CDP `MutationObserver` 严格限定在 `[data-testid="conversation-view"]` 作用域内，剔除 `.sr-only` 无障碍标题、思考计时器（`正在思考 Ns`）与折叠工具/步骤块；
  - CDP 流仅推送 `live: true` **内存全量干净快照**覆盖预览（严禁 `prev + delta` 增量拼接导致 3~4 倍复读，**严禁**写入 `live: false` 行到 Hub SQLite）；
  - 增量监听 `~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`，实时将权威 Markdown（`PLANNER_RESPONSE`，保留有序/无序列表、粗体、代码块）与结构化工具/步骤（`UPDATE_STEPS`）同步至手机端并接管临时预览。
- **FR-2.2 剥离 AGY / DSH 内部系统提示词噪音**
  - 统一净化历史读取与列表标题/摘要提取：
    - **AGY**：剥离 `<USER_REQUEST>`、`<ADDITIONAL_METADATA>`、`<USER_SETTINGS_CHANGE>` 标签及临时上传 `@...\Temp\hapi-blobs\...` 原始路径包装；
    - **DSH**：过滤 `session.v4.jsonl.zstd` 中标记为 `user/message` 的系统注入块（如 `Current runtime context. This snapshot supersedes...`、`<system-reminder>`、`<available_skills>`），仅保留真实用户输入与回复。
- **FR-2.3 删除会话墓碑机制（消灭“删不掉的窗口”）**
  - 删除本地镜像会话时在 Hub SQLite 记录墓碑（不误删用户电脑原生磁盘文件），后续 `localSessionSync` 自动跳过该会话，杜绝刷新后“死而复生”；
  - 仅当该原生会话文件后续在电脑端真正产生了**新用户消息**（`modifiedAt` 显著推进且 `lastUserMessage` 哈希变化，忽略纯文件索引/mtime 抖动）时才重新浮现，兼顾“彻底隐藏旧垃圾”与“电脑续聊不丢同步”。
- **FR-2.4 DSH 全窗口与项目目录完整发现**
  - 同步扫描 `~/.dsh/storages/session_projcache/sessions/*.json`（新版分片缓存）、`session_projcache.json`（旧版汇总）以及 `.zstd` 回退 `cwd`，找全全部 DSH 对话窗口；
  - 桌面端工作区自动发现纳入 `~/.dsh/storages/workspace.json` 注册项目（包含如 `C:\Users\<user>\.codex` 等不在默认 `workspaceRoots` 下的真实项目）。

### Stage 3 · 秒级热更新双端闭环与手机端 UX 收口 {#fr-stage3}

- **FR-3.1 电脑端 3 秒增量热更新**
  - 将极少变动的 Electron 外壳与高频变动的载荷（`resources/backend/hapi.exe`、`resources/app.asar`、`resources/updates/{android.apk,manifest.json}`）解耦；
  - 提供一键增量热更脚本（支持按 `--backend` / `--ui` / `--apk` / `--all` 选择性更新）与桌面端「热更新后台与配套 APK」操作：常规后端修改在 **3~5 秒** 内完成替换并平滑重启后台宿主，替换失败自动回滚备份，配置与数据库纹丝不动，无需重跑 3 分钟 250MB NSIS 打包。
- **FR-3.2 手机端应用内一键检测与极速 OTA 更新**
  - 打通 `/.well-known/anyharness-update.json` 与 `AppUpdatePanel`（保持 `updateProtocol: 1` 兼容，补充可选 `builtAt` 与 `notes`）；
  - 优先经由当前活跃通道下载（**放开私有局域网 RFC1918 HTTP** 实现 `1s` 局域网满速拉取，公网仍强制 HTTPS）；
  - 支持 **`versionCode` 升级** 与 **同 `versionCode` 构建指纹（`sha256`）变更热修** 双判新模式（通过读取已装 APK 真实 `sha256` 杜绝装完反复弹窗，仍严格拦截降级与签名不一致），并展示实时字节下载进度条与取消按钮；
  - 发现新版本时在设置页顶部（及可选轻提示横幅）提供一键「下载并安装」。
- **FR-3.3 聊天内容渲染与模型胶囊对齐**
  - 将 AGY `update_steps` 渲染为结构化步骤进度卡片（清晰区分 `已完成 / 进行中 / 待处理`）；
  - 底部输入栏模型胶囊实时显示真实可读模型名：AGY 同步 `[data-testid="model-selector-trigger"]` / 原生对话库模型；DSH 将 `["deepseek-official","deepseek-v4-pro"]` 格式化为 `DeepSeek-V4-Pro`、`deepseek-flash` 格式化为 `DeepSeek-V4.1-Flash`（未知格式安全提取短名）。
- **FR-3.4 筛选态新建窗口联动 & 设置页二级折叠瘦身**
  - 在手机端「工作台」或「工作目录」处于单一 Agent 筛选态（`DSH` / `Codex` / `AGY`）点击 `+ 新窗口` 时，默认预选当前筛选的 Agent；
  - 重构 `UnifiedSettingsTab`：将 `灵动岛与保活`、`提醒与通知`、`外观与排版` 折叠为带当前状态摘要的紧凑入口行，点击进入二级页面/底部弹层，消除设置主屏冗长滚动；
  - 手机聊天页针对 `AGY_DESKTOP_BRIDGE_OFFLINE` 渲染清晰中文状态卡与确认式「在电脑上重挂调试端口（9333）」按钮。

### Stage 4 · 真实场景端到端验活、`v0.14.0` 双端发版与归档 {#fr-stage4}

- 升级版本号至 `0.14.0`（Android `versionCode = 14`）；
- 以**定向核心单测 + 真实环境端到端实测**替代冗长低收益的全量 mock 回归，并**自动清零所有实测临时会话**；
- 执行 `AGENTS.md` 标准 Post-Round Delivery Routine 交付 Windows + Android `v0.14.0` 包，清理中间产物，并归档 `v0.14.0` 三件套。

---

## 2. 非功能需求与验收标准（NFR，全阶段适用） {#nfr-all}

| 编号 | 要求 | 验收标准 |
|---|---|---|
| **NFR-1** | **桌面身份零破坏** | `9333` 端口关闭/重启期间向 AGY 桌面会话发消息，Hub 中 `agySessionId` 保持原桌面 UUID 不变，返回 `AGY_DESKTOP_BRIDGE_OFFLINE` 并引导自救。 |
| **NFR-2** | **零复读 & 完整 Markdown** | AGY 桌面流式回复在手机端不出现重复拼接；回合完成后有序列表、无序列表、粗体、代码块与电脑端一致，SQLite 无 `agy-cdp:` 重复落盘行。 |
| **NFR-3** | **双通道自动升舱 & 低断流** | 手机先以 `PUBLIC` 连上后再切回同局域网 Wi-Fi，无需重启 App 即可在后台探测周期内自动切回 `LAN`（`<10ms`）且 SSE `resume: ok` 无丢消息；心跳间隔 `20s`。 |
| **NFR-4** | **删除零复活 & 零噪音** | 手机/桌面删除本地镜像窗口后，触发多次同步与重启 Hub 均不复活；AGY/DSH 气泡与列表摘要不裸露 `<USER_REQUEST>`、`Current runtime context.`、`<system-reminder>`。 |
| **NFR-5** | **热更新安全与速度** | 仅改后端时 `hot-sync --backend` 耗时 `≤ 15s`（含重启验活），失败自动回滚 `.bak`；Android OTA 校验 `size + sha256 + 签名一致`，拒收降级包，同 `versionCode` 装完后不再误报更新。 |
| **NFR-6** | **实测零残留** | 所有真实联调创建的测试会话（`~/.dsh`、`~/.gemini/antigravity*`、`hapi.db`）在交付前 100% 清理完毕。 |
