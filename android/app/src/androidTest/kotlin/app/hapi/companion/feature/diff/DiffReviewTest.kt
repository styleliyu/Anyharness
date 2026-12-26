package app.hapi.companion.feature.diff

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.git.GitStatusParser
import app.hapi.protocol.git.UnifiedDiffParser
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class DiffReviewTest {
    @get:Rule val compose = createComposeRule()
    private val window = FileWorkspace("https://example.invalid", "test", "demo", "desktop", "/demo", null)
    private val item = DiffReviewComment("1", "src/App.kt", 2, 2, "+val x = 2", "保存时检查", staged = true, snapshotId = "a")
    private val drafts = DiffReviewDrafts()
    private val inserted = mutableListOf<String>()

    private fun waitForText(value: String) {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun editSingleAndCancelThenConfirmRemoval() {
        drafts.add(window, item)
        val opened = mutableListOf<Pair<String, Int?>>()
        compose.setContent {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                DiffReviewControls(drafts, window, "a", null, {}, { path, line -> opened.add(path to line) }, inserted::add)
            }
        }
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("展开").performClick()
        compose.onNodeWithText("+val x = 2").assertIsDisplayed()
        compose.onNodeWithText("查看当前文件").performClick()
        compose.runOnIdle { assertEquals("src/App.kt" to null, opened.single()) }
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithContentDescription("编辑批注").performClick()
        compose.onNodeWithTag("review-note").performTextReplacement("")
        compose.onNodeWithText("保存").assertIsNotEnabled()
        compose.onNodeWithTag("review-note").performTextReplacement("使用常量")
        compose.onNodeWithText("保存").performClick()
        compose.onNodeWithText("使用常量").assertIsDisplayed()
        compose.onNodeWithContentDescription("删除批注").performClick()
        compose.onNodeWithText("取消").performClick()
        compose.runOnIdle {
            assertEquals("使用常量", drafts.comments(window).single().comment)
            assertTrue(inserted.isEmpty())
        }
        compose.onNodeWithContentDescription("删除批注").performClick()
        compose.onNodeWithText("确认删除").performClick()
        compose.onNodeWithTag("review-open").assertDoesNotExist()
        compose.runOnIdle { assertTrue(drafts.comments(window).isEmpty()) }
    }

    @Test
    fun returningToAPanelRequiresExplicitConfirmationOfPriorAndRepeatedItems() {
        val shown = mutableStateOf(true)
        val current = mutableStateOf(window)
        drafts.add(window, item)
        drafts.add(window, item.copy(id = "2", staged = false, comment = "考虑边界"))
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                if (shown.value) {
                    DiffReviewControls(drafts, current.value, "b", null, {}, { _, _ -> }, inserted::add)
                }
            }
        }
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("全部插入").performClick()
        compose.onNodeWithText("上次查看的改动", substring = true).assertIsDisplayed()
        compose.onNodeWithText("取消").performClick()
        compose.runOnIdle { assertTrue(inserted.isEmpty()) }
        compose.onNodeWithText("全部插入").performClick()
        compose.onNodeWithText("仍然插入").performClick()
        compose.runOnIdle {
            assertTrue(inserted.single().contains("保存时检查"))
            assertTrue(inserted.single().contains("考虑边界"))
            assertTrue(drafts.comments(window).all { it.inserted })
            shown.value = false
        }
        compose.onNodeWithTag("review-open").assertDoesNotExist()
        compose.runOnIdle {
            current.value = window.copy(namespace = "other")
            shown.value = true
        }
        compose.onNodeWithTag("review-open").assertDoesNotExist()
        compose.runOnIdle { current.value = window }
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("全部插入").performClick()
        compose.onNodeWithText("请检查是否重复", substring = true).assertIsDisplayed()
        compose.onNodeWithText("取消").performClick()
        compose.onNodeWithText("清空").performClick()
        compose.onNodeWithText("确认删除").performClick()
        compose.runOnIdle {
            assertTrue(drafts.comments(window).isEmpty())
            assertEquals(1, inserted.size)
        }
    }

    @Test
    fun failedDirectInsertKeepsEditorAndNeverPutsASecondCopyInTheList() {
        val pending = mutableStateOf<DiffReviewComment?>(item.copy(comment = ""))
        var ready = false
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                DiffReviewControls(drafts, window, "a", pending.value, { pending.value = null }, { _, _ -> }) {
                    ready && inserted.add(it)
                }
            }
        }
        compose.onNodeWithTag("review-note").performTextReplacement("避免空引用")
        compose.onNodeWithText("插入草稿").performClick()
        compose.onNodeWithText("暂时无法插入", substring = true).performScrollTo().assertIsDisplayed()
        compose.runOnIdle {
            assertTrue(drafts.comments(window).isEmpty())
            ready = true
        }
        compose.onNodeWithContentDescription("关闭批注").performClick()
        compose.onNodeWithText("继续编辑").performClick()
        compose.onNodeWithText("插入草稿").performClick()
        compose.onNodeWithTag("review-note").assertDoesNotExist()
        compose.runOnIdle {
            assertTrue(inserted.single().contains("避免空引用"))
            assertTrue(drafts.comments(window).single().inserted)
        }
    }

    @Test
    fun narrowPanelAddsLineAnnotationAndReloadsExpandedFileAfterRefresh() {
        val gateway = ReviewFiles()
        val status = GitStatusParser.buildGitStatusFiles(
            "# branch.head main\n1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt\n",
            "1\t1\tsrc/App.kt\n",
            "",
        )
        val error = mutableStateOf<String?>(null)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.45f)) {
                HapiTheme(dynamicColor = false) {
                    Box(Modifier.width(320.dp)) {
                        SessionDiffContent(
                            gateway, drafts, window, window.sessionId, status, loading = false, error = error.value,
                            onRefresh = { gateway.label = "refreshed" }, onOpenAllFiles = {},
                            onOpenFile = { _, _ -> }, onFillComposer = inserted::add,
                        )
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("刷新改动").assertIsDisplayed()
        compose.onNodeWithText("App.kt").performClick()
        waitForText("original")
        compose.onNodeWithText("original").performClick()
        compose.onNodeWithText("+ 批注").performClick()
        compose.onNodeWithTag("review-note").performTextReplacement("处理异常分支")
        compose.onNodeWithText("加入清单").performClick()
        compose.onNodeWithTag("review-open").assertIsDisplayed()
        compose.runOnIdle {
            val result = drafts.comments(window).single()
            assertFalse(result.staged)
            assertEquals("src/App.kt", result.path)
            assertEquals("+original", result.snippet)
            assertTrue(inserted.isEmpty())
        }
        compose.onNodeWithContentDescription("刷新改动").performClick()
        waitForText("refreshed")
        compose.onNodeWithText("original").assertDoesNotExist()
        compose.runOnIdle { error.value = "无法连接电脑" }
        compose.onNodeWithText("无法连接电脑").assertIsDisplayed()
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("插入").performClick()
        compose.onNodeWithText("仍然插入").performClick()
        compose.runOnIdle {
            assertTrue(inserted.single().contains("+original"))
            assertFalse(inserted.single().contains("refreshed"))
        }
    }

    @Test
    fun treeSearchExpandsMatchesAndResetsFiltersWithoutChangingTheStatusList() {
        val status = GitStatusParser.buildGitStatusFiles(
            """
                1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt
                1 .D N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/Old.kt
                1 A. N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/Added.kt
                ? docs/Readme.md
            """.trimIndent(), "", "",
        )
        val files = status.unstagedFiles + status.stagedFiles
        val filter = mutableStateOf(DiffTreeFilter())
        val selected = mutableListOf<String>()
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.45f)) {
                HapiTheme(darkTheme = true, dynamicColor = false) {
                    DiffFileTreeSheet(
                        files = files, comments = emptyList(), filter = filter.value,
                        onFilterChange = { filter.value = it },
                        onSelectFile = { selected.add(it.diffKey()) }, onDismiss = {},
                    )
                }
            }
        }
        waitForText("改动文件 · 4/4 项")
        compose.onNodeWithText("src").performClick()
        compose.onNodeWithText("App.kt").assertDoesNotExist()
        compose.onNodeWithTag("diff-tree-search").performTextReplacement("SRC\\App")
        waitForText("改动文件 · 1/4 项")
        compose.onNodeWithText("App.kt").assertIsDisplayed()
        compose.onNodeWithTag("diff-tree-kind").performClick()
        compose.onNodeWithText("删除").performClick()
        waitForText("改动文件 · 0/4 项")
        compose.onNodeWithText("没有匹配的改动", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("清除路径").performClick()
        waitForText("改动文件 · 1/4 项")
        compose.onNodeWithText("Old.kt").assertIsDisplayed()
        compose.onNodeWithText("重置").performClick()
        waitForText("改动文件 · 4/4 项")
        compose.onNodeWithTag("diff-tree-kind").performClick()
        compose.onNodeWithText("新增（含未跟踪）").performClick()
        waitForText("改动文件 · 2/4 项")
        compose.onNodeWithTag("diff-tree-side").performClick()
        compose.onNodeWithText("已暂存").performClick()
        waitForText("改动文件 · 1/4 项")
        compose.onNodeWithTag("diff-tree-file").performClick()
        compose.runOnIdle {
            assertEquals(listOf("S:src/Added.kt"), selected)
            assertEquals(4, files.size)
        }
    }

    @Test
    fun choosingAnAnnotatedPathOpensItsStagedDiffInTheOriginalPanel() {
        drafts.add(window, item)
        val other = window.copy(namespace = "other")
        drafts.add(other, item.copy(staged = false))
        val status = GitStatusParser.buildGitStatusFiles(
            buildString {
                repeat(36) { append("1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb misc/Part$it.kt\n") }
                append("1 MM N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt\n")
            }, "", "",
        )
        val gateway = ReviewFiles()
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                Box(Modifier.width(320.dp)) {
                    SessionDiffContent(
                        gateway, drafts, window, window.sessionId, status, loading = false, error = null,
                        onRefresh = {}, onOpenAllFiles = {}, onOpenFile = { _, _ -> }, onFillComposer = inserted::add,
                    )
                }
            }
        }
        compose.onNodeWithContentDescription("文件树筛选").performClick()
        waitForText("改动文件 · 38/38 项")
        compose.onNodeWithTag("diff-tree-search").performTextReplacement("app.kt")
        waitForText("改动文件 · 2/38 项")
        compose.onNodeWithText("有批注").performClick()
        waitForText("改动文件 · 1/38 项")
        compose.onNodeWithText("修改 · 已暂存 · 1 条批注").assertIsDisplayed()
        compose.onNodeWithTag("diff-tree-file").performClick()
        compose.onNodeWithTag("diff-tree-search").assertDoesNotExist()
        waitForText("original")
        compose.onNodeWithText("此文件还有未暂存的改动", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("文件树筛选").performClick()
        waitForText("改动文件 · 1/38 项")
        compose.onNodeWithText("重置").performClick()
        waitForText("改动文件 · 38/38 项")
        compose.runOnIdle {
            assertEquals(listOf(item), drafts.comments(window))
            assertEquals(listOf(item.copy(staged = false)), drafts.comments(other))
            assertTrue(inserted.isEmpty())
        }
    }

    @Test
    fun renameShowsBothPathsAndDoesNotOfferAnnotationsOnEmptyBinaryOrMissingDiffs() {
        val status = GitStatusParser.buildGitStatusFiles(
            "2 R. N... 100644 100644 100644 aaaaaaaa bbbbbbbb R100 after/新 文档.txt\tbefore/旧 文档.txt", "", "",
        ).stagedFiles.single()
        val rename = """
            diff --git a/before/旧 文档.txt b/after/新 文档.txt
            similarity index 100%
            rename from before/旧 文档.txt
            rename to after/新 文档.txt
        """.trimIndent()
        val files = mutableStateOf(UnifiedDiffParser.parse(rename))
        val failure = mutableStateOf<String?>(null)
        var retries = 0
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.45f)) {
                HapiTheme(dynamicColor = false) {
                    Column(Modifier.width(320.dp)) {
                        DiffFileDetails(
                            file = status, diffs = files.value, error = failure.value, mixed = false, softWrap = true,
                            onRetry = { retries++ }, onReadLines = { error("unexpected file read") },
                            onAnnotate = { error("no lines to annotate") },
                        )
                    }
                }
            }
        }
        compose.onNodeWithText("重命名前").assertIsDisplayed()
        compose.onNodeWithText("before/旧 文档.txt").assertIsDisplayed()
        compose.onNodeWithText("重命名后").assertIsDisplayed()
        compose.onNodeWithText("after/新 文档.txt").assertIsDisplayed()
        compose.onNodeWithText("内容未变").assertIsDisplayed()
        compose.onNodeWithText("点代码行添加批注").assertDoesNotExist()
        compose.runOnIdle {
            files.value = UnifiedDiffParser.parse(rename.replace("100%", "79%") + "\nGIT binary patch")
        }
        compose.onNodeWithText("二进制文件有改动", substring = true).assertIsDisplayed()
        compose.onNodeWithText("内容未变").assertDoesNotExist()
        compose.onNodeWithText("点代码行添加批注").assertDoesNotExist()
        compose.runOnIdle {
            files.value = emptyList()
            failure.value = "offline"
        }
        compose.onNodeWithText("重命名差异暂不可用", substring = true).assertIsDisplayed()
        compose.onNodeWithText("重试").performClick()
        compose.runOnIdle { assertEquals(1, retries) }
    }

    @Test
    fun editedRenameKeepsRealLineNumbersAndCachedPatchIsReadOnly() {
        val file = GitStatusParser.buildGitStatusFiles(
            "2 R. N... 100644 100644 100644 aaaaaaaa bbbbbbbb R077 after/End.kt\tbefore/Start.kt", "", "",
        ).stagedFiles.single()
        val patch = UnifiedDiffParser.parse("""
            diff --git a/before/Start.kt b/after/End.kt
            similarity index 77%
            rename from before/Start.kt
            rename to after/End.kt
            --- a/before/Start.kt
            +++ b/after/End.kt
            @@ -1,3 +1,3 @@
             first line
             second line
            -before value
            +after value
        """.trimIndent())
        val failure = mutableStateOf<String?>(null)
        val notes = mutableListOf<DiffAnnotationAnchor>()
        compose.setContent {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                Column {
                    DiffFileDetails(
                        file = file, diffs = patch, error = failure.value, mixed = false, softWrap = true,
                        onRetry = {}, onReadLines = { null }, onAnnotate = { notes.add(it) },
                    )
                }
            }
        }
        waitForText("after value")
        compose.onNodeWithText("before/Start.kt").assertIsDisplayed()
        compose.onNodeWithText("after/End.kt").assertIsDisplayed()
        compose.onNodeWithText("before value").assertIsDisplayed()
        compose.onNodeWithText("内容未变").assertDoesNotExist()
        compose.onNodeWithText("after value").performClick()
        compose.onNodeWithText("+ 批注").performClick()
        compose.runOnIdle {
            assertEquals(DiffAnnotationAnchor("after/End.kt", 3, 3, "+after value"), notes.single())
            failure.value = "offline"
        }
        compose.onNodeWithText("当前仅供查看", substring = true).assertIsDisplayed()
        compose.onNodeWithText("点代码行添加批注").assertDoesNotExist()
        compose.onNodeWithText("after value").assertHasNoClickAction()
    }

    @Test
    fun progressIsExplicitAndNextSkipsReviewedSidesWithoutWritingAnything() {
        val gateway = ReviewFiles()
        val status = GitStatusParser.buildGitStatusFiles(
            "1 MM N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt", "", "",
        )
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                Box(Modifier.width(320.dp)) {
                    SessionDiffContent(
                        gateway, drafts, window, window.sessionId, status, loading = false, error = null,
                        onRefresh = { error("unexpected refresh") }, onOpenAllFiles = { error("unexpected navigation") },
                        onOpenFile = { _, _ -> error("unexpected file open") }, onFillComposer = inserted::add,
                    )
                }
            }
        }
        compose.onNodeWithText("已看过 0/2 · 待查看 2").assertIsDisplayed()
        compose.onNodeWithText("未暂存 · src").performClick()
        waitForText("original")
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.onNodeWithTag("diff-review-toggle").assertIsOn().performClick()
        compose.onNodeWithText("已看过 0/2 · 待查看 2").assertIsDisplayed()
        compose.onNodeWithText("标记看过").performClick()
        compose.onNodeWithText("已看过 · 未暂存 · src").performClick()
        compose.onNodeWithText("上一轮").performClick()
        compose.onNodeWithText("已看过 1/2 · 待查看 1").assertIsDisplayed()
        compose.onNodeWithText("未提交").performClick()
        compose.onNodeWithTag("diff-review-progress").performClick()
        waitForText("改动文件 · 1/2 项")
        compose.onNodeWithText("修改 · 已暂存").assertIsDisplayed()
        compose.onNodeWithTag("diff-tree-pending").performScrollTo().performClick()
        waitForText("改动文件 · 2/2 项")
        compose.onNodeWithText("修改 · 未暂存 · 已看过").assertIsDisplayed()
        compose.onNodeWithContentDescription("关闭文件树").performClick()
        compose.onNodeWithText("已看过 · 未暂存 · src").performClick()
        waitForText("已看过")
        compose.onNodeWithTag("diff-review-toggle").assertIsOn()
        compose.onNodeWithText("下一个待查看").performClick()
        waitForText("此文件还有未暂存的改动，这里只显示已暂存的差异。")
        compose.onNodeWithText("已看过 1/2 · 待查看 1").assertIsDisplayed()
        compose.onNodeWithText("标记看过").performScrollTo().performClick()
        compose.onNodeWithText("已看过 2/2 · 待查看 0").assertIsDisplayed()
        compose.onNodeWithTag("diff-review-next").assertDoesNotExist()
        compose.onNodeWithTag("diff-review-progress").performClick()
        waitForText("改动文件 · 0/2 项")
        compose.onNodeWithText("这个范围的改动都已看过。").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(listOf(false, false, true), gateway.readSides)
            assertTrue(inserted.isEmpty())
            assertTrue(drafts.comments(window).isEmpty())
        }
    }

    @Test
    fun refreshFailureWorkspaceChangeAndLeavingResetOnlyProgress() {
        val gateway = ReviewFiles()
        val current = mutableStateOf<FileWorkspace?>(window)
        val shown = mutableStateOf(true)
        val status = GitStatusParser.buildGitStatusFiles(
            "1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt", "1\t1\tsrc/App.kt", "",
        )
        drafts.add(window, item)
        compose.setContent {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                if (shown.value) {
                    SessionDiffContent(
                        gateway, drafts, current.value, window.sessionId, status, loading = false, error = null,
                        onRefresh = {}, onOpenAllFiles = {}, onOpenFile = { _, _ -> }, onFillComposer = inserted::add,
                    )
                }
            }
        }
        compose.onNodeWithText("App.kt").performClick()
        waitForText("original")
        compose.onNodeWithTag("diff-review-toggle").performClick()
        compose.onNodeWithText("App.kt").performClick()
        compose.runOnIdle { gateway.label = "different" }
        compose.onNodeWithText("App.kt").performClick()
        waitForText("different")
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.onNodeWithContentDescription("刷新改动").performClick()
        waitForText("标记看过")
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.runOnIdle { gateway.fail = true }
        compose.onNodeWithContentDescription("刷新改动").performClick()
        waitForText("重试")
        compose.onNodeWithTag("diff-review-toggle").assertDoesNotExist()
        compose.onNodeWithText("已看过 0/1 · 待查看 1").assertIsDisplayed()
        compose.runOnIdle { gateway.fail = false }
        compose.onNodeWithText("重试").performClick()
        waitForText("标记看过")
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.runOnIdle { current.value = window.copy(path = "/another-checkout") }
        compose.onNodeWithText("已看过 0/1 · 待查看 1").assertIsDisplayed()
        compose.onNodeWithTag("review-open").assertDoesNotExist()
        compose.runOnIdle { current.value = null }
        compose.onNodeWithTag("diff-review-progress").assertDoesNotExist()
        compose.runOnIdle { current.value = window }
        compose.onNodeWithText("App.kt").performClick()
        waitForText("标记看过")
        compose.onNodeWithTag("diff-review-toggle").performClick()
        compose.runOnIdle { shown.value = false }
        compose.onNodeWithTag("diff-review-progress").assertDoesNotExist()
        compose.runOnIdle { shown.value = true }
        compose.onNodeWithText("已看过 0/1 · 待查看 1").assertIsDisplayed()
        compose.onNodeWithTag("review-open").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(listOf(item), drafts.comments(window))
            assertTrue(inserted.isEmpty())
        }
    }

    @Test
    fun confirmedRenameCanBeMarkedButBinaryOrIncompleteReplacementsStayPending() {
        val rename = """
            diff --git a/src/Old.kt b/src/App.kt
            similarity index 100%
            rename from src/Old.kt
            rename to src/App.kt
        """.trimIndent()
        val gateway = ReviewFiles().apply { overrideDiff = rename }
        val status = GitStatusParser.buildGitStatusFiles(
            "2 R. N... 100644 100644 100644 aaaaaaaa bbbbbbbb R100 src/App.kt\tsrc/Old.kt", "", "",
        )
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                SessionDiffContent(
                    gateway, drafts, window, window.sessionId, status, loading = false, error = null,
                    onRefresh = {}, onOpenAllFiles = {}, onOpenFile = { _, _ -> }, onFillComposer = inserted::add,
                )
            }
        }
        compose.onNodeWithText("App.kt").performClick()
        waitForText("内容未变")
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.onNodeWithText("已看过 1/1 · 待查看 0").assertIsDisplayed()
        compose.runOnIdle { gateway.overrideDiff = rename.replace("100%", "79%") + "\nGIT binary patch" }
        compose.onNodeWithContentDescription("刷新改动").performClick()
        waitForText("二进制文件有改动，无法逐行审阅。")
        compose.onNodeWithTag("diff-review-toggle").assertDoesNotExist()
        compose.onNodeWithText("已看过 0/1 · 待查看 1").assertIsDisplayed()
        compose.runOnIdle { gateway.overrideDiff = rename.replace("100%", "79%") }
        compose.onNodeWithContentDescription("刷新改动").performClick()
        waitForText("缺少可核对的改动行，请刷新改动。")
        compose.onNodeWithTag("diff-review-toggle").assertDoesNotExist()
    }

    @Test
    fun annotatedAndPendingFiltersIntersectWhileOldRepeatedInsertStillRequiresConfirmation() {
        val gateway = ReviewFiles()
        val status = GitStatusParser.buildGitStatusFiles(
            """
                1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt
                1 .M N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/Other.kt
            """.trimIndent(), "", "",
        )
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                SessionDiffContent(
                    gateway, drafts, window, window.sessionId, status, loading = false, error = null,
                    onRefresh = {}, onOpenAllFiles = {}, onOpenFile = { _, _ -> }, onFillComposer = inserted::add,
                )
            }
        }
        compose.onNodeWithText("App.kt").performClick()
        waitForText("original")
        compose.onNodeWithText("original").performClick()
        compose.onNodeWithText("+ 批注").performClick()
        compose.onNodeWithTag("review-note").performTextReplacement("核对边界")
        compose.onNodeWithText("加入清单").performClick()
        compose.onNodeWithTag("diff-review-toggle").assertIsOff().performClick()
        compose.onNodeWithContentDescription("文件树筛选").performClick()
        waitForText("改动文件 · 2/2 项")
        compose.onNodeWithText("有批注").performScrollTo().performClick()
        waitForText("改动文件 · 1/2 项")
        compose.onNodeWithText("修改 · 未暂存 · 1 条批注 · 已看过").assertIsDisplayed()
        compose.onNodeWithTag("diff-tree-pending").performScrollTo().performClick()
        waitForText("改动文件 · 0/2 项")
        compose.onNodeWithTag("diff-tree-pending").performClick()
        waitForText("改动文件 · 1/2 项")
        compose.onNodeWithContentDescription("关闭文件树").performClick()
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("插入").performClick()
        compose.runOnIdle {
            assertTrue(inserted.single().contains("+original"))
            assertTrue(drafts.comments(window).single().inserted)
            gateway.label = "different"
        }
        compose.onNodeWithText("App.kt").performClick()
        compose.onNodeWithText("App.kt").performClick()
        waitForText("different")
        compose.onNodeWithText("已看过 0/2 · 待查看 2").assertIsDisplayed()
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithText("插入").performClick()
        compose.onNodeWithText("上次查看的改动", substring = true).assertIsDisplayed()
        compose.onNodeWithText("请检查是否重复", substring = true).assertIsDisplayed()
        compose.onNodeWithText("取消").performClick()
        compose.runOnIdle { assertEquals(1, inserted.size) }
        compose.onNodeWithText("插入").performClick()
        compose.onNodeWithText("仍然插入").performClick()
        compose.runOnIdle {
            assertEquals(2, inserted.size)
            assertEquals(inserted.first(), inserted.last())
            assertFalse(inserted.last().contains("different"))
            assertEquals("核对边界", drafts.comments(window).single().comment)
        }
    }

    @Test
    fun finishingARecheckWhileEditingAnExistingNoteDoesNotBlockSave() {
        val file = GitStatusParser.buildGitStatusFiles(
            "1 M. N... 100644 100644 100644 aaaaaaaa bbbbbbbb src/App.kt\n", "", "",
        ).stagedFiles.single()
        val original = item.copy(sourceFingerprint = "original")
        drafts.add(window, original)
        drafts.checkSource(window, file, "a", null)
        assertTrue(drafts.comments(window).single().sourceUnverified)
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                DiffReviewControls(drafts, window, "a", null, {}, { _, _ -> }, inserted::add)
            }
        }
        compose.onNodeWithTag("review-open").performClick()
        compose.onNodeWithContentDescription("编辑批注").performClick()
        compose.onNodeWithTag("review-note").performTextReplacement("请补充测试")
        compose.runOnIdle { drafts.checkSource(window, file, "a", "original") }
        compose.onNodeWithText("保存").performClick()
        compose.onNodeWithTag("review-note").assertDoesNotExist()
        compose.onNodeWithText("请补充测试").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(original.copy(comment = "请补充测试"), drafts.comments(window).single())
            assertTrue(inserted.isEmpty())
        }
    }

    @Test
    fun editorRetainsUnsavedTextButRequiresReviewAfterItsSourceChanges() {
        val pending = mutableStateOf<DiffReviewComment?>(item.copy(comment = ""))
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                DiffReviewControls(drafts, window, "a", pending.value, { pending.value = null }, { _, _ -> }, inserted::add)
            }
        }
        compose.onNodeWithTag("review-note").performTextReplacement("保留这段说明")
        compose.runOnIdle { pending.value = pending.value?.copy(sourceUnverified = true) }
        compose.onNodeWithText("插入草稿").performClick()
        compose.onNodeWithText("改动需要重新核对", substring = true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("加入清单").performClick()
        compose.runOnIdle {
            assertTrue(inserted.isEmpty())
            val saved = drafts.comments(window).single()
            assertTrue(saved.sourceUnverified)
            assertEquals("保留这段说明", saved.comment)
        }
    }

    private class ReviewFiles : FilesGateway {
        var label = "original"
        var overrideDiff: String? = null
        var fail = false
        val readSides = mutableListOf<Boolean?>()

        override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse {
            readSides.add(staged)
            if (fail) return GitCommandResponse(false, error = "offline")
            overrideDiff?.let { return GitCommandResponse(true, stdout = it) }
            return GitCommandResponse(true, stdout = """
                diff --git a/src/App.kt b/src/App.kt
                --- a/src/App.kt
                +++ b/src/App.kt
                @@ -1 +1 @@
                -old
                +$label
            """.trimIndent())
        }

        override suspend fun gitStatus(sessionId: String) = GitCommandResponse(false)
        override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean) = GitCommandResponse(false)
        override suspend fun readFile(sessionId: String, path: String) = FileReadResponse(false)
        override suspend fun searchFiles(sessionId: String, query: String, limit: Int) = FileSearchResponse(false)
        override suspend fun listDirectory(sessionId: String, path: String?) = ListDirectoryResponse(false)
    }
}
