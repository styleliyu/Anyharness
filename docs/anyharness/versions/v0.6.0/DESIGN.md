# AnyHarness v0.6.0 技术架构与设计规范（DESIGN）

- **版本号**：`v0.6.0`
- **状态**：**Archived · Read-Only（2026-12-03 归档：Stage 0–2 架构设计已全部落地；双端构建顺延至 `v0.7.0` 末期统一执行）**
- **最近更新**：2026-12-03
- **阅读规范**：严格遵循 [EXECUTION.md](EXECUTION.md) 当前活跃 `Stage` 所列 `#anchor` 切片按需读取（每次必含 `#rl-all`），禁止跨阶段全量预加载。

---

<a id="rl-all"></a>
## 1. 技术与体验刚性红线（`#rl-all` · 全阶段必读）

| 红线编号 | 刚性约束 | 违规判定 |
|---|---|---|
| **RL-1 零跨模型上下文灌注** | 同目录多 Agent 窗口严格保持原生会话隔离；续接（含限流迷你续跑触发）仅允许投递到当前原生会话，严禁跨 Agent 拼装注入历史消息破坏官方 Prompt Cache。 | 任何跨模型拼装注入历史上下文的代码即违规。 |
| **RL-2 凭据零复制与日志前置脱敏** | 探测本机 CLI、扫描工作目录、托管 `cloudflared` 隧道与输出日志时，严禁读取、拷贝或向 Hub / 客户端 / 日志输出任何 API Key、OAuth 凭据、JWT、Tunnel Token 或一次性配对码。 | 日志或接口响应中出现未脱敏凭据即违规。 |
| **RL-3 非阻塞主循环与纯事件流** | 桌面端 Electron 主进程严禁在高频 IPC 或定时器内执行同步外部命令（`execFileSync`）阻塞事件循环；手机端与灵动岛保持纯 SSE 实时驱动，禁止新增业务轮询定时器。 | 主进程阻塞超 `100ms` 或移动端新增周期轮询即违规。 |
| **RL-4 热更新不断连与 ≤10 MiB 沙箱边界** | 调整目录可见性或 Agent 配置仅热重载 Runner，Hub 与网络接入层保持在线不断连；文件与 Diff 读取严格校验开放目录 `realpath` 沙箱与 `≤10 MiB` 体积上限。 | 目录变更踢断手机连接或越权读盘即违规。 |
| **RL-5 Claude Editorial 视觉纯洁度** | 双端与灵动岛延续 Claude Editorial 美学（宣纸暖白默认 + 炭墨暖黑 + 炭墨毛玻璃灵动岛 + 线性矢量图标），严禁回潮默认蓝紫、系统彩色 Emoji、白顶条、云端草稿夹或占半屏的重型日程表单。 | 任意新界面破坏色彩/排版/图标一致性即不过门禁。 |
| **RL-6 静态协议夹具零回归** | 移除 `web/` 后，`shared/fixtures/**` 静态样本作为 Android 协议与消息管线回归护栏保留只读；任何修改必须保证 `:core:protocol:test` 与 `:core:data:testDebugUnitTest` 100% 通过。 | 破坏 `shared/fixtures/**` 一致性测试即违规。 |
| **RL-7 多人零硬编码与局域网明文隔离** | 严禁写死个人固定域名或私有地址；默认开箱必须零配置可用；Android 仅允许对 RFC1918 私有局域网段（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）使用 HTTP 局域网直连，所有公网入口必须强制 HTTPS。 | 残留个人域名或对公网放开明文 HTTP 即违规。 |

---

<a id="arch-foundation"></a>
## 2. Stage 0 架构切片 A：去 `web/` 化与精简仓库构建链（`#arch-foundation`）

### 2.1 清理后仓库顶层拓扑
```text
AnyHarness/
├── android/          # Android 原生客户端 (Kotlin + Jetpack Compose)
├── cli/              # 多 CLI 适配器与 Runner (单文件打包为 hapi.exe)
├── desktop/          # Windows 桌面托管底座 (Electron 五层模块化架构)
├── docs/anyharness/  # AnyHarness 产品路线图与各版本三件套文档
├── hub/              # 本地 Hub 服务 (REST + SSE + Socket.IO + SQLite)
├── shared/           # 共享协议 @hapi/protocol 与静态黄金样本 fixtures/
├── AGENTS.md / LICENSE / README.md / package.json
```

### 2.2 剥离 `web/` 的构建链改造
1. **`desktop/scripts/prepare.ts`**：移除 Vite 编译 `web/dist` 与 `hub` 的 `generate:embedded-web-assets` 步骤；`cli/scripts/build-executable.ts` 直接编译纯后端 `hapi.exe`（不再传 `--with-web-assets`）。
2. **`hub/src/web/server.ts`**：无内嵌网页资源时，根路径 `/` 返回简洁状态提示 JSON/HTML（提示通过 AnyHarness Windows 底座或 Android 客户端访问），绝不因缺失 `web/dist` 报错。
3. **根 `package.json`**：移除 `"web"` workspace 及 `build:web` / `dev:web` / `test:web` / `typecheck:web` / `gen:fixtures` 脚本。
4. **完整保留 `shared/fixtures/**`**：Android 协议、分页与聊天测试直接读取静态 JSON，100% 零回归。

---

<a id="arch-desktop-net"></a>
## 3. Stage 0 & Stage 1 架构切片 B：Windows 底座五层模块化、多通道网络适配与健康延迟监测（`#arch-desktop-net`）

### 3.1 目标目录结构
```text
desktop/src/
├── config.cjs                   # 配置校验（新增 lanEnabled、ingressMode、cloudflaredToken）与安全环境构造
├── controller.cjs               # 轻量协调入口 (~250 行)：聚合各层、生命周期编排与统一快照
├── runtime/                     # ① 进程托管层
│   ├── process-runner.cjs       # 统一子进程 spawn、脱敏日志采集、优雅终止与崩溃回调
│   ├── hub-supervisor.cjs       # Hub 进程托管（支持 LAN 监听绑定 0.0.0.0 与 /health 探活）
│   ├── runner-supervisor.cjs    # Runner 进程托管与 workspaceRoots 平滑热重载
│   └── hub-client.cjs           # 本地 Hub REST 客户端（自动 401 JWT 续签）
├── network/                     # ② 可插拔网络接入层（面向多人零配置分发）
│   ├── ingress-manager.cjs      # 统一管理局域网 + 公网主通道，生成双地址配对载体
│   ├── lan-ingress.cjs          # 自动枚举本机活动 IPv4 私有网段地址（排除虚拟/环回网卡）
│   ├── relay-ingress.cjs        # 内置免费中继适配（tunwg --relay，零配置跨网默认主力）
│   ├── tunnel-ingress.cjs       # cloudflared 托管隧道（支持 Quick Tunnel 零域名 / Token 隧道 + 指数退避自愈）
│   └── custom-origin-ingress.cjs# 自定义固定 HTTPS 域名（高阶自托管）
├── health/                      # ③ 整体健康与延迟监测层
│   ├── endpoint-probe.cjs       # 分层连通性探测 + RTT 延迟毫秒采集与四级评级
│   ├── dsh-env-check.cjs        # DSH 凭据存在性与目录读写权限检查 (RL-2)
│   └── health-monitor.cjs       # 聚合五维健康报告 + 双通道（LAN + Public）延迟与状态摘要
├── services/                    # ④ 工作区与本机 Agent 发现层
│   ├── discovery.cjs            # 异步非阻塞 CLI 探测 + TTL 缓存
│   ├── projects.cjs             # 多 Agent 本机工作目录提取与归一化
│   └── workspace-service.cjs    # 开放/隐藏策略、RL-1 路径沙箱、活跃会话聚合
├── main/                        # ⑤ Electron 壳层
│   ├── main.cjs                 # 窗口、Claude 原生标题栏与 anyharness:// ES Module 协议
│   ├── tray.cjs                 # 去重托盘菜单与 Git 分支 TTL 缓存
│   ├── ipc.cjs                  # 精简 IPC 路由表（彻底清理废弃遗留通道）
│   └── preload.cjs              # contextBridge 白名单
└── ui/                          # ⑥ 前端模块化视图（原生 ES Modules）
    ├── index.html & style.css   # Claude Editorial 主题骨架与样式
    ├── renderer.js              # 顶栏/侧栏路由、轻量轮询与全局事件绑定
    ├── store.js                 # 状态中心、setHtmlIfChanged 缓存与格式化工具
    └── pages/
        ├── connect.js           # 01 连接与设备（双地址配对二维码 + 双通道延迟状态）
        ├── workspaces.js        # 02 工作目录与窗口
        ├── agents.js            # 03 Agent 环境 + 五维健康胶囊 + 高级配置弹窗
        └── settings.js          # 04 设置（多通道接入切换、cloudflared 配置、隐藏目录与日志）
```

### 3.2 多人网络适配与健康/延迟监测契约
- **默认模式（`ingressMode: 'auto'`，`lanEnabled: true`）**：
  - `HubSupervisor` 在 `lanEnabled` 为真时绑定 `WEBAPP_HOST=0.0.0.0`（全部业务接口仍受 Bearer JWT 与命名空间严格保护，仅 `/health` 开放健康探活）；
  - `LanIngress` 过滤 `os.networkInterfaces()`：挑选非内部、非 WSL/Docker/Hyper-V 虚拟网段的私有 IPv4 地址（优先 Wi-Fi / 以太网物理口），产出 `http://<lanIp>:<port>`；
  - `RelayIngress` 随 Hub 启动 `--relay` 产出公网 HTTPS 地址 `https://...`；
- **进阶模式（在「设置」内可选）**：
  - `ingressMode: 'cloudflared'`：`TunnelIngress` 通过 `process-runner.cjs` 独立托管 `cloudflared.exe`（自动探测本机或用户指定路径），支持无 Token 时启动 Quick Tunnel（解析 `https://*.trycloudflare.com`）或填写 Token 启动命名隧道（Token 通过环境变量或 stdin/脱敏参数传递，严禁出现在日志中），意外退出按 `2s → 5s → 15s → 30s` 指数退避自动拉起；
  - `ingressMode: 'custom'`：使用用户配置的固定 HTTPS 域名。
- **RTT 延迟分级（`health/endpoint-probe.cjs`）**：
  - `excellent`（`< 80ms`）· `good`（`80–250ms`）· `degraded`（`> 250ms`）· `offline`（不可达）。
  - `HealthMonitor` 同时汇总 `lan` 与 `public` 两路探测结果与五维自检，一次性输出给 `connect` 与 `agents` 页面复用。
- **双地址配对二维码协议**：
  - 格式：`hapicompanion://bind?hub=<publicOrPrimaryUrl>&lan=<http://lanIp:port>&code=<grantToken>`
  - 若当前处于纯局域网（尚未拿到公网地址或关闭公网中继），允许以 `hub=<lanUrl>` 单地址配对，保证纯内网多人零依赖也能开箱用。

---

<a id="arch-android-slim"></a>
## 4. Stage 0 & Stage 2 架构切片 C：Android 减负、双地址无感切网与「5h 限流迷你续跑」（`#arch-android-slim`）

### 4.1 Stage 0 精准减负与拆分
1. **删除云端草稿夹（`Scratchlist`）**：
   - 删除 `ScratchlistStore.kt`、`ScratchlistStoreTest.kt`、`HubGraph.scratchlistStore`、`ChatViewModel` 的 `scratchlist` 参数/方法、`ChatScreen`/`ChatHost`/`Navigation` 死透传及对应文案；
   - **保留并回归验证 `DataStoreChatDrafts`**：确保退出任意任务窗口后未发送文本/附件/引用自动落盘，再次进入原样保留不清空。
2. **删除老版单列表首页**：
   - 删除 `SessionListScreen.kt` 及 `HomeScreen.kt` 里的旧版 `else` 分支与冗余筛选弹窗代码；保留轻量级 `SessionListViewModel`（或直接由 `HubGraph` 静默刷新驱动）确保会话列表静默保鲜。
3. **拆分 `ProjectHome.kt` 为 4 个高内聚文件**：
   - `feature/home/WorkbenchTab.kt`
   - `feature/home/DirectoriesTab.kt`
   - `feature/home/QuickNewWindowSheet.kt`
   - `feature/home/HomeSessionComponents.kt`
4. **独立建立 `feature/diff/`**：
   - 迁出 `ChatScreen.kt` 中的 `fetchSessionGitChanges` 及变更 Tab UI 至 `feature/diff/SessionDiffModels.kt` 与 `feature/diff/SessionDiffPanel.kt`（供 `v0.7.0` 直接扩展类 Codex Diff 审查）。

### 4.2 Stage 2A：Android 双地址存储、自动竞速与切网无感切换
- **配对解析与存储（`PairingUri`、`HubRegistry` / `CredentialStore`）**：
  - 解析扫码链接中的可选 `lan` 参数（校验必须为 RFC1918 私有局域网 `http://<private-ip>:<port>`），随同一主机的 `canonicalHubUrl` 一并持久化（新增 `lanUrl: String?` 字段，向后兼容旧配对记录）；
  - 同一主机共用唯一的 `canonicalHubUrl` 作为 `HubGraph` 身份键、凭据键与本地快照目录名（切换局域网/公网**绝不重建快照目录或丢缓存**）。
- **传输路由与竞速择优（`EndpointRouter` in `:core:data`）**：
  - 在 `HubSession` 与 `SseEngine` 底层插入轻量的动态 `activeBaseUrl` 路由层（OkHttp Interceptor 透明改写请求 host/port + `SseEngine` 读当前优选 baseUrl）；
  - 触发时机：App 启动、回前台、或 `AndroidNetworkMonitor` 监听到网络类型变化（Wi-Fi ↔ 蜂窝网络）；
  - 竞速算法：若当前为 Wi-Fi 且存在 `lanUrl`，并行探测 `lanUrl/health`（600ms 超时）与 `primaryUrl/health`；`lanUrl` 可达即切换至局域网直连（记录 RTT），否则秒切 `primaryUrl`；若当前切为蜂窝网络则直接切回 `primaryUrl` 并触发 `SseEngine` 静默重连。
- **Android 网络安全配置（`res/xml/network_security_config.xml`）**：
  - 严格遵守 `RL-7`：默认禁止公网明文 HTTP，通过运行期私有网段校验 + 安全配置仅对私有局域网直连放行 HTTP，公网强制 HTTPS。

### 4.3 Stage 2B：「5h 限流迷你续跑」便携小插件（`feature/chat/composer/CooldownResumePlugin.kt`）
- **底层零新增协议**：直接调用现有 `POST /api/sessions/:id/messages` 传入 `scheduledAt = now + delayMs` 与 `text = prompt`（默认 `"继续"`），由 Windows 底座 Hub 持久化并准时投递，手机离线/杀后台照常触发。
- **限流特征自动识别（纯本地正则，零网络开销）**：
  - 在 `ChatViewModel` 或 `CooldownHintDetector` 中检测最新一条非用户消息/错误提示是否命中限流模式（`rate limit`、`usage limit`、`5[- ]?hour`、`quota exceeded`、`too many requests`、`429`、`限流`、`额度已用完`、`达到上限` 等）；
  - 命中且当前无正在倒计时的预约任务时，在输入栏上方浮出一次轻量 Claude Editorial 微胶囊（可点击打开预约小卡片或点击 `✕` 关闭，按消息 ID 去重不重复弹出）。
- **超轻量小卡片（`CooldownResumeSheet` / Popover）**：
  - 入口：对话左下角 `+` 轻菜单第 5 项「限流续跑」或限流自动微胶囊；
  - 控件：4 枚快捷档位胶囊（`1h 后` / `3h 后` / `5h 后` / `自定义`）+ 单行预填 `继续` 口令框 + 主按钮「设定自动续跑」；
  - 生效状态：输入栏上方显示单行极细倒计时胶囊条（每秒轻量本地刷新剩余时分，如 `4h 58m 后自动发送「继续」`）+ 右侧 `✕ 取消`（调用现有取消排队消息接口立即撤回）。
