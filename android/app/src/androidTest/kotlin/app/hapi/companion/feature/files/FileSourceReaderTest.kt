package app.hapi.companion.feature.files

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.GitCommandResponse
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class FileSourceReaderTest {
    @get:Rule val compose = createComposeRule()

    private fun text(value: String) = FileContentUiState.Text(value, "kt", false)

    private fun awaitText(value: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(value).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(value).assertIsDisplayed()
    }

    @Test
    fun chatCitationOpensTheReaderAndClosingOrReopeningDoesNotFetchAgain() {
        val body = "Hello\nLocate me\nLast"
        var reads = 0
        val gateway = object : FilesGateway {
            override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?) =
                GitCommandResponse(success = true, stdout = "")

            override suspend fun readFile(sessionId: String, path: String): FileReadResponse {
                reads++
                return FileReadResponse(success = true, content = Base64.getEncoder().encodeToString(body.toByteArray()))
            }

            override suspend fun gitStatus(sessionId: String) = error("Unexpected status request")
            override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean) = error("Unexpected stat request")
            override suspend fun searchFiles(sessionId: String, query: String, limit: Int) = error("Unexpected remote search")
            override suspend fun listDirectory(sessionId: String, path: String?) = error("Unexpected directory request")
        }
        compose.setContent {
            val scope = rememberCoroutineScope()
            val viewer = remember {
                FileViewerViewModel("test", "demo.txt", false, ViewerMode.FILE, 2, gateway, scope)
            }
            HapiTheme { FileViewerScreen(viewer, onBack = { error("Unexpected navigation") }) }
        }
        awaitText("Locate me")
        compose.onNodeWithText("Locate me").assertIsSelected()
        compose.onNodeWithContentDescription("关闭源码查找").performClick()
        awaitText(body)
        compose.onNodeWithContentDescription("查找源码或跳行").performClick()
        awaitText("Locate me")
        compose.onNodeWithTag("file-query").performTextInput("last")
        awaitText("1/1 · 第 3 行")
        compose.runOnIdle { assertEquals(1, reads) }
    }

    @Test
    fun quoteRequiresConfirmationAndOnlyInsertsFileLocationAndExplicitNote() {
        val source = text("first\nprivate source\nlast")
        val inserted = mutableListOf<String>()
        compose.setContent {
            HapiTheme {
                FileSourceReader(source, "src/Demo.kt", 2, onCite = { inserted.add(it) }) {
                    error("Citation must not use the clipboard")
                }
            }
        }
        awaitText("private source")
        compose.onNodeWithText("引用").performClick()
        awaitText("src/Demo.kt:2")
        compose.onNodeWithText("取消").performClick()
        compose.runOnIdle { assertTrue(inserted.isEmpty()) }
        compose.onNodeWithText("引用").performClick()
        compose.onNodeWithTag("file-reference-note").performTextInput("review")
        compose.onNodeWithText("插入草稿").performClick()
        compose.runOnIdle { assertEquals(listOf("src/Demo.kt:2\nreview"), inserted) }
    }

    @Test
    fun citationSearchAndCopyUseTheDisplayedPhysicalLine() {
        val source = text((1..200).joinToString("\r\n") {
            when (it) {
                2 -> "First NEEDLE"
                199 -> "last needle"
                else -> "source row $it"
            }
        })
        val copies = mutableListOf<String>()
        compose.setContent {
            HapiTheme { FileSourceReader(source, "src/Demo.kt", 164) { copies += it } }
        }
        awaitText("source row 164")
        compose.onNodeWithText("source row 164").assertIsSelected()
        compose.onNodeWithText("复制位置").performClick()
        compose.onNodeWithTag("file-query").performTextInput("Needle")
        awaitText("1/2 · 第 2 行")
        awaitText("First NEEDLE")
        val first = compose.onNodeWithText("First NEEDLE", useUnmergedTree = true)
            .fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertTrue(first.spanStyles.any { it.start == 6 && it.end == 12 })
        compose.onNodeWithContentDescription("上一处匹配").performClick()
        awaitText("2/2 · 第 199 行")
        awaitText("last needle")
        compose.onNodeWithText("复制位置").performClick()
        compose.onNodeWithContentDescription("下一处匹配").performClick()
        awaitText("1/2 · 第 2 行")
        compose.runOnIdle { assertEquals(listOf("src/Demo.kt:164", "src/Demo.kt:199"), copies) }
    }

    @Test
    fun invalidCitationBlocksCopyUntilAValidJumpOnNarrowScreen() {
        val source = text((1..120).joinToString("\n") { "Row $it" })
        var copied: String? = null
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.4f)) {
                    Box(Modifier.width(320.dp).height(480.dp)) {
                        FileSourceReader(source, "Demo.kt", 900, onCite = { true }) { copied = it }
                    }
                }
            }
        }
        awaitText("第 900 行超出范围，共 120 行")
        compose.onNodeWithText("引用").assertIsDisplayed().assertIsNotEnabled()
        compose.onNodeWithText("复制位置").assertIsNotEnabled()
        compose.onNodeWithText("跳行").performClick()
        compose.onNodeWithTag("file-line-number").performTextInput("121")
        compose.onNodeWithText("跳转").assertIsNotEnabled()
        compose.onNodeWithTag("file-line-number").performTextReplacement("93")
        compose.onNodeWithText("跳转").performClick()
        awaitText("Row 93")
        compose.onNodeWithText("Row 93").assertIsSelected()
        compose.onNodeWithText("复制位置").performClick()
        compose.runOnIdle { assertEquals("Demo.kt:93", copied) }
    }

    @Test
    fun replacementSnapshotRecomputesTheQueryAndDiscardsThePreviousCursor() {
        val source = mutableStateOf(text("old\nhit\nhit"))
        compose.setContent {
            HapiTheme { FileSourceReader(source.value, "Demo.kt", null) {} }
        }
        awaitText("old")
        compose.onNodeWithTag("file-query").performTextInput("hit")
        awaitText("1/2 · 第 2 行")
        compose.onNodeWithContentDescription("下一处匹配").performClick()
        awaitText("2/2 · 第 3 行")
        compose.runOnIdle { source.value = text("current") }
        awaitText("无匹配 · 第 1 行")
        compose.onNodeWithContentDescription("下一处匹配").assertIsNotEnabled()
        compose.onNodeWithText("old").assertDoesNotExist()
        compose.onNodeWithTag("file-query").performTextReplacement("curr")
        awaitText("1/1 · 第 1 行")
    }
}
