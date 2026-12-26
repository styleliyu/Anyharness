package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.emptyPreferences
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.sse.ConnectionState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class WindowFollowUpsTest {
    @get:Rule val compose = createComposeRule()
    private val scope = CoroutineScope(Dispatchers.Default + SupervisorJob())
    private val owner = MutableStateFlow<String?>("main")
    private val connection = MutableStateFlow(ConnectionState(ConnectionState.Phase.Connected, epoch = 1))
    private val row = SessionSummary(
        id = "build", active = false, hasConversationContent = true,
        metadata = SessionSummaryMetadata(name = "Build UI", path = "/demo", flavor = "codex"),
    )
    private val sessions = MutableStateFlow(listOf(row))
    private val storage = object : DataStore<Preferences> {
        override val data = MutableStateFlow(emptyPreferences())
        override suspend fun updateData(transform: suspend (Preferences) -> Preferences): Preferences =
            transform(data.value).also { data.value = it }
    }
    @Volatile private var editedAt = 1_800_000_000_000L
    private val store = FollowUpStore(storage, "https://test.invalid", scope, owner, connection, sessions, { owner.value }) { editedAt }
    private var opened = 0
    private var openedId: String? = null
    private val finding = mutableStateOf(false)

    @After fun clean() { scope.cancel() }

    private fun mount(scale: Float = 1f) {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                HapiTheme(dynamicColor = false) {
                    val followUps = rememberWindowFollowUps(store) {}
                    val windows by sessions.collectAsState()
                    if (finding.value) {
                        FollowUpFinder(
                            windows, followUps,
                            onOpenWindow = { expected, selected ->
                                val valid = store.isCurrent(expected) && expected.matchesWindow(selected, sessions.value)
                                if (valid) {
                                    finding.value = false
                                    openedId = selected.id
                                    opened++
                                }
                                valid
                            },
                            onDismiss = { finding.value = false },
                        )
                    } else Box(Modifier.width(290.dp)) {
                        if (windows.isNotEmpty()) {
                            SessionWindowRow(
                                row, unread = true, offline = false, showDirectory = true,
                                onOpen = { opened++ }, onWatch = {}, onTogglePin = {},
                                followUp = followUps.action(row),
                            )
                        } else if (row.id in followUps.ids) {
                            TextButton(onClick = { followUps.viewMarked(row.id, null) }) { Text("查看跟进") }
                        }
                    }
                }
            }
        }
        awaitState { it.loaded && it.connectedEpoch == 1L }
    }

    private fun awaitState(condition: (FollowUpState) -> Boolean) {
        compose.waitUntil(10_000) { condition(store.state.value) }
        compose.waitForIdle()
    }

    private fun start() {
        compose.onNodeWithContentDescription("更多操作").performClick()
        compose.onNodeWithText("稍后跟进").performClick()
    }

    private fun save(note: String) {
        start()
        if (note.isNotEmpty()) compose.onNode(hasSetTextAction()).performTextReplacement(note)
        compose.onNodeWithText("保存跟进").performClick()
        awaitState { it.entries[row.id]?.note == note }
    }

    private fun findOne() {
        compose.runOnIdle { finding.value = true }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("查找跟进 · 1").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun narrowRowKeepsNotesPrivateUntilExplicitOpenAndNeverOpensTheSession() {
        mount(scale = 1.5f)
        save("private note")
        compose.onNodeWithText("private note").assertDoesNotExist()
        compose.onNodeWithContentDescription("查看跟进").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("x".repeat(161))
        compose.onNodeWithText("保存备注").assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextReplacement("revised")
        compose.onNodeWithText("保存备注").performClick()
        awaitState { it.entries[row.id]?.note == "revised" }
        compose.onNodeWithText("revised").assertDoesNotExist()
        compose.onNodeWithContentDescription("查看跟进").performClick()
        compose.onNodeWithText("完成跟进").performClick()
        compose.onNodeWithText("返回").performClick()
        compose.onNode(hasSetTextAction()).assertTextContains("revised")
        compose.onNodeWithText("完成跟进").performClick()
        compose.onNodeWithText("确认完成").performClick()
        awaitState { it.entries.isEmpty() }
        compose.onNodeWithContentDescription("查看跟进").assertDoesNotExist()
        assertEquals(0, opened)
    }

    @Test fun lostConnectionLocksEditsAndSwitchingAccountHidesTheNote() {
        mount()
        save("private note")
        compose.onNodeWithContentDescription("查看跟进").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("pending")
        connection.value = ConnectionState(ConnectionState.Phase.Backoff)
        awaitState { it.loaded && it.connectedEpoch == null }
        compose.onNodeWithText("保存备注").assertDoesNotExist()
        compose.onNodeWithText("关闭").performClick()
        compose.onNodeWithContentDescription("查看跟进").performClick()
        compose.onNodeWithText("private note").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithText("完成跟进").assertDoesNotExist()
        owner.value = "other"
        awaitState { it.loaded && it.namespace == "other" }
        compose.onNodeWithText("private note").assertDoesNotExist()
        compose.onNodeWithContentDescription("查看跟进").assertDoesNotExist()
        compose.onNodeWithContentDescription("更多操作").performClick()
        compose.onNodeWithText("稍后跟进").assertDoesNotExist()
    }

    @Test fun noNoteRequiredAndMissingWindowCanStillBeCompleted() {
        mount()
        save("")
        sessions.value = emptyList()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("查看跟进").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("查看跟进").performClick()
        compose.onNodeWithText("未添加备注").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithText("完成跟进").performClick()
        compose.onNodeWithText("确认完成").performClick()
        awaitState { it.entries.isEmpty() }
        compose.onNodeWithText("查看跟进").assertDoesNotExist()
    }

    @Test fun finderShowsLocalEditTimeAndOpensOnlyTheMarkedWindowWithoutCompletingTheNote() {
        mount(scale = 1.5f)
        save("old note")
        editedAt += 3_600_000L
        compose.onNodeWithContentDescription("查看跟进").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("private location")
        compose.onNodeWithText("保存备注").performClick()
        awaitState { it.entries[row.id]?.note == "private location" }
        val saved = store.state.value
        findOne()
        compose.onNodeWithTag("follow-up-local-query").performTextReplacement("LOCATION")
        compose.onNodeWithText("跟进更新 ${formatActivityTime(editedAt)}").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("private location").assertDoesNotExist()
        compose.onNodeWithText("打开窗口").performScrollTo().performClick()
        compose.onNodeWithTag("follow-up-local-query").assertDoesNotExist()
        assertEquals(1, opened)
        assertEquals(row.id, openedId)
        assertEquals(saved, store.state.value)
    }

    @Test fun staleClicksCannotOpenAfterDirectoryAccountOrConnectionChanges() {
        mount()
        save("private note")
        findOne()
        fun retainedClick() = checkNotNull(
            compose.onNodeWithText("打开窗口").fetchSemanticsNode().config[SemanticsActions.OnClick].action,
        )
        val previousDirectory = retainedClick()
        compose.runOnIdle {
            sessions.value = listOf(row.copy(metadata = row.metadata!!.copy(path = "/different")))
            previousDirectory()
        }
        compose.onNodeWithText("窗口、账号或连接已变化，请重新核对。").assertExists()
        val previousConnection = retainedClick()
        compose.runOnIdle {
            connection.value = ConnectionState(ConnectionState.Phase.Connected, epoch = 2)
            previousConnection()
        }
        awaitState { it.loaded && it.connectedEpoch == 2L }
        val previousAccount = retainedClick()
        compose.runOnIdle {
            owner.value = "other"
            previousAccount()
        }
        awaitState { it.loaded && it.namespace == "other" }
        compose.onNodeWithText("打开窗口").assertDoesNotExist()
        assertEquals(0, opened)
    }

    @Test fun offlineOrMissingRowsKeepNoteInspectionWithoutOfferingNavigation() {
        mount()
        save("private note")
        sessions.value = emptyList()
        findOne()
        compose.onNodeWithText("暂不可用").assertExists()
        compose.onNodeWithText("本机跟进").assertExists()
        compose.onNodeWithText("窗口 …build").assertDoesNotExist()
        compose.onNodeWithText(followUpUpdatedLabel(editedAt)).assertExists()
        compose.onNodeWithText("打开窗口").assertDoesNotExist()
        compose.runOnIdle {
            finding.value = false
            sessions.value = listOf(row)
            connection.value = ConnectionState(ConnectionState.Phase.Backoff)
        }
        awaitState { it.loaded && it.connectedEpoch == null }
        findOne()
        compose.onNodeWithText("打开窗口").assertDoesNotExist()
        compose.onNodeWithText("Build UI").performScrollTo().performClick()
        compose.onNodeWithText("private note").assertIsDisplayed()
        assertEquals(0, opened)
    }

    @Test fun narrowResultKeepsTheTitleAboveTheSeparateOpenAction() {
        val title = "为大字号窄屏保留完整的标题宽度"
        var viewed = 0
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.6f)) {
                HapiTheme(dynamicColor = false) {
                    Box(Modifier.width(248.dp)) {
                        FollowUpResult(FollowUpMatch(row.id, title, "demo", editedAt), { viewed++ }, { opened++ })
                    }
                }
            }
        }
        val heading = compose.onNodeWithText(title, useUnmergedTree = true).getUnclippedBoundsInRoot()
        val action = compose.onNodeWithText("打开窗口").getUnclippedBoundsInRoot()
        assertTrue(heading.right - heading.left >= 200.dp)
        assertTrue(action.top >= heading.bottom)
        compose.onNodeWithText(title).performClick()
        assertEquals(1, viewed)
        assertEquals(0, opened)
        compose.onNodeWithText("打开窗口").performClick()
        assertEquals(1, viewed)
        assertEquals(1, opened)
    }

    @Test fun privateFinderHidesTheNoteUntilOpeningAnArchivedItemAndKeepsTheOriginalSessionClosed() {
        mount(scale = 1.5f)
        val note = "private location Alpha"
        save(note)
        compose.runOnIdle {
            sessions.value = listOf(row.copy(metadata = row.metadata!!.copy(name = "Archived build", lifecycleState = "archived")))
            finding.value = true
        }
        fun query() = compose.onNodeWithTag("follow-up-local-query")
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Archived build").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("仅看有备注的跟进").performClick()
        query().performTextReplacement("LOCATION")
        compose.onNodeWithText("查找跟进 · 1").assertIsDisplayed()
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()
        query().performTextReplacement("other")
        compose.onNodeWithText("查找跟进 · 0").assertIsDisplayed()
        compose.onNodeWithContentDescription("清空本机查找").performClick()
        query().performTextReplacement("archived")
        compose.onNodeWithContentDescription("仅看已归档或暂不可用的跟进").performClick()
        compose.onNodeWithText("打开窗口").assertDoesNotExist()
        compose.onNodeWithText("Archived build").performScrollTo().performClick()
        compose.onNodeWithText(note).assertIsDisplayed()
        compose.onNodeWithText("完成跟进").performClick()
        compose.onNodeWithText("确认完成").performClick()
        awaitState { it.entries.isEmpty() }
        compose.onNodeWithText(note).assertDoesNotExist()
        compose.onNodeWithText("查找跟进 · 0").assertIsDisplayed()
        compose.onNodeWithText("关闭").performClick()
        compose.runOnIdle { finding.value = true }
        assertEquals("", query().fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        compose.onNodeWithContentDescription("全部跟进").assertIsSelected()
        assertEquals(0, opened)
    }
}
