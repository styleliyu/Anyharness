# AnyHarness

**AnyHarness** 是一套「电脑研发主体 + 现代桌面 Agent GUI 手机化适配」双端工作台系统（基于 HAPI 底层同步引擎演进）：
- **Windows 电脑底座**（[desktop/](desktop/README.md)）：Electron 五层模块化托盘底座（`runtime/`、`network/`、`health/`、`services/`、`main/`、`ui/`），托管本地 Hub 与 Runner，自动发现本机 `Antigravity (agy)` / `Codex` / `DeepSeek Harness (dsh)` 与工作目录，默认开箱提供「同 Wi-Fi 局域网直连 + 离网内置中继」双通道（支持 `cloudflared` 托管自愈隧道与自定义固定 HTTPS 域名）以及统一 RTT 延迟分级健康监测。
- **Android 原生客户端**（[android/](android/README.md)）：基于 Kotlin + Jetpack Compose 打造，采用 Claude Editorial 视觉体系，提供工作台/工作目录三栏导航、双地址自动竞速无感切网、每窗口本地输入保留、「5h 限流迷你续跑」便携小插件、独立 `feature/diff/` 改动面板以及五态炭墨毛玻璃灵动岛。

## 项目文档导航

- **项目宪章与职责边界**：[docs/anyharness/PRODUCT.md](docs/anyharness/PRODUCT.md)
- **版本路线与治理规则**：[docs/anyharness/ROADMAP.md](docs/anyharness/ROADMAP.md)
- **文档总索引**：[docs/anyharness/README.md](docs/anyharness/README.md)
- **最新本地交付版本 `v0.16.0`**：[EXECUTION.md](docs/anyharness/versions/v0.16.0/EXECUTION.md) · [PRD.md](docs/anyharness/versions/v0.16.0/PRD.md) · [DESIGN.md](docs/anyharness/versions/v0.16.0/DESIGN.md)

## 仓库目录结构

| 目录 | 说明 |
|---|---|
| `android/` | Android 原生客户端（Kotlin + Jetpack Compose + Gradle） |
| `desktop/` | Windows 桌面控制底座（Electron 五层模块化架构） |
| `cli/` | 多 CLI 适配层与 Runner（打包为单文件 `hapi.exe`） |
| `hub/` | 本地无网页 Hub 服务端（REST + SSE + Socket.IO + SQLite） |
| `shared/` | 共享协议 Schema（`@hapi/protocol`）与 Android 协议一致性静态样本 `fixtures/` |
| `docs/anyharness/` | 产品宪章、路线图及各版本 `PRD` / `DESIGN` / `EXECUTION` 文档 |

## 常用开发命令

在仓库根目录运行 `bun run deliver` 完成本地双端交付。运行 `bun run verify:anyharness` 检查隔离 Hub、Electron 和 Android 协议。

```powershell
# 桌面端单元测试（配置、工作区、双通道网络与健康监测）
bun test desktop/src/config.test.cjs desktop/src/network.test.cjs

# Android 核心测试
cd android
.\gradlew.bat :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest --tests "app.hapi.companion.feature.chat.*"

# 构建双端（Windows 底座 + Android Debug APK）
cd android; .\gradlew.bat :app:assembleDebug
cd ..\desktop; bun scripts/prepare.ts; node scripts/package.cjs
```

## 开源致谢

底层协议与本地会话同步框架基于 [HAPI](LICENSE)（AGPL-3.0）演进。
