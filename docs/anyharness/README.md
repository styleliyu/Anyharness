# AnyHarness 文档中心（README）

- **最近更新**：2026-12-09
- **仓库模式**：纯本地 Git 仓库（`main` 为当前开发主线；**当前活跃规划版本：`v0.16.0`（待新窗口执行）**；**最新已交付归档版本：`v0.15.1`**；`v0.11.0`–`v0.15.1` 及 `v0.10.0` / `v0.9.0` 均已完工发版并归档，`anyharness/v0.4.0` 为 `v0.4.0` 正式封版基线，`archive/v0.3.0-pi` 为旧版完整快照，`base/hapi-upstream` 为上游分叉基线）

> **致开发者与协作 Agent（渐进式披露入口）**  
> 本项目按 **「长期总领文档 + 分版本规格/归档目录」** 组织。  
> **当前活跃规划版本**：**「开始 v0.16.0」** → [versions/v0.16.0/EXECUTION.md](versions/v0.16.0/EXECUTION.md)（全项目架构根治、P0 安全封口、1.5 万行死代码大清仓、五端测试翻绿、巨石拆解与一键交付/验证底座升级，共 Stage 0–6）。  
> **最新已交付并归档版本**：**`v0.15.1`（全端 25 项体验与稳定性审计闭环 · Windows + Android `versionCode = 16` 已发布归档）**。

---

## 1. 长期总领文档（持续有效）

| 层级 | 文档 | 单一职责说明 |
|---|---|---|
| **项目宪章** | [PRODUCT（项目总纲与职责边界）](PRODUCT.md) | 电脑研发主体 + 桌面 Agent GUI 手机化适配定位、Claude Editorial 美学与四端契约 |
| **演进治理** | [ROADMAP（版本矩阵与分支治理）](ROADMAP.md) | `v0.11.0`–`v0.13.0` 新三轮路线、`v0.10.0`–`v0.2.0` 已交付/归档基线、本地 Git 分支/Tag 规范与排除清单 |
| **视觉基准资产** | [灵动岛五态设计稿](design/) | 灵动岛交互状态参考资产（配色与排版以 Claude Editorial 规范为准） |

---

## 2. 当前活跃规划与最新已发布版本（v0.16.0 Active · v0.15.1 / v0.14.0 Read-Only）

| 触发口令 | 版本 | 核心范围 | 权威文档入口 |
|---|---|---|---|
| **「开始 v0.16.0」** *(Active · Planned)* | **v0.16.0（全项目架构根治、安全封口、大清仓与工程底座升级）** | 基于五端 10 万+ 行全栈深度审计（Stage 0–6）：<br>① **Stage 0–1（地基与 P0 安全封口）**：修 `shared` tsc、`bun.lock` 与 `verify-repo.ts`；封堵 Hub RPC 跨命名空间隔离、`reload-config` manager 鉴权、限流器 `X-Forwarded-For` 绕过、SVG XSS、版本单调性、Desktop 明文 token/RL-1 沙箱与 Android SSE RL-7；<br>② **Stage 2A–2D（四端稳态/内存/性能根治）**：Android F1/F2、`SseEngine` 引用计数、关灵动岛不杀保活、Compose 重组风暴与 1440px 预览器；CLI 消灭 `hapi host` `spawn.sync`、修热重载白名单、F3–F5/CDP 并发、`AcpSdkBackend`/Codex/`apiSession`；Hub SQLite v41 删 3 死表、6 处内存泄漏、清 `opencode` 全表扫描；Desktop 修 `.bak` 回滚、`hot-sync --ui`、Tailscale VPN 3 处断链与 `dshBridgeInstaller`；<br>③ **Stage 3–4（1.5 万行清仓、契约单源与全绿测试）**：清退 42 死文件 + 72MB 废资产 + D1/D2/D3 + 8 个已删 Flavor，收敛能力单源与 `modes.json` 黄金样本，清零五端全部失败测试；<br>④ **Stage 5–6（巨石拆解、R8 与一键交付/验证底座）**：拆解 CDP/Sessions/AgyDriver/ChatScreen/Settings、验证 R8、落地 `scripts/deliver-local.ts`、`AGENTS.md` `no-prose` 瘦身与 `.agents/skills/verify-anyharness` 真端到端验活并交付 `v0.16.0`（`versionCode = 17`）。 | [EXECUTION](versions/v0.16.0/EXECUTION.md) · [PRD](versions/v0.16.0/PRD.md) · [DESIGN](versions/v0.16.0/DESIGN.md) |
| **v0.15.1** *(已发布归档)* | **v0.15.1（已发布并归档 · 全端 25 项审计修复闭环）** | 完成 `B01`–`B25` 全链路修复并双端发版交付（`versionCode = 16`）：<br>① **Android 15 零崩与状态机**（`TaskWatchService` 零依赖前景化、`onTimeout`、灵动岛 `autoFollow`、空闲发信零闪烁与队列自愈）；<br>② **AGY CDP 桥接与 3 档权限**（Lexical 草稿隔离还原、多行 `Shift+Enter`、快传附件回滚、发送提交必检、双语 3 档权限与模型双向同步）；<br>③ **Hub 扫描、强删与用量核算**（AGY 归档与 CLI-only 归类自愈、`DELETE ?force=true`、AGY 缓存命中率修正、Codex 额度窗口与 DSH 近 7 日花费）；<br>④ **移动端体验精修**（1440px 输入框上方非阻塞图片预览器、定高防抖电脑目录浏览器、浅色底栏深色状态栏图标与全端暖赤陶统一配色、Diff 返回键与模型面板完全展开） | [AUDIT_AND_FIX_REPORT（已归档）](versions/v0.15.1/AUDIT_AND_FIX_REPORT.md) |
| **「开始 v0.14.0」** *(已发布归档)* | **v0.14.0（已发布并归档 · 全链路稳态加固、干净双向同步与秒级热更新）** | 围绕「事前防错 + 无感自愈 + 秒级更新」完成 5 个 Stage 并双端发版交付（`versionCode = 14`）：<br>① **双通道与发信稳态**（共享探测连接池 + Wi-Fi 下 LAN 自动热升舱、SSE `20s` 心跳、休眠单请求原子唤醒与 `localId` 强幂等、`cloudflared` 绕行代理诊断）；<br>② **三大连接器防呆与远程自救**（AGY 桌面身份不可变锁 + 桌面新建窗口 + 手机端受控远程重挂 `9333` 端口、DSH ACP 抗噪与回合间续接、Codex `INDETERMINATE` `thread/read` 对账、宿主 RPC 假死探针与闲置 Runner 回收）；<br>③ **单一事实源同步与墓碑**（AGY 零双存全量快照 + `transcript.jsonl` 增量监听、剥离 AGY/DSH 系统提示词噪音、`deleted_local_sessions` 墓碑 `v39→v40`、DSH 分片缓存与 `workspace.json` 全窗口补齐）；<br>④ **秒级热更新与 UX 收口**（电脑 `hot-sync` 原子替换回滚、Android 私有局域网/公网同版 `sha256` OTA 与进度条、`update_steps` 步骤卡片、模型胶囊美化、筛选态 `+ 新窗口` 预选、设置页二级折叠） | [EXECUTION（已归档）](versions/v0.14.0/EXECUTION.md) · [PRD（已归档）](versions/v0.14.0/PRD.md) · [DESIGN（已归档）](versions/v0.14.0/DESIGN.md) |

---

## 3. 已归档新三轮演进规划（v0.11.0 → v0.12.0 → v0.13.0 · 已全部完工并统一发版归档）

| 触发口令 | 版本 | 核心范围 | 权威三件套入口 |
|---|---|---|---|
| **「开始 v0.13.0」** *(已发布归档)* | **v0.13.0（已发布并归档 · 通用 Electron CDP、AGY 直连与三轮统一双端发版）** | 抽离通用仅限 `127.0.0.1` 的 **`ElectronCdpTransport` 积木**（默认端口 **`9333`** 避开 `9222`、Electron 宿主严格校验防误连 Chrome、热更新选择器表 + 唯一断言 + 防发错窗口），首批适配 **Antigravity Desktop 2.0** 与底座单实例锁检测一键启动（未来可复用于 Claude Desktop 等），并完成 `v0.11.0`–`v0.13.0` 双端统一出包 | [EXECUTION（已归档）](versions/v0.13.0/EXECUTION.md) · [PRD（已归档）](versions/v0.13.0/PRD.md) · [DESIGN（已归档）](versions/v0.13.0/DESIGN.md) |
| **「开始 v0.12.0」** *(已完工归档)* | **v0.12.0（代码完工并归档 · 打包顺延至 v0.13.0 后）** | 落地轻量 `ConnectorRegistry`（完整 5 维契约 + 16 项能力标志位）+ **通用 ACP 新厂商配置化接入入口**（保留主力原生强协议不降级）；打通 **DSH Desktop（Cordis 插件 · 熔断/单入口防重/更新巡检/救砖）** 与 **Codex Desktop（补 Windows 内置二进制探测 + 共享 `app-server daemon`）** 两条官方协议直连 | [EXECUTION（已归档）](versions/v0.12.0/EXECUTION.md) · [PRD（已归档）](versions/v0.12.0/PRD.md) · [DESIGN（已归档）](versions/v0.12.0/DESIGN.md) |
| **「开始 v0.11.0」** *(已完工归档)* | **v0.11.0（代码完工并归档 · 打包顺延至 v0.13.0 后）** | 清 7 个废弃 CLI Agent、Hub `cursor/`、全链路 FCM/Firebase、12 张废表（v37→v39）；原生存储归位（异步直读 + `LiveStreamBuffer` 零双存）+ 原生 Token/DSH 余额直提；机器级能力快照与休眠预选 + `/api/agent-defaults`；四处多 Agent 多选筛选；合并 `hapi host` 单进程宿主与 `HostSupervisor` | [EXECUTION（已归档）](versions/v0.11.0/EXECUTION.md) · [PRD（已归档）](versions/v0.11.0/PRD.md) · [DESIGN（已归档）](versions/v0.11.0/DESIGN.md) |

---

## 4. 历史三轮演进计划（已全部完工归档）

| 触发口令 | 版本 | 核心范围 | 权威三件套入口 |
|---|---|---|---|
| **「开始第一轮」** | **v0.7.0（已归档）** | 死孤岛清仓、巨石解耦与扁平重构、四端可观测与电脑防休眠、设置纠偏与「自由对话」地基（不出包） | [EXECUTION（已归档）](versions/v0.7.0/EXECUTION.md) · [PRD（已归档）](versions/v0.7.0/PRD.md) · [DESIGN（已归档）](versions/v0.7.0/DESIGN.md) |
| **「开始第二轮」** | **v0.8.0（已归档）** | 原生 CLI 单源能力与 SSE 实时提速、Codex 便携 Diff 与内联 Diff、文件传输原子化与字节进度（不出包） | [EXECUTION（已归档）](versions/v0.8.0/EXECUTION.md) · [PRD（已归档）](versions/v0.8.0/PRD.md) · [DESIGN（已归档）](versions/v0.8.0/DESIGN.md) |
| **「开始第三轮」** | **v0.9.0（已发布并归档）** | 智能按需保活与可配温和提醒、深度检索与单手体验闭环、桌面便利性 + **`v0.5.0`–`v0.9.0` 双端统一发版** | [EXECUTION（已归档）](versions/v0.9.0/EXECUTION.md) · [PRD（已归档）](versions/v0.9.0/PRD.md) · [DESIGN（已归档）](versions/v0.9.0/DESIGN.md) |

---

## 5. 已归档版本文档（按版本隔离，只读参考）

各版本 `PRD.md`、`DESIGN.md`、`EXECUTION.md` 均随对应版本归入只读历史，不回改历史规格与结论：

- **v0.10.0（稳态修复与交互重构 · 前台服务防崩安全模式、Windows 全链路零黑框、休眠切模型与默认设置中心、灵动岛与双端交互降噪重整及双端发版）**：[EXECUTION（已交付）](versions/v0.10.0/EXECUTION.md) · [PRD](versions/v0.10.0/PRD.md) · [DESIGN](versions/v0.10.0/DESIGN.md)
- **v0.9.0（第三轮 · 智能按需保活与零震动分级提醒、跨目录全文检索与单手提效、日常断头路清零、Windows 开发者快捷打开/托盘通知/加密组网放行/OTA 二维码及 `v0.5.0`–`v0.9.0` 双端统一发版）**：[EXECUTION（已归档）](versions/v0.9.0/EXECUTION.md) · [PRD](versions/v0.9.0/PRD.md) · [DESIGN](versions/v0.9.0/DESIGN.md)
- **v0.8.0（第二轮 · 原生 CLI 能力单源驱动与 SSE 实时提速、Codex 便携式 Diff 与内联 Diff、原子化文件传输与 6 目录缓存治理）**：[EXECUTION（已归档）](versions/v0.8.0/EXECUTION.md) · [PRD](versions/v0.8.0/PRD.md) · [DESIGN](versions/v0.8.0/DESIGN.md)

- **v0.7.0（第一轮 · 死孤岛清仓、巨石模块拆解、四端统一可观测与防休眠/唤醒自愈、Manager 本机回环隔离、设置假开关修复与「自由对话」地基）**：[EXECUTION（已归档）](versions/v0.7.0/EXECUTION.md) · [PRD](versions/v0.7.0/PRD.md) · [DESIGN](versions/v0.7.0/DESIGN.md)
- **v0.6.0（去 Web 化架构重整、Windows 五层模块化、Android 减负与 `feature/diff` 独立、多人零配置双通道网络与延迟监测、「5h 限流迷你续跑」小插件）**：[EXECUTION（已归档）](versions/v0.6.0/EXECUTION.md) · [PRD](versions/v0.6.0/PRD.md) · [DESIGN](versions/v0.6.0/DESIGN.md)
- **v0.5.0（桌面 Agent GUI 手机化重构、Windows 电脑应用焕新、Claude Editorial 双端精修与性能热修）**：[EXECUTION（已归档）](versions/v0.5.0/EXECUTION.md) · [PRD](versions/v0.5.0/PRD.md) · [DESIGN](versions/v0.5.0/DESIGN.md)
- **v0.4.0（回归原生多 CLI 闭环、双端 UI 重构与固定域名跨网 · Tag `anyharness/v0.4.0`）**：[EXECUTION（收尾签收）](versions/v0.4.0/EXECUTION.md) · [PRD](versions/v0.4.0/PRD.md) · [DESIGN（含红线 `RL-1`–`RL-9`）](versions/v0.4.0/DESIGN.md)
- **v0.3.0（Pi 链路首次开工与恢复测试版 · Branch `archive/v0.3.0-pi`）**：[PRD](versions/v0.3.0/PRD.md) · [DESIGN](versions/v0.3.0/DESIGN.md) · [EXECUTION](versions/v0.3.0/EXECUTION.md) · [TEST-GUIDE](versions/v0.3.0/TEST-GUIDE.md)
- **v0.2.0（受管 Pi 多模型与多成员探索归档）**：[PRD](versions/v0.2.0/PRD.md) · [DESIGN](versions/v0.2.0/DESIGN.md) · [EXECUTION](versions/v0.2.0/EXECUTION.md) · [BRIDGES](versions/v0.2.0/BRIDGES.md) · [API-CONTRACT](versions/v0.2.0/API-CONTRACT.md) · [MOBILE-UI](versions/v0.2.0/MOBILE-UI.md)
- **首版交付（2026-11-06）**：[PRD](history/2026-11-06-initial-delivery/PRD.md) · [DESIGN](history/2026-11-06-initial-delivery/DESIGN.md) · [EXECUTION](history/2026-11-06-initial-delivery/EXECUTION.md)
