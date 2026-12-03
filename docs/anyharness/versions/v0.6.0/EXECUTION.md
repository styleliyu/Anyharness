# AnyHarness v0.6.0 分阶段实施与验收标准（EXECUTION）

- **版本号**：`v0.6.0`
- **文档角色**：已归档只读执行记录（Archived · Read-Only）
- **归档状态**：**Stage 0–2 全部完工并归档（Stage 3 全量验证与双端打包按约定顺延至 `v0.7.0` 完工后统一执行）**
- **最近更新**：2026-12-03

> **渐进式披露执行铁律（Agent 必读）**  
> 1. 每次开工仅阅读本文**当前活跃 `Stage` 章节**及前序阶段已填写的「交接快照（Handoff Snapshot）」。  
> 2. 严格按当前阶段标注的 `#anchor` 切片按需读取 [PRD.md](PRD.md) 与 [DESIGN.md](DESIGN.md) 对应小节（**每阶段必含 [DESIGN.md#rl-all](DESIGN.md#rl-all)**），禁止预加载未开启阶段或历史归档版本规格。  
> 3. 完成当前阶段全部交付物并通过 `Stage Exit Gate` 校验后，在对应「阶段交接快照」区写入关键契约与验证结果，再推进至下一阶段。

---

## 0. 阶段总览面板

| 阶段 | 阶段名称 | 核心交付目标 | 状态 |
|---|---|---|---|
| **Stage 0** | 仓库去 Web 化、Windows 基础架构模块化与 Android 精准减负 | 彻底移除 `web/`（保留 `shared/fixtures/`）；将 `desktop/src/` 拆为 `runtime/`、`network/`、`health/`、`services/`、`main/`、`ui/` 并清零死 IPC；Android 清退云端 `Scratchlist` 与老版 `SessionListScreen`，拆分 `ProjectHome.kt` 并独立 `feature/diff/` | **Done** |
| **Stage 1** | Windows 多人零配置网络接入层与整体健康延迟监测 | 落地 `LanIngress`（自动局域网直连）+ `RelayIngress`（内置中继默认双通道）+ `TunnelIngress`（`cloudflared` 托管自愈可选）+ `CustomOriginIngress`；生成双地址配对二维码；`HealthMonitor` 聚合双通道 RTT 延迟分级与五维自检并在桌面 UI 呈现 | **Done** |
| **Stage 2** | Android 双地址自动竞速无感切网与「5h 限流迷你续跑」小插件 | 扫码保存 `primaryUrl + lanUrl`、Wi-Fi/5G 自动竞速择优与无感切网（共用缓存身份）；落地左下角 `+` 菜单「限流续跑」入口、限流报错自动浮出微胶囊、超轻预约小卡片（`1h/3h/5h/自定义` + 默认口令 `继续`）与输入栏倒计时取消条 | **Done** |
| **Stage 3** | 全量验证、双端统一打包部署、快捷方式同步与本地提交 | 跑通全仓类型检查、单测、Electron 冒烟与 Android Lint；统一构建 Windows 安装包（含 `v0.5.0` 末期性能热修 + `v0.6.0` 全量改动）与 Android APK；同步 `D:\Tools\AnyHarnessDesktop` 与桌面快捷方式、清理中间副产物并本地提交 | **Deferred（延后至下轮完工后统一构建）** |

---

<a id="stage-0"></a>
## Stage 0 · 仓库去 Web 化、Windows 基础架构模块化与 Android 精准减负

### 0.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all)（技术刚性红线 `RL-1`–`RL-7`）
- [PRD.md#vision-scope](PRD.md#vision-scope) · [PRD.md#fr-0](PRD.md#fr-0)
- [DESIGN.md#arch-foundation](DESIGN.md#arch-foundation) · [DESIGN.md#arch-desktop-net](DESIGN.md#arch-desktop-net) · [DESIGN.md#arch-android-slim](DESIGN.md#arch-android-slim)

### 0.2 核心交付清单
1. **彻底移除 `web/` 与无网页构建链**：
   - 删除 `web/` 目录；更新根 `package.json`、`desktop/scripts/prepare.ts`、`hub/src/web/server.ts`，使 `hapi.exe` 脱离 `web/dist` 独立编译运行；
   - 保持 `shared/fixtures/**` 完整，验证 `cli`/`hub`/`shared` 类型检查与核心测试通过。
2. **Windows 底座（`desktop/src/`）五层模块化重整**：
   - 拆分 `runtime/`（`process-runner`、`hub-supervisor`、`runner-supervisor`、`hub-client`）、`network/`（`ingress-manager`、`relay-ingress`、`custom-origin-ingress` 与 `lan-ingress`/`tunnel-ingress` 骨架）、`health/`（`endpoint-probe`、`dsh-env-check`、`health-monitor`）、`services/`（`discovery`、`projects`、`workspace-service`）、`main/`（`main`、`tray`、`ipc`、`preload`）及 `ui/`（`store.js` + `pages/{connect,workspaces,agents,settings}.js` + `renderer.js`）；
   - 通过 `anyharness://` 协议安全加载 ES Modules，删除全部废弃旧项目/Pi IPC；保持 `controller.cjs` 外部契约与 `config.test.cjs` 18+ 测试全绿。
3. **Android 端精准减负与留口**：
   - 移除云端 `Scratchlist` 草稿夹（Store、死参数与文案），保留并验证 `DataStoreChatDrafts` 每窗口输入不清空；
   - 移除老版 `SessionListScreen.kt` 及 `HomeScreen.kt` 死分支；保留底层 `scheduledAt` 与 `feature/taskwatch/` 灵动岛；
   - 将 `ProjectHome.kt` 拆为 `WorkbenchTab.kt`、`DirectoriesTab.kt`、`QuickNewWindowSheet.kt`、`HomeSessionComponents.kt`；
   - 从 `ChatScreen.kt` 剥离变更逻辑独立建立 `feature/diff/` 模块。

### 0.3 Stage 0 Exit Gate（退出门禁）
- [x] `web/` 移除完毕，根目录仅保留核心模块，`shared/fixtures/**` 完整无缺（112 份样本）。
- [x] `desktop/src/` 完成五层模块化且废弃 IPC 清零；`bun test desktop/src/config.test.cjs`（18/18）与 Electron `--hidden-test` 全部通过。
- [x] `cli` / `hub` / `shared` 类型检查与核心测试通过。
- [x] Android `:core:protocol:test`、`:core:data:testDebugUnitTest`、`:app:testDebugUnitTest`（核心 feature 套件）全部通过。

### 0.4 Stage 0 交接快照（Handoff Snapshot）
- **状态**：**Done（2026-12-03）**
- **关键变更**：
  - 删除 `web/` 及 `hub/scripts/generate-embedded-web-assets.ts`、`hub/src/web/embeddedAssets*`、`cli/scripts/write-embedded-assets-stub.ts`；`hub/src/web/server.ts` 根路径 `/` 返回无网页状态页；`desktop/scripts/prepare.ts` 直编纯后端 `hapi.exe`。
  - `desktop/src/` 拆分为 `runtime/`、`network/`、`health/`、`services/`、`main/`、`ui/`（`anyharness://workbench/` 原生 ES Modules），清零 8 个废弃旧 IPC，移除示例中的个人域名（RL-7）。
  - Android 彻底移除云端 `Scratchlist`（保留每窗口本地 `DataStoreChatDrafts`）与老版 `SessionListScreen.kt`，拆解 `ProjectHome.kt` 为 `WorkbenchTab.kt`、`DirectoriesTab.kt`、`HomeSessionComponents.kt` + 既有 `QuickNewWindowSheet.kt`，独立建立 `feature/diff/{SessionDiffModels,SessionDiffPanel}.kt`。

---

<a id="stage-1"></a>
## Stage 1 · Windows 多人零配置网络接入层与整体健康延迟监测

### 1.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all)
- [PRD.md#fr-1](PRD.md#fr-1)
- [DESIGN.md#arch-desktop-net](DESIGN.md#arch-desktop-net)
- 前序基线：`Stage 0 交接快照`

### 1.2 核心交付清单
1. **`LanIngress` 与 Hub 局域网监听**：自动识别本机有效私有 IPv4 物理网卡地址（排除虚拟/环回网卡），在 `lanEnabled` 开启时让 Hub 监听 `0.0.0.0:<port>` 并产出 `http://<lanIp>:<port>`。
2. **`TunnelIngress`（`cloudflared` 托管自愈）**：在 `desktop/src/network/tunnel-ingress.cjs` 中实现零域名 Quick Tunnel 与 Token 命名隧道托管、指数退避崩溃自愈及严格日志脱敏（`RL-2`）。
3. **双地址配对二维码**：`pairing` IPC 生成 `hapicompanion://bind?hub=<public>&lan=<lanUrl>&code=<token>`（支持纯局域网无公网兜底）。
4. **`HealthMonitor` 与桌面 UI 升级**：统一采集并评级 `lan` + `public` 双通道 RTT 延迟（`excellent` / `good` / `degraded` / `offline`），在 `01 · 连接与设备` 与 `03 · Agent 环境` 同源展示，在 `04 · 设置` 提供接入模式切换（自动双通道 / `cloudflared` / 自定义域名）与局域网直连开关。

### 1.3 Stage 1 Exit Gate（退出门禁）
- [x] `LanIngress` 准确识别本机局域网 IPv4 并排除虚拟网卡；默认开箱零配置生成含双地址的配对二维码。
- [x] `TunnelIngress` 通过 mock 进程单测验证 Quick Tunnel URL 提取、Token 脱敏与崩溃指数退避自愈。
- [x] `HealthMonitor` 输出统一 RTT 延迟分级与五维健康报告；`desktop` 全部 23 项单测全绿（`config.test.cjs` 18 + `network.test.cjs` 5）。

### 1.4 Stage 1 交接快照（Handoff Snapshot）
- **状态**：**Done（2026-12-03）**
- **关键变更**：
  - `config.cjs` 新增 `lanEnabled`（默认 `true`，Hub 绑定 `HAPI_LISTEN_HOST=0.0.0.0`）、`ingressMode`（`'auto' | 'cloudflared' | 'custom'`）、`cloudflaredBin`、`cloudflaredToken`。
  - `LanIngress` 排除 WSL/Hyper-V/Docker/VMware/Tailscale/Loopback 虚拟网卡并优先选出物理 Wi-Fi/以太网私有 IPv4；`TunnelIngress` 实现 Quick Tunnel URL 提取、Token 仅走 `TUNNEL_TOKEN` 环境变量脱敏（RL-2）与 `2s→5s→15s→30s` 崩溃指数退避自愈；`IngressManager` 产出 `hapicompanion://bind?hub=<public>&lan=<lan>&code=<token>` 并支持纯局域网兜底。
  - `HealthMonitor` 实现双通道并发探测与 4 级 RTT 延迟评级（`<80ms` 极速 / `80–250ms` 流畅 / `>250ms` 拥塞 / 离线），在 `01 · 连接与设备`、`03 · Agent 环境`、`04 · 设置` 同源呈现。

---

<a id="stage-2"></a>
## Stage 2 · Android 双地址自动竞速无感切网与「5h 限流迷你续跑」小插件

### 2.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all)
- [PRD.md#fr-1](PRD.md#fr-1) · [PRD.md#fr-2](PRD.md#fr-2)
- [DESIGN.md#arch-android-slim](DESIGN.md#arch-android-slim)
- 前序基线：`Stage 0 交接快照` · `Stage 1 交接快照`

### 2.2 核心交付清单
1. **双地址配对与自动竞速无感切网**：
   - `PairingUri` & `HubRegistry` 解析并保存 `lanUrl`（严格校Private IPv4，遵循 `RL-7`）与 `primaryUrl`；
   - 实现 `EndpointRouter` 挂接 `HubSession` 与 `SseEngine`：Wi-Fi 下 600ms 竞速优先走局域网直连，切 4G/5G 或局域网不通时无感切公网中继/隧道并自动恢复 SSE，复用同一本地快照目录不丢缓存；
   - 补齐 `network_security_config.xml` 仅对私有局域网段放行 HTTP，公网强制 HTTPS。
2. **「5h 限流迷你续跑」便携小插件**：
   - 在对话输入框左下角 `+` 轻菜单新增第 5 项「限流续跑」（线性计时图标）；
   - 实现本地限流特征识别器，在最新回复/报错命中限流时自动在输入栏上方浮出一次快捷微胶囊（可关闭不重复打扰）；
   - 实现超轻预约小卡片（`1h 后` / `3h 后` / `5h 后` / `自定义` + 默认预填可改口令 `继续`），提交复用底层 Hub `scheduledAt`；
   - 实现输入栏上方极细倒计时胶囊条（实时显示剩余时间 + 一键 `✕ 取消` 撤回定时发送）。

### 2.3 Stage 2 Exit Gate（退出门禁）
- [x] 单测覆盖双地址解析、公网明文拒绝（`RL-7`）、局域网竞速择优与断网自动回落公网（`EndpointRouterTest` 全绿）。
- [x] 单测覆盖限流文本识别、预约 `scheduledAt` 发送（不干扰当前草稿）与倒计时格式（`CooldownResumePluginTest` + `ChatViewModelInteractionTest` 全绿）。
- [x] Android `:core:protocol:test`、`:core:data:testDebugUnitTest`、`:app:testDebugUnitTest`（`pairing` + `chat` + `home` + `files` + `taskwatch`）全绿（全量构建与 Lint 按用户指令延后至下轮一并执行）。

### 2.4 Stage 2 交接快照（Handoff Snapshot）
- **状态**：**Done（2026-12-03）**
- **关键变更**：
  - `BindLink`、`HubUrls`、`HubCredentials`、`HubRegistry`、`PairingViewModel` 支持双地址配对 `hapicompanion://bind?hub=<public>&lan=<lan>&code=<token>` 及纯局域网兜底，并严格拒绝一切公网明文 HTTP（RL-7）。
  - 新增 `EndpointRouter`（600ms Wi-Fi 并行竞速、蜂窝网秒回公网、OkHttp 透明重写保持 canonical `hubUrl` 与 `snapshotDir` 不变、`CleartextLanOnlyInterceptor` 运行期拦截公网明文）并挂接 `HubSession`、`SseEngine`（`switchEndpoint()` 无感重连保留游标）、`AndroidNetworkMonitor`（识别 `TRANSPORT_WIFI`）与 `network_security_config.xml`。
  - 新增 `CooldownResumePlugin.kt`（本地零网络 `CooldownHintDetector`、左下角 `+` 菜单第 5 项「限流续跑」、限流自动浮出微胶囊、紧凑圆角预设小卡片 `1h/3h/5h/自定义` + 默认口令 `继续`、输入栏极细倒计时一键取消条）与 `ChatViewModel.scheduleCooldownResume`（复用 Hub `scheduledAt`，不清空用户未发送草稿）。

---

<a id="stage-3"></a>
## Stage 3 · 全量验证、双端统一打包部署、快捷方式同步与本地提交

### 3.1 必读切片索引（仅加载以下片段）
- [DESIGN.md#rl-all](DESIGN.md#rl-all)
- 前序基线：`Stage 0`–`Stage 2` 全部交接快照

### 3.2 核心交付清单
1. 同步版本号至 `v0.6.0`（`desktop/package.json`、`android/app/build.gradle.kts` `versionName = "0.6.0"`, `versionCode = 6`）。
2. 全仓验证：`cli` / `hub` / `shared` / `desktop` 类型检查与测试 + Android 全套单测、Debug APK 构建与 Lint + Electron 隐藏启动冒烟。
3. 打包部署（遵循 `AGENTS.md` Post-Round Delivery Routine）：构建 Android APK 与 Windows NSIS 安装包，同步新桌面端至 `D:\Tools\AnyHarnessDesktop` 并更新桌面快捷方式 `C:\Users\11476\Desktop\AnyHarness.lnk`，清理 `.runtime` / `.blockmap` / 临时构建产物，本地提交干净历史并在回复中贴出可点击 APK 路径。

### 3.3 Stage 3 Exit Gate（退出门禁）
- [ ] 全仓自动化验证与红线 `RL-1`–`RL-7` 全部通过。
- [ ] Windows 桌面端（已部署至 `D:\Tools\AnyHarnessDesktop` 且快捷方式更新）与 Android `app-debug.apk` 同步产出。
- [ ] 本地 Git 提交干净（无未跟踪构建垃圾，不推远端）。

### 3.4 Stage 3 交接快照（Handoff Snapshot）
- **状态**：Pending
