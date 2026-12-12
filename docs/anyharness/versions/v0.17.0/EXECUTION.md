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

进行中。
