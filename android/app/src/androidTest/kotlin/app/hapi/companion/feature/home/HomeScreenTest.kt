package app.hapi.companion.feature.home

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.ime
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.HapiApp
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.SessionListStore
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SyncEvent
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.awaitCancellation
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test

class HomeScreenTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val hub = HubGraph(
        hubUrl = "https://127.0.0.1:1", pairingRevision = 1,
        credentialStore = InMemoryCredentialStore(), authEvents = { _, _ -> },
        context = context.applicationContext,
    )

    @Volatile private var imeVisible = false
    /** Compose's reported IME inset height, captured next to [imeVisible] for diagnostics. */
    @Volatile private var composeImeBottom = -1

    @Before fun configureWindow() {
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(
                if (Build.VERSION.SDK_INT >= 30) WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                else WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE,
            )
        }
    }

    @After fun cleanup() { hub.close() }

    private fun seedSessions() {
        val now = System.currentTimeMillis()
        val flavor = HarnessPrefs(context).selectedAgentFlavors().firstOrNull() ?: "codex"
        fun add(id: String, title: String, ageHours: Long, running: Boolean = false) {
            val updated = now - ageHours * 3_600_000L
            val session = Session(
                id = id, namespace = "home-test", seq = 1, createdAt = updated, updatedAt = updated,
                hasConversationContent = true, active = running, thinking = running, thinkingAt = updated,
                metadataVersion = 1, agentStateVersion = 1,
                metadata = SessionMetadata("/repo/$id", "laptop", name = title, machineId = "laptop", flavor = flavor),
            )
            hub.sessionStore.applySessionEvent(
                SseSubscriptionKey.Global,
                SyncEvent.SessionAdded(sessionId = id, data = HapiJson.encodeToJsonElement(Session.serializer(), session)),
            )
        }
        add("build", "Build API", 1)
        add("fix", "Fix Android", 2)
        add("research", "Research", 48)
        add("run", "Running task", 1, running = true)
    }

    @OptIn(ExperimentalLayoutApi::class)
    @Composable
    private fun Content() {
        val showingKeyboard = WindowInsets.isImeVisible
        val imeBottom = WindowInsets.ime.getBottom(LocalDensity.current)
        SideEffect {
            imeVisible = showingKeyboard
            composeImeBottom = imeBottom
        }
        CompositionLocalProvider(LocalAppGraph provides (context.applicationContext as HapiApp).appGraph) {
            HapiTheme(dynamicColor = false) {
                HomeScreen(
                    hubGraph = hub,
                    activeHubUrl = hub.hubUrl,
                    pairedHubs = listOf(hub.hubUrl),
                    onSwitchHub = {}, onPairAnotherHub = {}, onSignOut = {}, onOpenSession = {},
                )
            }
        }
    }

    private fun mount() {
        seedSessions()
        compose.setContent { Content() }
        compose.onNodeWithContentDescription(label(R.string.sessions_search_open)).assertIsDisplayed()
    }

    private fun label(id: Int) = context.getString(id)
    private fun history() = compose.onNode(
        hasText("历史", substring = true) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab),
    )
    private fun timeFilter(label: String) = compose.onNodeWithContentDescription("更多筛选和列表操作，$label")

    // Send a real Back event: dispatching straight to the activity skips the
    // IME's pre-IME handling, which dismisses the keyboard before app callbacks.
    private fun pressBack() {
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
    }

    private fun platformImeVisible(): Boolean {
        var visible = false
        compose.runOnUiThread {
            // On API 29 the decor sees IME insets that ADJUST_RESIZE consumes
            // before they reach Compose. Observe the actual window instead.
            visible = ViewCompat.getRootWindowInsets(compose.activity.window.decorView)
                ?.isVisible(WindowInsetsCompat.Type.ime()) == true
        }
        return visible
    }

    /**
     * Wait for a named phase and, on timeout, report which phase stalled plus
     * the IME signals observed by both Compose and the platform (tiann/hapi#2253).
     * The behaviour under test is unchanged; only the failure message is.
     */
    private fun awaitPhase(phase: String, condition: () -> Boolean) {
        try {
            compose.waitUntil(PHASE_TIMEOUT_MS) { condition() }
        } catch (timeout: ComposeTimeoutException) {
            throw AssertionError("Timed out after ${PHASE_TIMEOUT_MS}ms: $phase (${imeState()})", timeout)
        }
    }

    private fun imeState(): String {
        val insets = ViewCompat.getRootWindowInsets(compose.activity.window.decorView)
        val keyboard = when (compose.activity.resources.configuration.keyboard) {
            Configuration.KEYBOARD_NOKEYS -> "nokeys"
            Configuration.KEYBOARD_QWERTY -> "qwerty"
            Configuration.KEYBOARD_12KEY -> "12key"
            else -> "other"
        }
        return "sdk=${Build.VERSION.SDK_INT}, " +
            "composeIsImeVisible=$imeVisible, " +
            "compatIsVisible=${insets?.isVisible(WindowInsetsCompat.Type.ime())}, " +
            "imeInsetBottom=${insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom}, " +
            "composeImeBottom=$composeImeBottom, " +
            "keyboard=$keyboard, " +
            "softInputMode=${compose.activity.window.attributes.softInputMode}"
    }

    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("screenshots") != "true") return
        compose.waitForIdle()
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        File(context.getExternalFilesDir(null), "toolbar-$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun closingSearchClearsTheQueryAndKeepsPhaseAndTimeFilters() {
        mount()
        capture("normal")
        compose.onNodeWithText("Running task").assertIsDisplayed()
        history().performClick()
        timeFilter("全部时间").performClick()
        compose.onNodeWithText("近 24 小时").performClick()
        compose.onNodeWithText("历史窗口 · 2").assertIsDisplayed()
        compose.onNodeWithTag("home-search-input").assertDoesNotExist()
        compose.onNodeWithContentDescription(label(R.string.sessions_search_open)).performClick()
        compose.onNodeWithTag("home-search-input").performTextInput("Build")
        compose.onNodeWithText("搜索结果 · 1").assertIsDisplayed()
        compose.onNodeWithText("Build API").assertIsDisplayed()
        compose.onNodeWithText("Fix Android").assertDoesNotExist()
        capture("search")
        compose.onNodeWithContentDescription(label(R.string.sessions_search_close)).performClick()
        compose.onNodeWithTag("home-search-input").assertDoesNotExist()
        history().assertIsSelected()
        timeFilter("近 24 小时").assertIsSelected()
        compose.onNodeWithText("历史窗口 · 2").assertIsDisplayed()
        compose.onNodeWithText("Fix Android").assertIsDisplayed()
        compose.onNodeWithText("Running task").assertDoesNotExist()
        compose.onNodeWithText("Research").assertDoesNotExist()
    }

    @Test fun singleMachineStillOffersTimeFilteringAndReset() {
        mount()
        history().performClick()
        compose.onNodeWithText("历史窗口 · 3").assertIsDisplayed()
        timeFilter("全部时间").assertIsNotSelected().performClick()
        compose.onNodeWithText("近 24 小时").performClick()
        compose.onNodeWithText("历史窗口 · 2").assertIsDisplayed()
        compose.onNodeWithText("Research").assertDoesNotExist()
        timeFilter("近 24 小时").assertIsSelected().performClick()
        compose.onNodeWithText("近 24 小时").assertIsSelected()
        compose.onNodeWithText("全部时间").performClick()
        timeFilter("全部时间").assertIsNotSelected()
        history().assertIsSelected()
        compose.onNodeWithText("历史窗口 · 3").assertIsDisplayed()
        compose.onNodeWithText("Research").assertIsDisplayed()
    }

    @Test fun searchExpansionAndQuerySurviveStateRestoration() {
        seedSessions()
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Content() }
        compose.onNodeWithContentDescription(label(R.string.sessions_search_open)).performClick()
        compose.onNodeWithTag("home-search-input").performTextInput("Build")
        compose.onNodeWithTag("home-search-input").assertTextEquals("Build")
        compose.onNodeWithText("搜索结果 · 1").assertIsDisplayed()
        restoration.emulateSavedInstanceStateRestore()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("home-search-input").fetchSemanticsNodes().singleOrNull()
                ?.config?.get(SemanticsProperties.EditableText)?.text == "Build"
        }
        compose.onNodeWithTag("home-search-input").assertIsDisplayed().assertTextEquals("Build")
        compose.onNodeWithText("搜索结果 · 1").assertIsDisplayed()
        compose.onNodeWithText("Build API").assertIsDisplayed()
        compose.onNodeWithContentDescription(label(R.string.sessions_search_close)).performClick()
        compose.onNodeWithTag("home-search-input").assertDoesNotExist()
        compose.onNodeWithText("Running task").assertIsDisplayed()
        compose.onNodeWithText("历史窗口 · 3").assertIsDisplayed()
    }

    @Test fun backDismissesKeyboardBeforeSearchAndImeSearchKeepsTheQuery() {
        mount()
        compose.onNodeWithContentDescription(label(R.string.sessions_search_open)).performClick()
        compose.onNodeWithTag("home-search-input").performTextInput("Build")
        awaitPhase("IME appears after opening search") { platformImeVisible() }
        pressBack()
        awaitPhase("IME hides after Back") { !platformImeVisible() }
        compose.onNodeWithTag("home-search-input").assertIsDisplayed().assertTextEquals("Build")

        compose.onNodeWithTag("home-search-input").performClick()
        awaitPhase("IME appears after re-focusing the search field") { platformImeVisible() }
        compose.onNodeWithTag("home-search-input").performImeAction()
        awaitPhase("IME hides after the IME Search action") { !platformImeVisible() }
        compose.onNodeWithTag("home-search-input").assertIsDisplayed().assertTextEquals("Build")
        pressBack()
        awaitPhase("search closes once the keyboard is already hidden") {
            compose.onAllNodesWithTag("home-search-input").fetchSemanticsNodes().isEmpty()
        }
        compose.onNodeWithTag("home-search-input").assertDoesNotExist()
        compose.onNodeWithContentDescription(label(R.string.sessions_search_open)).assertIsDisplayed()
    }

    @Test fun entryRefreshCancelsOnExitAndRefreshesOnceOnReturn() {
        val calls = CopyOnWriteArrayList<String>()
        val visible = mutableStateOf(true)
        val sessions = object : SessionListStore by hub.sessionStore {
            override suspend fun refresh() {
                calls += "sessions"
                if (calls.size == 1) {
                    try {
                        awaitCancellation()
                    } finally {
                        calls += "cancelled"
                    }
                }
            }
        }
        val machines = object : MachineListStore by hub.machineStore {
            override suspend fun refresh() { calls += "machines" }
        }
        compose.setContent { if (visible.value) HomeEntryRefresh(sessions, machines) }
        compose.waitUntil(10_000) { "sessions" in calls }
        compose.runOnIdle { visible.value = false }
        compose.waitUntil(10_000) { "cancelled" in calls }
        compose.runOnIdle { visible.value = true }
        compose.waitUntil(10_000) { "machines" in calls }
        assertEquals(listOf("sessions", "cancelled", "sessions", "machines"), calls)
    }

    @Test fun entryRefreshSkipsMachinesAfterSessionFailureAndRetriesNewStores() {
        val calls = CopyOnWriteArrayList<String>()
        val sessions = object : SessionListStore by hub.sessionStore {
            override suspend fun refresh() {
                calls += "failed sessions"
                error("offline")
            }
        }
        val replacement = object : SessionListStore by hub.sessionStore {
            override suspend fun refresh() { calls += "new sessions" }
        }
        val machines = object : MachineListStore by hub.machineStore {
            override suspend fun refresh() {
                calls += "machines"
                error("unavailable")
            }
        }
        val current = mutableStateOf<SessionListStore>(sessions)
        compose.setContent { HomeEntryRefresh(current.value, machines) }
        compose.waitUntil(10_000) { "failed sessions" in calls }
        compose.runOnIdle { current.value = replacement }
        compose.waitUntil(10_000) { "machines" in calls }
        compose.waitForIdle()
        assertEquals(listOf("failed sessions", "new sessions", "machines"), calls)
    }

    private companion object {
        const val PHASE_TIMEOUT_MS = 10_000L
    }
}
