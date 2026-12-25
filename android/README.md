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

- 工作台可按状态、Agent 和未读筛选。点「更多」可选近 24 小时或近 7 天，也可把当前列表标为已读，或确认清理历史窗口。窄屏时用 Agent 菜单多选。
- 点击聊天标题打开窗口列表，按当前目录筛选，或直达文件和最近加载的工具输出。切换窗口时会保存当前输入框草稿。若本机草稿读写失败，点「重试读取」或「重试保存」。保存成功前，新输入只在当前应用进程暂存。
- 模型与审批模式在输入框下方切换。空间不足时，点调节图标查看两项完整设置。等待指令插入、文件上传或分享导入时，发送和插队操作暂不可用。
- 在工作台点「核对」展开电脑、分支、实际目录和命令参数。需要解释打回原因时点「附言」。电脑离线、请求替换或目录变化时，回到原窗口查看或重新核对。
- 聊天里，短命令与审批操作同排，长命令最多预览两行。点「查看完整输入」核对命令和附加参数。空间不足时操作移到下一行。Codex 的「中止」直接中止本轮，「⋯ → 附言中止」需再点「确认中止」。提交前会检查连接、目录和请求。若附言发送结果待核对，先在原窗口确认送达情况。
- 待回答的问题在详情页随正文滚动，可展开「源码」查看原文。灵动岛展开审批时只显示当前请求，多个请求可按序号切换，点「返回对话」查看上下文。
- 「新任务」支持从空项目启动。选中目录和 Agent 后可插入指令，草稿存放在本机。若未能确认首条消息的发送结果，先检查原窗口，避免重复派发。
- 在「新任务」或聊天的「＋」菜单打开「常用指令」。全局短语在本机共用，当前目录的指令按配对目标、账号和机器分别保存。空项目或目录无法确认时可用全局短语。点「插入」会在光标处加入内容，保留原文、引用和附件，检查草稿后再手动发送。新建指令时可直接填入当前草稿。
- 「动态」中的「最近动态」按最近更新时间排列，每个窗口显示一次。可在线标未读，已读操作可先在本机保存，恢复连接后同步。动态角标统计未读窗口，工作台角标统计待处理请求。
- 在「动态 → 本机记录」按时间回看这台手机观测到的运行和请求变化，点一条记录回到对应窗口。可以搜索标题、目录、Agent 或事件名称，点「只看请求」隐藏运行变化。小屏显示「最近／未读／记录」。
- 每台配对电脑的每个账号最多保留 200 条本机记录。首次连接、重连和恢复归档不补写进展，快速切换的状态可能被跳过。记录只保存窗口标识、事件类型和观测时间。清除会移除当前电脑和账号的全部记录，包含筛选隐藏的记录，保留会话和未读状态。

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
<summary>工具预览、计划审批与长消息分页</summary>

## Tool previews

Ordinary chat tools stay compact summaries. Tap a tool or tool group to open a native
Navigation Compose page; Back returns one level, Close returns to the chat.
Groups start at their latest tool, retain their position when returning from
details, and never follow streaming updates automatically. The **Latest tool**
toolbar action scrolls explicitly. Agent processes have their own page with
lazy child rows. Review a tool permission inline on the workbench, in the
conversation, or on a live process page. Open the conversation to answer a
question or review a plan. Ordinary tool detail pages are read-only.

Plan proposals (`ExitPlanMode` / `exit_plan_mode`) start fully expanded in the
conversation, rendering the complete `input.plan` Markdown before approval
controls. Tapping the header folds the card. Plan documents are prewarmed in the
chat Markdown cache and do not use the ordinary tool-output paging budget; raw
input/result remains under Source.
Shared Codex proposals also show **Implement plan** and **Continue planning**
when the active session's `agentState.codexPlanProposalId` matches the tool-call
id. Implementation uses the dedicated plan endpoint, not permission approval;
continue hides that proposal’s action menu locally and focuses the composer,
preserving its draft and plan mode without sending a message. The plan document
remains readable, and a new proposal gets a fresh menu. The menu stays visible
when the document is folded; pending/error state survives row recycling.
Withdrawn, historical and child proposals remain read-only (an outstanding
operation/error can still be shown).

Details recognize namespaced command/script/patch calls, unwrap common
nested result envelopes, and keep command exit/status metadata visible. File
reads use source-language highlighting; web/agent prose uses Markdown. **Source**
reveals the original input/result, including fields omitted from the preview.
Mixed text/media results stay JSON instead of dropping non-text blocks.

Question details show recorded selections, custom answers and notes with
Markdown questions/options. Codex choice questions with `isOther: true` add
**None of the above** and focus optional notes when selected; empty notes are
valid. Translations never change the submitted `None of the above` wire value.
Pi/MCP forms without `isOther` keep their existing choices. Recorded other
answers and notes are also shown in question details.
`request_user_input` also restores answers from
historical results; live permission answers take precedence. Answered cards
avoid duplicate results, but retain errors and the full input/result/answers
under **Source**. Pending questions are answered in the conversation.

Tool inputs/outputs display one part at a time, up to 20,000 Unicode graphemes
or 400 source lines. Previous/Next replace the mounted part; visited parts do
not accumulate. Large diffs/Markdown use paged source. JSON formatting and
output preparation run off the UI thread. File mutation details also offer
**View current file**, distinct from the recorded tool input/result.

Inspectors share the conversation's pipeline and SSE subscription. Opening one
freezes tail following, cancels hidden history loading and recording, and hides
the keyboard. Returning retains the transcript anchor. Trimmed selections remain
readable as labeled snapshots; an epoch reset closes obsolete inspectors.

## Long messages and reading layout

User prompts remain inline through 8,000 graphemes and 120 source lines. Larger
prompts show a 2,000-grapheme / 24-line preview and **View full message** opens a
reader with one 4,000-grapheme / 80-line part mounted. Pagination preserves
whitespace, CRLF, emoji and combining sequences exactly; character counts refer
to Unicode graphemes, not UTF-16 offsets.

**Copy full content** uses the clipboard up to 64 Ki UTF-16 code units. Larger
content, or a failed clipboard operation, offers UTF-8 file export through
FileProvider and Android's sharesheet; Binder receives a URI, not the text.
Exports older than 24 hours are cleaned on the next export.

</details>
