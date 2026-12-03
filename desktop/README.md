# AnyHarness Windows 电脑底座

AnyHarness Windows 电脑底座基于 Electron 构建，常驻系统托盘负责托管本机无网页 Hub 与 Runner、自动发现本机主力 CLI（`Antigravity (agy)` / `Codex` / `DeepSeek Harness (dsh)`）与工作目录、提供多人零配置双通道网络接入，以及统一 RTT 延迟分级健康监测。

## 五层模块化架构（`desktop/src/`）

| 目录 / 文件 | 职责 |
|---|---|
| `config.cjs` | 配置校验与安全子进程环境构造（含 `lanEnabled`、`ingressMode`、`cloudflaredBin`、`cloudflaredToken`） |
| `controller.cjs` | 轻量协调入口：聚合各层生命周期、Runner 热重载与统一状态快照 |
| `runtime/` | 子进程托管层：`process-runner`（脱敏日志/优雅退出）、`hub-supervisor`、`runner-supervisor`、`hub-client` |
| `network/` | 可插拔网络接入层：`lan-ingress`（物理网卡 RFC1918 IPv4 识别）、`relay-ingress`（内置 `tunwg`）、`tunnel-ingress`（`cloudflared` Quick/Token 托管自愈）、`custom-origin-ingress`、`ingress-manager`（双地址配对二维码） |
| `health/` | 整体健康与延迟监测层：`endpoint-probe`（RTT 毫秒采集与四级评级）、`dsh-env-check`（RL-2 零读凭据）、`health-monitor` |
| `services/` | 本机发现与工作区层：`discovery`（异步非阻塞 CLI 探测 + TTL 缓存）、`projects`、`workspace-service`（RL-1 路径沙箱） |
| `main/` | Electron 壳层：`main.cjs`（Claude 原生标题栏 + `anyharness://workbench/` ES Modules 协议）、`tray.cjs`、`ipc.cjs`、`preload.cjs` |
| `ui/` | Claude Editorial 四板块视图（`store.js`、`renderer.js`、`pages/{connect,workspaces,agents,settings}.js`） |

## 常用开发与验证命令

```powershell
# 运行桌面端单元测试（配置、热重载、沙箱、网络适配与健康监测）
bun test desktop/src/config.test.cjs desktop/src/network.test.cjs

# 开发启动 / 无窗口冒烟
bun run desktop:dev
node desktop/scripts/dev.cjs --hidden-test

# 打包 Windows 安装包（需先准备无网页 hapi.exe）
cd desktop
bun scripts/prepare.ts
node scripts/package.cjs
```

## 数据与安全边界

- 默认数据目录：`%APPDATA%\AnyHarness\workbench`（`desktop.json`、`connection.json`、`hub/`）。
- 仅在 `lanEnabled` 开启时让 Hub 绑定 `0.0.0.0:<port>`（所有业务接口均受 Bearer JWT 与命名空间隔离保护）。
- 严守 `RL-2`：绝不复制或向日志/界面输出任何 API Key、JWT、一次性配对码或 Cloudflare Tunnel Token。
- 详细演进规格请从 [docs/anyharness/README.md](../docs/anyharness/README.md) 与 [docs/anyharness/ROADMAP.md](../docs/anyharness/ROADMAP.md) 进入。
