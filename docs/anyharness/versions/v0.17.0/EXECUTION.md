# 双端工作台

## 摘要修复记录

桌面列表不再截断，托盘按请求数提醒。手机运行中排除待处理。阶段验收和交接快照如下。

- `bun test desktop/src/workspace-consistency.test.cjs` 初次退出 1，修复后 `bun run --cwd desktop test` 退出 0。
- 在 android 运行 `./gradlew.bat :app:testDebugUnitTest --tests '*Stage1UxAndSearchTest'`，先退出 1，修复后退出 0。
- 当前局限为全量摘要仍随工作台刷新获取，尚未做超大历史压力测试。

## 桌面阶段交接

基线 `ab2eda4a`。桌面四页、搜索、状态筛选与外观切换已接通。增加 `ANYHARNESS_UI_CAPTURE` 目录选项，开启后显示隔离窗口并保存截图。关闭时保持后台验活。窗口测试用例使用合成会话，服务状态仍来自隔离宿主。

- `bun run --cwd desktop test` 退出 0。旧断言固定色值，现校验原生窗口与渲染页主题背景一致。
- `bun run verify:anyharness --only desktop-workbench-ui` 早期因隐藏窗口连续截图和文件锁退出 1。改用可见窗口截图和有界清理重试后退出 0。

## Stage 1

范围见 [需求](PRD.md#focus)、[设计](DESIGN.md#focus) 和 [技术红线](DESIGN.md#rl-all)。[决策记录](decisions.tsv) 保存取舍和证据。

1. 复现摘要漏计和筛选重叠，记录改版前界面。
2. 统一桌面摘要读取，验收待处理、归档和长列表。
3. 重构桌面四页与目录筛选，在 Electron 检查切页和主题。
4. 重构 Android 主流程，用隔离 Hub 和模拟器验收。
5. 复核差异、链接和本地构建。

### Exit Gate

桌面测试、隔离运行验收、Android 单测与调试构建通过。模拟器实测配对、状态切换和主导航。检查 diff 与本地链接。

### Handoff Snapshot

本机源码与测试构建为 `0.17.0`，Android 版本码为 18。以 `821d6713` 为改版前基线。摘要修复见 `ab2eda4a`，桌面主界面见 `0902ea30`，桌面搜索复核见 `dcd89766`，Android 主流程见 `0b7bb9ce`。

| 验收 | 退出码 | 结果 |
| --- | --- | --- |
| `bun run --cwd desktop test` | 0 | 目录与摘要、完整标题、状态和桌面既有回归通过 |
| `bun test scripts/deliver-local.test.ts` | 0 | 版本和 OTA 文件校验通过 |
| 在 android 运行 `./gradlew.bat :app:assembleDebug :app:testDebugUnitTest` | 0 | 生成调试 APK，断连请求保留和清理边界通过 |
| `bun run verify:anyharness` | 0 | 真实 Hub 鉴权与隔离、SSE 恢复、Electron 筛选、Android 协议与应用测试，含清理 |
| `bun run deliver --dry-run` | 0 | 数字版本一致。此前预检拒绝开发后缀 |
| `bun run desktop:package` | 0 | Windows x64 安装包已生成。解包后运行 `AnyHarness.exe --hidden-test` 退出 0 |

模拟器使用 API 35、只读实例和 adb reverse，连接本次隔离 Hub。通过配对链接重新绑定，使用 CLI 测试会话查看聊天及审批预览。完成状态、Agent 交叉筛选、空结果恢复和目录详情检查。另看过 130% 字号、明暗主题以及 920 像素宽桌面。截图见 [双端对照](SCREENSHOTS.md)。

本机留档位于 `D:/Tools/AnyHarnessAcceptance/ui-refresh/v0.17.0`，含安装包、APK 和 SHA256.txt。打包目录的更新清单、内置 OTA、模拟器安装包与调试 APK 哈希一致。安装程序未签名。APK 构建包含工作区原有 Android 更新提供程序改动，它们不在本轮提交中。重建同一份 APK 时需同时保留这些改动。

未运行安装向导，未切换现有安装或 OTA，未发版、打标签或推送。现有 `D:/Tools/AnyHarnessDesktop/resources/updates/manifest.json` 仍为 0.16.0，版本码 17。未在实体手机验证扫码、跨网连接、真实 Agent 审批执行与升级。模拟器没有接入真实执行器。

## Stage 2 深色模式复核

沿用 [主流程](PRD.md#focus)、[配色](DESIGN.md#focus) 和 [技术红线](DESIGN.md#rl-all)。基线为 `5a814bfa`。

### Exit Gate

核对双端深色工作台和 Android 聊天代码块，保留 [调整前后截图](SCREENSHOTS.md)。检查浅色连接页、原生标题栏、包内更新文件与模拟器安装包。

### Handoff Snapshot

继续使用本地开发版 0.17.0（18）。在 Android 35 模拟器通过 adb reverse 手动配对隔离 Hub，检查 5 个合成窗口、审批预览、亮暗切换与聊天。首次打开配对链接未出现确认卡，本轮没有确认深链流程。未验证真机、OLED 和自定义主题。Windows 隔离 Electron 浅色连接页截图与初稿哈希相同。

- `bun run --cwd desktop test` 退出 0，62 项通过。新增原生与页面标题栏配色一致性检查。
- 在 android 运行 `./gradlew.bat :app:assembleDebug :app:testDebugUnitTest` 退出 0。
- `bun run verify:anyharness` 退出 0，四项场景和清理通过。
- `bun run desktop:package` 和解包后的 `AnyHarness.exe --hidden-test` 均退出 0。内置 OTA、模拟器与调试 APK 的 SHA-256 一致。

本次测试包与校验文件另存于 `D:/Tools/AnyHarnessAcceptance/ui-refresh/dark-review/v0.17.0`。Windows 安装包未签名。沿用工作区原有的 Android 更新提供程序改动，未纳入本次提交。未更新用户安装和在用 OTA，未打标签或推送。
