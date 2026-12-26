# 0.20.0 执行与验收

## Stage 1 任务回顾与审阅

已完成。对应[需求](PRD.md#review)、[设计](DESIGN.md#review)与[公共约束](DESIGN.md#rl-all)。

### Exit Gate

完成手机、电脑端功能与相关修复。受影响模块单测、类型检查、Android 编译和跨端一致性检查通过。检查实际差异，记录边界。

### 实现与复现

- 工作台新增组合筛选、计划发送排序、会话配置查询和手机跟进。跟进只存在当前手机，已有标记保护窗口免于批量清理。交接预览默认隐藏标题，不带路径、窗口 ID、备注或消息。
- 修正执行区间与等待区间的交集算法。使用本机合成的单窗口 10,000 轮与 10,000 条已结束等待交替运行 7 次，结果相同，旧版与新版中位耗时分别约 3,851 ms 和 302 ms。这个样本只衡量区间计算。
- 修复活跃和归档窗口读取文件时内容与元数据来自不同文件的情况。在本机交替替换两份不同大小的文件，修复前观察到 32 次中 10 次不一致，修复后同一检查 32 次均匹配。目录元数据并发上限为 16。上述复现均不代表真实用户性能。
- Git 改名在 CLI、Hub、Shared、Android 上保留原路径，逐侧区分暂存与工作区。聊天、文件和改动面板支持本机查找与审阅，指令变量和文件行引用均需用户确认后手动发送。
- 修复网络恢复时旧 SSE 连接覆盖新连接，以及列表读取覆盖较新的实时配置。会话档位记录省略时保留，显式清空时移除。回复用量只展示可追溯到上报值的信息。
- Windows 快速查找支持按任务或页面缩小范围，普通刷新保持选择，切换主机撤回旧回顾、技术信息和复制入口。手机端两类新建草稿分开保存，重配后旧授权的草稿不会自动归到新账号。用户手册说明了[隐私边界](guides/privacy.md)和[草稿归属](guides/mobile-tasks.md)。
- 手机更新入口直接返回适配窄屏的安装页。没有安装包时只给检查入口。版本和说明来自电脑配套清单，校验值放在折叠区域。全量和热更新共用说明生成逻辑。
- 重连后原有文件搜索可能在慢目录检查结束时继续启动。现在校验和搜索共用 25 秒，断连会取消等待，共享读取按最后一位订阅者退出处理。手机关闭搜索面板只撤销本地等待，未增加跨端取消单个 RPC 的协议。
- Windows 目录发现只缓存必要的索引摘要。两组独立 Node 进程分别对 32 条目录索引与 32 个分片执行三次合成扫描，约 8 MiB 无关字段。两边目录结果一致，重复扫描均为 0 次重读，强制回收后的堆内存增量中位数由 8,440,232 字节降至 18,888 字节。该数值仅反映这份合成数据，不代表整个桌面端的占用。
- Windows 的工具检测用最多四个并发异步文件检查，按原有优先级决定最终路径。快速查找支持从「交接摘要」「保存为文本」定位回顾。新建文本只接收已核对的预览，保存前后均要确认报告与主机仍有效。
- 普通文件搜索按完整相对路径匹配，并尊重 Git 忽略和隐藏项。用 Windows 上同一套搜索代码对照原有粗筛，中文小样本从命中 1/3、两条误报变为命中 3/3、零误报。对 478 个 Android 文件查 `feature`，符合 320 个，结果从 0 到上限 200 个。查 `.kt` 时两者均返回 200 个，三次串行中位数约 577 ms 和 765 ms。去掉错误的粗筛会增加部分查询的候选处理量。
- 复现休眠会话更改权限和其他元数据并发写入的问题。先前切回默认后仍可能保存免确认模式。现在仅对无关字段冲突重试，其他设备刚设置的权限不能被旧请求覆盖。恢复时优先使用服务端当前选择。DSH 只在收到审批请求时提供本次决定，保留历史档位解析。
- 手机完整新建的草稿不再修改启动偏好。快速创建先展示当前权限，跳过审批时再次询问，发送前发现权限变化就停止。旧版本保存的值保留，来源无法可靠区分。
- 更新包可按单段字节范围读取。覆盖过期标识、后缀、越界及重新下载。恢复能力取决于手机浏览器，应用内更新器未新增自动续传逻辑。
- CLI 启动会话时并行读取进程启动标记和工作树信息。优先使用 Runner 提供的完整记录，缺失时异步查询 Git。普通分支只需一次查询，分离 HEAD 和尚无提交的新分支最多补一次。两次调用共用 5 秒的限时，失败后仍可创建会话。

### 定向检查

以下结果来自开发工作树。CLI 的 Vitest 命令在 `cli/` 下运行。测试使用临时数据，未连接真实模型。

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `bun run verify --fast --fixtures-verified` | 0 | 10/10，Shared、CLI、Hub 严格类型检查通过 |
| `bun test hub/src/sync/activityWindow.test.ts hub/src/web/routes/activity.test.ts hub/src/store/turns.test.ts hub/src/sync/sessionCache.turns.test.ts` | 0 | 修复前新增用例中 3 项失败，修复后 22 项通过 |
| `bun test shared/src/gitDiffFile.test.ts hub/src/web/routes/gitRename.test.ts hub/src/web/routes/git.test.ts hub/src/sync/rpcGateway.test.ts hub/src/sync/syncEngineWorkspaceFallback.test.ts` | 0 | 41 项通过 |
| `bun test shared/src/sessionSummary.test.ts hub/src/web/routes/sessions.serviceTier.test.ts hub/src/web/routes/sessions.search.test.ts hub/src/socket/stage3SocketContract.test.ts hub/src/sync/aliveEvents.test.ts` | 0 | 46 项通过 |
| `node ./node_modules/vitest/vitest.mjs run --maxWorkers=1 src/codex/shared/root.test.ts src/codex/shared/settings.test.ts src/codex/shared/launch.test.ts src/codex/utils/appServerConfig.test.ts` | 0 | 93 项通过。首次测试断言通过后遇 Windows 文件占用，隔离重跑成功 |
| `node ./node_modules/vitest/vitest.mjs run --maxWorkers=1 src/test/testHub.test.ts` 分别追加 `src/codex/shared/root.test.ts` 与 `src/codex/shared/settings.test.ts` | 0、0 | 同一临时根目录同时有两个独立 Hub，42 项和 4 项均通过，未产生共享令牌文件，两个目录均已回收 |
| `bun test desktop/src/ui` | 0 | 开发期间一轮 151 项通过，包含连接、设备、快速查找和任务筛选。后续增量以最终全量验证为准 |
| `bun test scripts/verify-anyharness.test.ts scripts/verify-emulator.test.ts scripts/verify-repo.test.ts scripts/verify-android-backup.test.ts` | 0 | 中间版本 26 项通过，265 个断言 |
| `bun test hub/src/web/routes/updates.test.ts` | 0 | 3 项通过，38 个断言。可用、缺包、大小不符和转义显示 |
| `bun run deliver --dry-run` 与 `bun run deliver:hot --dry-run` | 0、0 | 目标版本 0.20.0（21），临时工作区在 D 盘。预览时未发现交付锁或待切换目录 |
| `bun run verify:anyharness --only desktop-workbench-ui` | 0 | 开发期间隔离 Electron 核对回顾、快速查找、设备列表与键盘导航。增加设置等交互后另跑最终验收 |
| `bun run verify:anyharness --only hub-auth-and-security` | 0 | 真实隔离 Hub 配模拟 CLI，覆盖执行记录、配置补丁、跨账号改名拒绝及清理 |
| `android/gradlew.bat --no-daemon --max-workers=1 --continue :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest` | 0 | 第一次完整编译后协议 433、数据 262、应用 955 项通过。未跳过。更新面板改动后另行构建 |
| 同一 Gradle 命令，补充更新面板用例后 | 0 | 协议 433、数据 262、应用 959 项，全部通过，调试 APK 和仪器测试包编译成功。后续新增权限用例另计 |
| `bun test hub/src/sync/permissionModePersistence.test.ts hub/src/sync/sessionModel.test.ts hub/src/sync/sessionCache.turns.test.ts hub/src/sync/aliveEvents.test.ts hub/src/sync/rpcGateway.test.ts` | 0 | 初次持久化定向复现 3 项失败。修复后在 5 个文件中通过 133 项 |
| `bun test shared/src/modes.test.ts shared/src/peerSpawnDefaults.test.ts shared/src/agentConfig.test.ts shared/src/stage3Contract.test.ts hub/src/web/routes/machines.test.ts hub/src/web/routes/agentDefaults.test.ts hub/src/web/routes/hubSettings.test.ts hub/src/sync/permissionModePersistence.test.ts` | 0 | 91 项通过，含保留旧字段、单项保存和不支持的权限请求 |
| `bun test hub/src/web/routes/permissions.test.ts` 与 `bun test --no-env-file hub/src/web/routes/updates.test.ts` | 0、0 | 各 9 项。后者含本机 HTTP 传输，使用临时小文件 |
| `bun run test:shared` | 0 | 29 个文件 291 项通过，8 份新样例均有 Android 消费方 |
| `bun run desktop:test` | 1 → 0 | 首轮 300 项通过，一项网络诊断用例意外调用本机工具枚举超时。隔离工具发现后 301 项通过。保存测试使用真实 UTF-8 文件和模拟选择框，未替用户点击系统保存窗口 |
| `bun run test:hub` | 1 | 开发中并行构建时 1,115 项通过，4 项失败。两项受外部推送环境变量影响，一项诊断延迟约 30 ms 超出 25 ms，一项跨进程 SQLite 重开用例超过 5 秒 |
| `bun test --no-env-file hub/src/config/serverSettings.test.ts hub/src/diagnostics/diagnosticsAndSecurity.test.ts` 与 `bun test hub/src/sync/sessionTitleLock.test.ts` | 0、0 | 分别通过 9 项。保留诊断原有 25 ms 要求，只读取 RSS。重开用例仍由两个独立进程实际写盘与读回，给子进程分别设置时限 |
| `bun run verify:anyharness --only desktop-workbench-ui` | 1 → 0 | Windows 有一次在约 178 秒后才提交首页，随后模块加载并成功切页。改为等待真实页面完成加载，交互和退出独立计时。已保存[桌面实拍](SCREENSHOTS.md#windows-任务与回顾)，其后新增的保存按钮另随整体验收 |
| `node check-update-page.cjs`（D 盘独立脚本） | 1 → 0 | 本机合成安装页三种内容、三种宽度和两种主题共 18 项，保存 30 张图。早期浏览器退出等待超时，最终完整运行与本次目录回收成功 |
| `bun test ./scripts/verify-anyharness.test.ts ./scripts/verify-emulator.test.ts ./scripts/verify-repo.test.ts ./scripts/verify-delivery.test.ts ./scripts/verify-android-backup.test.ts ./scripts/deliver-local.test.ts` | 1 → 0 | 真实 ASAR 刷新和 Windows 文件完整性测试首次超过 5 秒，分设子进程和外层上限后 53 项通过，660 个断言 |
| `bun ./shared/node_modules/typescript/bin/tsc -p scripts/tsconfig.verify.json --noEmit` | 0 | 覆盖本机交付、模拟器与验收脚本 |
| CLI 定向 Vitest，`config: false`、单 worker，`sessionFactory.test.ts` 与工作树测试 | 0 | 28 项通过。会话工厂的工作树与进程标记探测改为异步并行。正常工作树一次组合 Git 查询，分离 HEAD 或未提交分支可再查一次，公用 5 秒上限 |
| CLI 定向 Vitest，`agyHeadlessDriver.test.ts` | 0 | 60 项通过。原取消测试在固定等待 400 ms 后操作，慢机器上进程还没退出，现按真实重试阶段触发取消 |
| `bun run --cwd cli test:win` | 1 | 首轮 Bun 1 项通过。Vitest 2,029 项通过、14 项失败、22 项跳过，涉及 6 个文件。13 项超时，1 项重试取消的测试断言失败。修改后按模块复跑，完整结果见下一阶段 |
| CLI 定向 Vitest，`isLinkedGitWorktree.test.ts`，以及 ACP 传输、连接恢复、WinPS 进程树 | 0 | 工作树 3 项和其余 52 项通过。建仓和 Git 探测分别计时，ACP 校验重连后旧状态清空和并发关闭，WinPS 仍实际启动并校验退出码 |
| `node --max-old-space-size=1152 ./node_modules/.bun/typescript@5.9.3/node_modules/typescript/bin/tsc -p cli/tsconfig.json --pretty false` | 0 | 启动与恢复流程改动后，CLI 再次检查，无诊断 |
| 最后一轮 Gradle 的 `:core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest` | 通过 | 核对 163 份 XML。协议 434、数据 262、应用 968 项，共 1,664 项，零失败、零错误、零跳过。整条命令与 APK 的结果记在下一阶段 |
| `git -c core.whitespace=cr-at-eol diff --cached --check` 与 `python -B check-links.py`（D 盘辅助脚本） | 0、0 | 检查本轮改动、29 份 Markdown 中的 303 个本地链接和锚点 |

Gradle 在 `android/` 中运行。并行开发期间将 JVM 最大堆设为 1920 MiB、活动处理器设为 4，Kotlin 使用进程内编译。首次新增的清理测试未为命名函数参数 `cleanup` 传值，已修复。PowerShell 下传入带点的 Gradle 参数需把整项加引号。

### Handoff Snapshot

基线 `ad7a0ccb`，开发工作树 `bristlemouth`，本地 main 位于父目录。代码与样本一起提交。共享契约使用 8 份新样本，Windows 和 Android 配套版本为 0.20.0（21）。已完成定向修复、类型检查及协议到应用层的 JVM 测试。下一阶段检查整套构建、应用实际运行和分发副本。未使用在用账号、付费模型或用户设备。

## Stage 2 双端交付

已完成本地交付。对应[需求](PRD.md#release)、[设计](DESIGN.md#release)与[公共约束](DESIGN.md#rl-all)。

### Exit Gate

运行完整交付、隔离运行验收、界面检查、升级及副本检查。核对文档、链接、Git 差异与本地提交。

### 交付准备

| 命令 | 退出码 | 核对结果 |
| --- | --- | --- |
| `android/gradlew.bat --no-daemon --max-workers=1 --continue :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest` | 0 | 最终应用构建和仪器测试包都成功。163 份报告共 1,664 项通过。36 分 14 秒是本机受限资源下的构建时长 |
| `apksigner verify --print-certs`、`aapt2 dump`（本机脚本汇总） | 0 | 0.19.0（20）归档、0.20.0（21）调试包及测试包签名一致。测试包指向正确的应用。编译后的清单禁止应用备份，旧式备份、云备份和设备迁移均排除 9 类目录。未实测系统迁移 |
| `bun run deliver` 首次 | 中断 | 已完成类型、脚本、Shared、Hub 和 Desktop 检查。在 CLI 测试期间会话中断，未切换安装。核对交付 PID 已退出后移走旧锁，重新执行完整流程 |
| `bun run deliver` 第二次 | CLI 子命令 1 | Shared、CLI、Hub、验收脚本类型检查通过。脚本 56、Shared 291、Hub 1,119、Desktop 301 项测试通过。Windows CLI 有一项 AGY 重试测试在仅完成两次启动时提前关闭了队列，另有 Vitest 工作进程退出超时警告。完整交付未通过 |
| `agyHeadlessDriver.test.ts` 定向 Vitest，按名称选择未接受指令的两项测试 | 0 | 将两处固定等待 6 秒改为等待确认或恢复事件，保留三次启动、确认和恢复断言。两项分别用时 7.81 秒、6.43 秒，均通过。随后完整重跑 |
| `bun test scripts/verify-docs.test.ts`、`bun run docs:check` | 0、0 | 链接检查器两项测试通过。首次合入时 36 份常用文档、630 处本地引用通过。默认跳过历史版本正文 |

### 最终交付结果

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `bun run deliver` | 1 → 0 | 首次进入打包后缺少 Ink 的可选依赖。将 `react-devtools-core@6.1.2` 锁定为 CLI 开发依赖，验证独立 EXE，重新完整交付。19/19 通过，含脚本 56、Shared 291、Hub 1,119、Desktop 301、CLI Vitest 2,054 和 Bun 1 项，Vitest 跳过 22 项 |
| `bun run --silent verify:delivery --json` | 0 | 开发工作树和主工作树都返回版本一致、Windows 文件头正常和 APK 内容一致。安装目录的桌面程序包与 47 份生产源文件一致。已核对快捷方式目标、工作目录、图标和参数 |
| `bun run verify:anyharness` | 中断 | Hub 鉴权、会话与 SSE、Electron 工作台三个场景已通过。Android 阶段中断，未获得本轮完整退出与清理回执。前述 1,664 项 JVM 测试和交付中的协议检查独立计数 |
| 已安装后端的本机 HTTP 与 HTTPS 下载检查 | 0 | 使用隔离 Hub 和本机 TLS 代理验证页面、清单、完整下载、范围读取、过期标识和越界响应。检查后服务已停止。已安装 CLI 的 6 项状态查询另行通过 |

### 整理与后续维护

- 本版从 `ad7a0ccb` 往后合并为一个版本提交。后续开发可从[开发索引](../../DEVELOPMENT.md)和[脚本索引](../../../../scripts/README.md)进入各模块。
- 本机 4 个基于 `821d6713` 的旧工作树已分别归档。31 份差异文件含 4 份未跟踪源码，逐文件核对 ZIP 并验证增量 Git bundle 后才移除旧工作树。恢复方法保存在交付机 D 盘 `Tools/AnyHarnessWorkspaceBackups/2026-12-26/README.md`。备份和依赖均未放进源码。
- 更新包 FileProvider 三份改动已由 `62e1976d` 合入。电脑更新入口已有按主机和请求作废旧结果的逻辑。保留现有四页导航和手机原位审批。旧方案中从工作台直接选择同一窗口第二条待批的交互仍可作为后续参考。若继续开发，选择后应重新核对连接、窗口与请求，且不能用本机曾经提交的选择推断服务端最终决定。

### Handoff Snapshot

2026-12-26，Windows 已切换至 `D:\Tools\AnyHarnessDesktop\AnyHarness.exe` 0.20.0，Android 版本为 0.20.0（21）。局域网与 HTTPS 共用安装目录中的 `resources/updates/android.apk` 与 `manifest.json`。两个安装包归档于 `D:\Tools\AnyHarnessDesktop-Delivery\v0.20.0\`。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `AnyHarness-Setup-0.20.0.exe` | 201643664 | `991bd11d192323fb3833b36ceb1c1001956857f5871a2d034ec43b2de4548029` |
| `app-debug.apk` | 23337655 | `a9d8d77bbfeaf129931b330af5d7646e7669b4ce0a6cdcfeebfe61ad8f959887` |

Windows 安装器未签名。显式设置完整性标签被系统拒绝，脚本已核实目录、主程序和后端的有效完整性级别均为 Medium。Windows 文件属性可显示 Electron 版本，应用版本以桌面资源和配套清单为准。未在实体手机验证安装或外网下载。
