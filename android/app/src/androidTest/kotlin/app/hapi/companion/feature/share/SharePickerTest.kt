package app.hapi.companion.feature.share

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.R
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.api.ApiError
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.SessionListStore
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.ReopenSessionResponse
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

private class PickerSessions : SessionListStore {
    override val sessions = MutableStateFlow(listOf(
        SessionSummary("active", true, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = "Active target", path = "/repo/active")),
        SessionSummary("stopped", false, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = "Stopped target", path = "/repo/stopped")),
    ))
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override suspend fun fullResync() {}
    override fun applySessionEvent(scope: SseSubscriptionKey, event: SyncEvent) {}
    override suspend fun setPinMode(sessionId: String, mode: String): Unit = error("not a picker action")
    override suspend fun archiveSession(sessionId: String): Unit = error("not a picker action")
    override suspend fun renameSession(sessionId: String, name: String): Unit = error("not a picker action")
    override suspend fun deleteSession(sessionId: String): Unit = error("not a picker action")
    override suspend fun reopenSession(sessionId: String): ReopenSessionResponse = error("use the gateway")
}

private class PickerMachines : MachineListStore {
    override val machines = MutableStateFlow<List<Machine>>(emptyList())
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override fun applyMachineEvent(event: SyncEvent.MachineUpdated) {}
}

class SharePickerTest {
    @get:Rule val compose = createComposeRule()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private var reopens = 0
    private var switched: String? = null
    @Volatile private var failure: Exception? = null
    private val controller = ShareTargetController(object : ShareSessionGateway {
        override suspend fun isActive(sessionId: String): Boolean {
            failure?.let { throw it }
            return sessionId == "active"
        }
        override suspend fun reopen(sessionId: String): String { reopens++; return "replacement" }
    }, scope)
    private val picker = PickerSessions()
    private val sessions = SessionListViewModel(picker, PickerMachines(), LastSeenStore(scope), scope)
    private var batch by mutableStateOf(PendingShare("batch", 1, "shared caption", emptyList()))

    private fun mount(first: String = "https://first.example") {
        compose.setContent {
            HapiTheme {
                ShareScreen(batch, first, listOf(first, "https://second.example"),
                    sessions, controller, onSwitchHub = { switched = it }, onRetryFile = {},
                    onRemoveFile = { id -> batch = batch.copy(files = batch.files.filterNot { it.id == id }) }, onCancel = {})
            }
        }
        compose.waitUntil(45_000) { sessions.uiState.value.rows.size == 2 }
    }

    @After fun cleanup() { scope.cancel() }

    @Test fun stoppedTargetNeedsExplicitConfirmationAndUsesTheReturnedId() {
        mount()
        compose.onNodeWithTag("share-session-stopped").performClick()
        compose.waitUntil(45_000) { controller.state.value.confirmSessionId != null }
        compose.onNodeWithText(context.getString(R.string.share_restore_message)).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.share_target_name, "Stopped target")).assertIsDisplayed()
        compose.onNodeWithText("/repo/stopped").assertIsDisplayed()
        assertEquals(0, reopens)
        compose.onNodeWithText(context.getString(R.string.share_restore_confirm)).performClick()
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals("replacement", controller.state.value.resolvedSessionId)
        assertEquals(1, reopens)
    }

    @Test fun failedFileBlocksSelectionUntilTheUserRemovesIt() {
        batch = batch.copy(files = listOf(SharedFile("file", "content://source", "bad.pdf", status = SharedFileStatus.Unreadable)))
        mount()
        compose.onNodeWithText("bad.pdf").assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.share_unreadable)).assertIsDisplayed()
        compose.onNodeWithText("content://source", substring = true).assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.share_retry)).assertIsEnabled()
        compose.onNodeWithTag("share-session-active").assertIsNotEnabled()
        compose.onNodeWithText(context.getString(R.string.share_remove)).performClick()
        compose.onNodeWithTag("share-session-active").assertIsEnabled().performClick()
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals("active", controller.state.value.resolvedSessionId)
        assertEquals(0, reopens)
    }

    @Test fun permissionFailureNamesTheTargetAndKeepsOriginalCaptionForRetry() {
        val text = "用户原文 HTTP 500"
        batch = batch.copy(text = text)
        failure = ApiError(403, "access_denied", """{"error":"private-server-detail"}""")
        mount("https://private-user:private-key@first.example:9443?token=private-query")
        compose.onNodeWithText("first.example:9443").assertIsDisplayed()
        compose.onNodeWithText("private-", substring = true).assertDoesNotExist()
        compose.onNodeWithTag("share-session-active").performClick()
        compose.waitUntil(45_000) { controller.state.value.failedSessionId == "active" }
        compose.onNodeWithText(context.getString(R.string.share_target_name, "Active target")).assertIsDisplayed()
        compose.onNodeWithText("/repo/active").assertIsDisplayed()
        compose.onNodeWithText("权限", substring = true).assertExists()
        compose.onNodeWithText("private-", substring = true).assertDoesNotExist()
        compose.onNodeWithText(text).assertIsDisplayed()
        failure = null
        compose.onNodeWithText(context.getString(R.string.share_retry)).performScrollTo().performClick()
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId == "active" }
        assertEquals(text, batch.text)
        assertEquals(0, reopens)
    }

    @Test fun untitledDestinationNeverUsesTheSessionReferenceForItsLabel() {
        val anonymous = SessionSummary("private-id", false, hasConversationContent = true)
        picker.sessions.value = listOf(picker.sessions.value.first(), anonymous)
        mount()
        compose.onNodeWithText("未命名窗口").assertExists()
        compose.onNodeWithText("private-", substring = true).assertDoesNotExist()
        compose.onNodeWithTag("share-session-private-id").performScrollTo().performClick()
        compose.waitUntil(45_000) { controller.state.value.confirmSessionId == "private-id" }
        compose.onNodeWithText(context.getString(R.string.share_target_name, "未命名窗口")).assertIsDisplayed()
        compose.onNodeWithText("private-", substring = true).assertDoesNotExist()
        assertEquals(0, reopens)
    }

    @Test fun pickerOffersPairedHubsAndExistingSessionSearch() {
        mount()
        compose.onNodeWithTag("share-hub").performClick()
        compose.onNodeWithText("second.example").performClick()
        compose.runOnIdle { assertEquals("https://second.example", switched) }
        compose.onNodeWithTag("share-search").performTextInput("Stopped")
        compose.waitUntil(45_000) { sessions.uiState.value.rows.size == 1 }
        compose.onNodeWithTag("share-session-stopped").assertIsDisplayed()
        assertEquals("stopped", sessions.uiState.value.rows.single().id)
    }
}
