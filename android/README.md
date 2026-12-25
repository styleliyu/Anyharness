# AnyHarness Android

Android 使用 Kotlin 与 Jetpack Compose。应用 ID 为 `run.hapi.companion`，最低支持 API 26，编译和目标 API 为 36。项目使用 JDK 17 和仓库内的 Gradle Wrapper。构建参数见 [app/build.gradle.kts](app/build.gradle.kts)。

## 构建与测试

让 `ANDROID_HOME` 指向 Android SDK，或在未纳入 Git 的 `android/local.properties` 中设置 `sdk.dir`。从仓库根目录执行以下命令。

```powershell
Push-Location android
.\gradlew.bat :core:protocol:test :core:data:testDebugUnitTest :app:testDebugUnitTest
.\gradlew.bat :app:assembleDebug
Pop-Location
```

安装文件为 `android/app/build/outputs/apk/debug/app-debug.apk`。带 `androidTest` 的 APK 只供测试运行器使用。覆盖安装需要同一签名，签名不一致时请先确认旧版数据的保留方式。

仅连接专用测试设备时，可以在 `android/` 运行更新文件测试。该任务会安装并清理测试应用。

```powershell
.\gradlew.bat :app:connectedDebugAndroidTest "-Pandroid.testInstrumentationRunnerArguments.class=app.hapi.companion.feature.update.UpdateFileProviderTest"
```

## 配对与升级

1. 在电脑的「连接与设备」启动服务。手机在同一局域网内扫描二维码，或进入「手动输入」填写电脑端提供的地址和配对信息。
2. 配对后在「工作台」切换全部、待处理、运行中和历史。可叠加 Agent 与未读筛选。顶部电脑名称可切换配对主机，已开放的目录由电脑端管理。
3. 检查更新时，手机读取电脑提供的 [更新清单](../hub/src/web/routes/updates.ts)。安装包和普通附件分别使用独立的 [更新文件提供程序](app/src/main/kotlin/app/hapi/companion/feature/update/UpdateFileProvider.kt) 和附件提供程序。具体授权与目录见 [Manifest](app/src/main/AndroidManifest.xml)。

## 手机操作

- 工作台可按状态、Agent 和未读筛选，窄屏时用 Agent 菜单多选。点「更多」可筛选近 24 小时或近 7 天、把当前列表标为已读或清理历史。删除前请核对[清理范围](../docs/anyharness/MOBILE.md#清理范围)。
- 点击聊天标题打开窗口列表，按当前目录筛选，或直达文件和最近加载的工具输出。切换窗口时会保存当前输入框草稿。若本机草稿读写失败，点「重试读取」或「重试保存」。保存成功前，新输入只在当前应用进程暂存。
- 模型与审批模式在输入框下方切换。空间不足时，点调节图标查看两项完整设置。等待指令插入、文件上传或分享导入时，发送和插队操作暂不可用。
- 在工作台点「核对」展开电脑、分支、实际目录和命令参数。需要解释打回原因时点「附言」。电脑离线、请求替换或目录变化时，回到原窗口查看或重新核对。
- 聊天里，短命令与审批操作同排，长命令最多预览两行。点「查看完整输入」核对命令和附加参数。空间不足时操作移到下一行。Codex 的「中止」直接中止本轮，「⋯ → 附言中止」需再点「确认中止」。提交前会检查连接、目录和请求。若附言发送结果待核对，先在原窗口确认送达情况。
- 请求仍有效且允许操作时，可在聊天或「详情」填写并提交回答。详情页的表单随正文滚动，失效快照只读。聊天、详情和灵动岛共用提问草稿。灵动岛按序号切换请求，点「返回对话」查看上下文。
- 「新任务」支持从空项目启动。选中目录和 Agent 后可插入指令，草稿存放在本机。若未能确认首条消息的发送结果，先检查原窗口，避免重复派发。
- 在「新任务」或聊天的「＋」菜单打开「常用指令」。全局短语在本机共用，当前目录的指令按配对目标、账号和机器分别保存。空项目或目录无法确认时可用全局短语。点「插入」会在光标处加入内容，保留原文、引用和附件，检查草稿后再手动发送。新建指令时可直接填入当前草稿。
- 「动态」中的「最近动态」按最近更新时间排列，每个窗口显示一次。可在线标未读，已读操作可先在本机保存，恢复连接后同步。动态角标统计未读窗口，工作台角标统计待处理请求。
- 在「动态 → 本机记录」按时间回看这台手机观测到的运行和请求变化，点一条记录回到对应窗口。可以搜索标题、目录、Agent 或事件名称，点「只看请求」隐藏运行变化。小屏显示「最近／未读／记录」。
- 每台配对电脑的每个账号最多保留 200 条本机记录，只保存窗口标识、事件类型和观测时间。首次连接、重连和恢复归档不补写进展，快速切换的状态可能被跳过。

## 修改入口

| 模块 | 维护内容 |
| --- | --- |
| [app](app/src/main/kotlin/app/hapi/companion/) | 导航、工作台、配对、审批、聊天与设置 |
| [主题](app/src/main/kotlin/app/hapi/companion/ui/theme/) | Material 颜色、扩展代码块与 Diff 颜色、字号 |
| [core:data](core/data/) | REST 和 SSE、凭据、同步、缓存 |
| [core:protocol](core/protocol/) | Kotlin 协议、解析、分页与 [一致性样本](../shared/fixtures/) |

依赖顺序为 `:app` → `:core:data` → `:core:protocol`。只修改协议时也要检查 [Shared](../shared/src/schemas.ts)、Hub 和生产端的序列化结果。

## 签名

本地交付使用调试包。正式签名可通过用户 Gradle 属性、环境变量或本机 `local.properties` 提供，密钥库和密码不要放入仓库。

| Gradle 属性 | 环境变量 |
| --- | --- |
| `hapiUploadKeystore` | `HAPI_UPLOAD_KEYSTORE` |
| `hapiUploadKeystorePassword` | `HAPI_UPLOAD_KEYSTORE_PASSWORD` |
| `hapiUploadKeyAlias` | `HAPI_UPLOAD_KEY_ALIAS` |
| `hapiUploadKeyPassword` | `HAPI_UPLOAD_KEY_PASSWORD` |

<details>
<summary>工具详情、提问与计划审批</summary>

- 点工具或工具组查看详情。返回上一级会保留阅读位置，关闭则回到聊天。工具组首次定位到最新一项，后续更新时点「最新工具」跳转。Agent 进程页按需加载子项。有效的权限请求也可在工具详情或进程页处理。
- 详情与聊天共用 SSE 订阅。打开详情会暂停跟随新消息和加载更早的历史，收起键盘。超出已加载范围的内容以只读快照保留，会话重置后关闭失效页面。
- 预览会解析带命名空间的命令、脚本、补丁和嵌套结果，保留退出状态。文件按语言高亮，网页和 Agent 文本按 Markdown 显示，混合媒体保留 JSON。「源码」可查看原始输入和结果。文件变更工具另有「查看当前文件」。
- `request_user_input` 优先显示当前请求的答案，也能从历史结果恢复选项、自填答案和备注。已答卡片省略重复结果，保留错误和完整原文。Codex 选择题带 `isOther: true` 时追加「以上都不是」，选中后可留空备注，提交值始终为 `None of the above`。未设置该字段的 Pi 和 MCP 表单沿用原选项。
- `ExitPlanMode` 和 `exit_plan_mode` 默认展开完整的 `input.plan`。聊天会预加载计划的 Markdown，计划正文不受普通工具输出的分页限制。点标题可折叠正文，操作菜单仍可见。
- 活跃的共享 Codex 会话中，`agentState.codexPlanProposalId` 与当前工具调用 ID 匹配时显示计划操作。「执行计划」调用专用接口。「继续规划」在本机收起本次操作菜单，聚焦输入框并保留草稿和计划模式，等待手动发送。新提案有独立菜单。滚动后仍保留处理中和错误状态。已撤回、历史及子任务提案只读。

</details>

<details>
<summary>长消息、分页与导出</summary>

[分页规则](app/src/main/kotlin/app/hapi/companion/feature/chat/TextPaging.kt)同时限制 Unicode 字素簇数和原文行数。超出任一上限时显示预览或分页，保留原文的空白、CRLF、表情和组合字符。

| 内容 | 字素簇上限 | 行数上限 |
| --- | ---: | ---: |
| 聊天内完整显示的用户消息 | 8,000 | 120 |
| 超长消息预览 | 2,000 | 24 |
| 「查看完整消息」每页 | 4,000 | 80 |
| 工具输入或输出每页 | 20,000 | 400 |

翻页时只显示当前页。大段 Diff 和 Markdown 按源码分页，JSON 格式化和输出准备在后台完成。

[复制完整内容](app/src/main/kotlin/app/hapi/companion/ui/components/FullTextAction.kt)最多写入 65,536 个 UTF-16 代码单元。超限或复制失败时可导出 UTF-8 文本文件，通过 FileProvider 将文件 URI 交给系统分享。下次导出时会清理超过 24 小时的临时文件。

</details>
