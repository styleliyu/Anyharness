package app.hapi.companion.feature.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.home.QuickPromptChip
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class PromptLibraryPreviewTest {
    @get:Rule val compose = createComposeRule()

    private val inserted = mutableListOf<String>()
    private val directory = mutableStateOf<PromptScope?>(PromptScope("hub", "team", "pc", "D:/Work"))
    private val prompt = mutableStateOf(SavedPrompt("one", "检查", "检查 {{模块}} 并验证 {{模块}}"))

    private fun render() {
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.5f)) {
                    Column(Modifier.width(288.dp).height(340.dp)) {
                        PromptLibraryPreview(
                            prompt.value, directory.value, deleting = false, saving = false,
                            onDelete = { error("unexpected delete") }, onEditOrCancel = { error("unexpected edit") },
                            onInsert = { inserted += it },
                        )
                    }
                }
            }
        }
    }

    @Test fun repeatedFieldsShowOneInputAndOnlyInsertTheReviewedTextOnClick() {
        render()
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(1)
        compose.onNodeWithText("插入").assertIsDisplayed().assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("目录")
        val expected = "检查 目录 并验证 目录"
        compose.onNodeWithText(expected).performScrollTo().assertIsDisplayed()
        compose.runOnIdle { assertTrue(inserted.isEmpty()) }
        compose.onNodeWithText("插入").assertIsDisplayed().assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(listOf(expected), inserted) }
    }

    @Test fun insertOriginalIgnoresEvenPartiallyFilledValues() {
        prompt.value = SavedPrompt("two", "", "用 {{工具}} 审阅 {{模块}}")
        render()
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(2)[0].performTextInput("测试")
        compose.onNodeWithText("插入").assertIsNotEnabled()
        compose.onNodeWithText("插入原文").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(listOf(prompt.value.body), inserted) }
    }

    @Test fun valuesNeverFollowAGlobalPromptToANewTargetOrAnotherPrompt() {
        render()
        compose.onNode(hasSetTextAction()).performTextInput("上次输入")
        compose.onNodeWithText("插入").assertIsEnabled()
        compose.runOnIdle { directory.value = directory.value?.copy(namespace = "second") }
        compose.onNodeWithText("插入").assertIsNotEnabled()
        compose.onNodeWithText(prompt.value.body).assertExists()
        compose.onNode(hasSetTextAction()).performTextInput("再次输入")
        compose.onNodeWithText("插入").assertIsEnabled()
        compose.runOnIdle { prompt.value = prompt.value.copy(id = "another") }
        compose.onNodeWithText("插入").assertIsNotEnabled()
        compose.onNodeWithText(prompt.value.body).assertExists()
        compose.runOnIdle { assertTrue(inserted.isEmpty()) }
    }

    @Test fun onlyTemplatesOpenTheFormFromQuickLaunch() {
        var opened = 0
        compose.setContent {
            HapiTheme {
                Column {
                    listOf("继续", "检查 {{模块}}").forEach { body ->
                        QuickPromptChip(
                            prompt = SavedPrompt("id", "", body), enabled = true,
                            onInsert = { inserted += it }, onFill = { opened++ },
                        )
                    }
                }
            }
        }
        compose.onNodeWithText("继续").performClick()
        compose.runOnIdle {
            assertEquals(0, opened)
            assertEquals(listOf("继续"), inserted)
        }
        compose.onNodeWithText("检查 {{模块}}").performClick()
        compose.runOnIdle {
            assertEquals(1, opened)
            assertEquals(listOf("继续"), inserted)
        }
    }
}
