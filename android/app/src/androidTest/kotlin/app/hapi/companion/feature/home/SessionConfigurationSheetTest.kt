package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.taskwatch.HarnessPrefs
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SyncEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class SessionConfigurationSheetTest {
    @get:Rule val compose = createComposeRule()
    private val first = SessionSummary(
        id = "a", active = true, model = "gpt-6", modelReasoningEffort = "high", serviceTier = "fast",
        metadata = SessionSummaryMetadata(path = "D:/demo", name = "Build UI", flavor = "codex"),
    )
    private val second = first.copy(id = "b", metadata = first.metadata?.copy(name = "Run tests"), serviceTier = "standard")
    private val rows = mutableStateOf(listOf(first, second))
    private val opened = mutableListOf<String>()
    private val fastText = "模型 gpt-6 · 推理 高 · 服务 Fast"

    private fun awaitText(label: String) {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText(label).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
    }

    @Test fun windowMenuKeepsDetailsCollapsedAndFollowsValueChanges() {
        val inspecting = mutableStateOf(false)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                HapiTheme(darkTheme = true, dynamicColor = false) {
                    Column(Modifier.width(290.dp)) {
                        val row = rows.value.first()
                        SessionWindowRow(
                            row, unread = false, offline = false, showDirectory = true,
                            onOpen = { opened.add(row.id) }, onWatch = {}, onTogglePin = {},
                            onConfiguration = { inspecting.value = true },
                        )
                        if (inspecting.value) SessionConfigurationDialog(row) { inspecting.value = false }
                    }
                }
            }
        }
        compose.onNodeWithText(fastText).assertDoesNotExist()
        compose.onNodeWithContentDescription("更多操作").performClick()
        compose.onNodeWithText("会话设置").performClick()
        awaitText(fastText)
        compose.onNodeWithText("窗口编号 a").assertDoesNotExist()
        compose.onNodeWithText("窗口详情").performScrollTo().performClick()
        compose.onNodeWithText("目录 D:/demo").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("窗口编号 a").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("收起窗口详情").performScrollTo().performClick()
        compose.onNodeWithText("窗口编号 a").assertDoesNotExist()
        compose.runOnIdle {
            rows.value = listOf(first.copy(model = "Bearer private-value", serviceTier = null, modelReasoningEffort = null))
        }
        awaitText("暂无可显示的设置")
        compose.onNodeWithText(fastText).assertDoesNotExist()
        compose.onNodeWithText("private-value", substring = true).assertDoesNotExist()
        compose.onNodeWithText("关闭").performClick()
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun workbenchMenuOpensLocalSearchAndOnlyTheSelectedWindowIsOpened() {
        val inspecting = mutableStateOf(false)
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                WorkbenchFilters(
                    filter = WorkbenchFilterState(), flavors = listOf(null to "全部", "codex" to "Codex"),
                    focusCounts = emptyMap(), unreadCount = 0, markReadEnabled = false,
                    cleanupCount = 0, cleanupEnabled = false, searching = false, onAgent = {}, onFocus = {},
                    onUnread = {}, onTime = {}, onClear = {}, onMarkRead = {}, onCleanup = {},
                    onConfigurations = { inspecting.value = true },
                )
                if (inspecting.value) {
                    SessionConfigurationSheet(rows.value, onOpen = { opened.add(it.id) }, onDismiss = { inspecting.value = false })
                }
            }
        }
        compose.onNodeWithContentDescription("更多筛选和列表操作，全部时间").performClick()
        compose.onNodeWithText("会话设置").performClick()
        awaitText(fastText)
        compose.onNode(hasSetTextAction()).performTextReplacement("gpt-6 HIGH fast")
        awaitText("当前筛选内的未归档窗口 · 1 / 2")
        compose.onNodeWithText("Run tests").assertDoesNotExist()
        compose.runOnIdle { rows.value = listOf(first.copy(serviceTier = null), second) }
        awaitText("没有匹配的会话设置。")
        compose.onNodeWithContentDescription("清除设置搜索").performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("标准")
        awaitText("Run tests")
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
        compose.onNodeWithText("Run tests").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("b"), opened) }
    }

    private fun showLocalList() {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.5f)) {
                HapiTheme(dynamicColor = false) {
                    Column(Modifier.width(290.dp)) {
                        SessionConfigurationList(rows.value) { opened.add(it.id) }
                    }
                }
            }
        }
    }

    private fun click(label: String) {
        awaitText(label)
        compose.onNodeWithText(label).performScrollTo().performClick()
    }

    @Test fun localTextAndExactConditionsCombineAndCanBeReplacedOrClearedOnNarrowScreens() {
        rows.value = listOf(
            first, second, first.copy(id = "c", model = "gpt-6-pro", modelReasoningEffort = "xhigh"),
            first.copy(id = "d", model = "another"),
        )
        showLocalList()
        compose.onNode(hasSetTextAction()).performTextReplacement("gpt-6")
        awaitText("当前筛选内的未归档窗口 · 3 / 4")
        click("服务")
        click("Fast · 2 个窗口")
        awaitText("当前筛选内的未归档窗口 · 2 / 4")
        click("模型")
        click("gpt-6 · 1 个窗口")
        awaitText("当前筛选内的未归档窗口 · 1 / 4")
        click("推理")
        click("高 · 1 个窗口")
        click("服务 Fast")
        compose.onNodeWithText("Fast · 1 个窗口").assertIsSelected()
        click("标准 · 1 个窗口")
        awaitText("服务 标准")
        click("服务 标准")
        compose.onNodeWithText("不限服务").performClick()
        awaitText("当前筛选内的未归档窗口 · 2 / 4")
        compose.onNodeWithText("模型 gpt-6").assertExists()
        compose.onNodeWithText("推理 高").assertExists()
        click("重置本机筛选")
        awaitText("当前筛选内的未归档窗口 · 4 / 4")
        compose.onNodeWithContentDescription("清除设置搜索").assertDoesNotExist()
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun unreportedExcludesHiddenValuesAndRemainsRemovableAfterALiveUpdate() {
        rows.value = listOf(
            first.copy(serviceTier = null), second.copy(serviceTier = "Bearer private"),
            first.copy(id = "c", serviceTier = "x".repeat(35)),
        )
        showLocalList()
        click("服务")
        compose.onNodeWithText("另有 2 个窗口", substring = true).assertExists()
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()
        compose.onNodeWithText("未上报 · 1 个窗口")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "没有上报服务"))
        click("未上报 · 1 个窗口")
        awaitText("当前筛选内的未归档窗口 · 1 / 3")
        compose.runOnIdle { rows.value = listOf(first) + rows.value.drop(1) }
        awaitText("当前筛选内的未归档窗口 · 0 / 3")
        click("服务 未上报")
        compose.onNodeWithText("未上报 · 0 个窗口").assertIsSelected()
        click("Fast · 1 个窗口")
        compose.onNode(hasSetTextAction()).performTextReplacement("unmatched")
        awaitText("当前筛选内的未归档窗口 · 0 / 3")
        compose.onNodeWithContentDescription("清除设置搜索").performClick()
        awaitText("当前筛选内的未归档窗口 · 1 / 3")
        compose.onNodeWithText("服务 Fast").assertExists()
        click("重置本机筛选")
        awaitText("当前筛选内的未归档窗口 · 3 / 3")
        compose.runOnIdle { assertTrue(opened.isEmpty()) }
    }

    @Test fun largePickerKeepsTypedLookupAndExactSelectionDuringMessageReordering() {
        val sessions = List(1_000) {
            first.copy(id = "$it", model = "model-$it", metadata = first.metadata?.copy(name = "窗口 $it"))
        }
        rows.value = sessions
        showLocalList()
        click("模型")
        awaitText("查找选项")
        compose.onNodeWithTag("configuration-option-query").performTextReplacement("MODEL-987")
        awaitText("model-987 · 1 个窗口")
        compose.runOnIdle { rows.value = sessions.asReversed().map { it.copy(updatedAt = 1200) } }
        click("model-987 · 1 个窗口")
        awaitText("当前筛选内的未归档窗口 · 1 / 1000")
        compose.runOnIdle {
            rows.value = sessions.map {
                if (it.id == "987") it.copy(metadata = it.metadata?.copy(name = "收到新消息")) else it
            }
        }
        compose.onNodeWithText("模型 model-987")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "精确匹配，点按更改或移除"))
        compose.onNodeWithContentDescription("清除设置搜索").assertDoesNotExist()
        click("收到新消息")
        compose.runOnIdle { assertEquals(listOf("987"), opened) }
    }

    private fun withSessionHub(source: List<SessionSummary>, block: (HubGraph) -> Unit) {
        val hub = HubGraph(
            hubUrl = "https://127.0.0.1:1", pairingRevision = 1,
            credentialStore = InMemoryCredentialStore(), authEvents = { _, _ -> },
            context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext,
        )
        try {
            val now = System.currentTimeMillis()
            for (row in source) {
                val metadata = checkNotNull(row.metadata)
                val session = Session(
                    id = row.id, namespace = "settings-test", seq = 1, createdAt = now, updatedAt = now,
                    hasConversationContent = true, active = row.active, thinking = false, thinkingAt = now,
                    metadataVersion = 1, agentStateVersion = 1,
                    metadata = SessionMetadata(
                        metadata.path, "laptop", name = metadata.name, machineId = "local", flavor = metadata.flavor,
                    ),
                    model = row.model, modelReasoningEffort = row.modelReasoningEffort, serviceTier = row.serviceTier,
                )
                hub.sessionStore.applySessionEvent(
                    SseSubscriptionKey.Global,
                    SyncEvent.SessionAdded(sessionId = row.id, data = HapiJson.encodeToJsonElement(Session.serializer(), session)),
                )
            }
            block(hub)
        } finally {
            hub.close()
        }
    }

    @Test fun directoryMenusInspectRunningAndStoppedRowsAndDismissWhenTheDirectoryChanges() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val flavor = HarnessPrefs(context).selectedAgentFlavors().firstOrNull() ?: "codex"
        val running = first.copy(metadata = first.metadata?.copy(flavor = flavor))
        val stopped = second.copy(active = false, metadata = second.metadata?.copy(path = "D:/history", flavor = flavor))
        val selected = mutableStateOf<String?>(directoryKey("local", "D:/demo"))
        withSessionHub(listOf(running, stopped)) { hub ->
            compose.setContent {
                HapiTheme(dynamicColor = false) {
                    DirectoriesTab(
                        hub, searchQuery = "", selectedDirectoryKey = selected.value,
                        onSelectDirectoryKey = { selected.value = it }, onOpenSession = { opened.add(it) },
                        onWatchSession = {}, onNewWindowInDirectory = { _, _, _ -> },
                    )
                }
            }
            awaitText("Build UI")
            compose.onNodeWithContentDescription("更多操作").performClick()
            compose.onNodeWithText("会话设置").performClick()
            awaitText(fastText)
            compose.runOnIdle { selected.value = directoryKey("local", "D:/history") }
            click("已停止历史窗口 (1)")
            compose.onNodeWithText(fastText).assertDoesNotExist()
            awaitText("Run tests")
            compose.onNodeWithContentDescription("更多操作").performClick()
            compose.onNodeWithText("会话设置").performClick()
            awaitText("模型 gpt-6 · 推理 高 · 服务 标准")
            compose.runOnIdle { selected.value = directoryKey("local", "D:/demo") }
            awaitText("Build UI")
            compose.onNodeWithText("会话设置").assertDoesNotExist()
            compose.runOnIdle { assertTrue(opened.isEmpty()) }
        }
    }

    @Test fun switcherShowsExplicitFieldsOnlyOnDemandOrWhenMatched() {
        val modelOnly = second.copy(model = "gemini-fast-high", modelReasoningEffort = null, serviceTier = null)
        withSessionHub(listOf(first, modelOnly)) { hub ->
            compose.setContent {
                HapiTheme(dynamicColor = false) {
                    WindowSwitcher(
                        hub, "a", onDismiss = {}, onSelect = { opened.add(it) }, onFiles = {},
                        onChanges = {}, onResults = {}, onNew = {},
                    )
                }
            }
            awaitText("Build UI")
            compose.onNodeWithText("会话设置 · $fastText").assertDoesNotExist()
            compose.onNodeWithText("会话设置").performClick()
            awaitText("会话设置 · $fastText")
            compose.onNodeWithText("会话设置").performClick()
            compose.onNode(hasSetTextAction()).performTextReplacement("Fast")
            awaitText("会话设置 · $fastText")
            compose.onNodeWithText("Run tests").assertDoesNotExist()
            compose.runOnIdle { assertTrue(opened.isEmpty()) }
        }
    }
}
