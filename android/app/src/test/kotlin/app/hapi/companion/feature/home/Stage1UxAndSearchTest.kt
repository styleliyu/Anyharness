package app.hapi.companion.feature.home

import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.ClipboardManager
import androidx.compose.ui.text.AnnotatedString
import app.hapi.companion.feature.chat.TranscriptExporter
import app.hapi.companion.feature.chat.blocks.QuoteInterceptingClipboardManager
import app.hapi.companion.feature.settings.QuickPromptPrefs
import app.hapi.data.store.LastSeenState
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolPermission
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.wire.SessionSearchHit
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Stage1UxAndSearchTest {

    private fun session(
        id: String,
        name: String,
        flavor: String = "codex",
        active: Boolean = true,
        thinking: Boolean = false,
        pending: Int = 0,
        updatedAt: Long = 10_000L,
        lifecycleState: String? = null,
    ) = SessionSummary(
        id = id,
        active = active,
        thinking = thinking,
        updatedAt = updatedAt,
        pendingRequestsCount = pending,
        hasConversationContent = true,
        metadata = SessionSummaryMetadata(
            name = name,
            path = "/repo/$id",
            flavor = flavor,
            lifecycleState = lifecycleState,
        ),
    )

    @Test
    fun `disconnected requests remain visible but cannot be bulk deleted`() {
        val lost = session("lost", "Disconnected", active = false, pending = 1).copy(hasConversationContent = false)
        val history = session("history", "Finished", active = false)
        assertTrue(isSubstantiveSession(lost))
        assertTrue(WorkbenchSearchMerger.isRecent(lost))
        assertFalse(WorkbenchSearchMerger.canBulkDelete(lost))
        assertFalse(WorkbenchSearchMerger.canBulkDelete(history.copy(pinned = true)))
        assertTrue(WorkbenchSearchMerger.canBulkDelete(history))
    }

    @Test
    fun `history keeps unattended work safe and separates disconnected requests`() {
        val idle = session("idle", "Idle")
        val lost = session("lost", "Lost", active = false, pending = 2)
        val empty = session("empty", "Empty", active = false).copy(hasConversationContent = false)
        val scheduled = empty.copy(id = "later", futureScheduledMessageCount = 1)
        val background = empty.copy(id = "job", backgroundTaskCount = 1)
        val archived = session("old", "Old", lifecycleState = "archived")
        val running = session("run", "Running", thinking = true)
        val pending = session("ask", "Waiting", pending = 1)
        val rows = listOf(idle, lost, empty, scheduled, background, archived, running, pending)
        assertEquals(listOf(idle, lost, scheduled, background), rows.filter(WindowPhase.HISTORY::matches))
        assertEquals("待核对", sessionDisplayStatus(lost).label)
        assertEquals("本轮结束", sessionDisplayStatus(idle).label)
        assertFalse(WorkbenchSearchMerger.canBulkDelete(scheduled))
        assertFalse(WorkbenchSearchMerger.canBulkDelete(background))
        assertTrue(rows.all { row -> WindowPhase.entries.drop(1).count { it.matches(row) } == if (isSubstantiveSession(row)) 1 else 0 })
    }

    @Test
    fun `waiting for input takes precedence over running`() {
        val waiting = session("ask", "Input", thinking = true, pending = 6)
        val running = session("run", "Build", thinking = true)
        val archived = session("old", "Archived", thinking = true, pending = 1, lifecycleState = "archived")
        val pending = WorkbenchFilterState(phase = WindowPhase.PENDING)
        assertEquals(listOf(waiting), WorkbenchSearchMerger.applyFilters(listOf(waiting, running, archived), pending, LastSeenState()))
        val filter = WorkbenchFilterState(phase = WindowPhase.RUNNING)
        assertEquals(listOf(running), WorkbenchSearchMerger.applyFilters(listOf(waiting, running), filter, LastSeenState()))
    }

    @Test
    fun `archive partition separates archived sessions cleanly and supports filters`() {
        val s1 = session("s1", "Active Codex", flavor = "codex", active = true, thinking = true, updatedAt = 100_000L)
        val s2 = session("s2", "Archived Task", flavor = "agy", active = false, updatedAt = 90_000L, lifecycleState = "archived")
        val s3 = session("s3", "Idle AGY", flavor = "agy", active = true, thinking = false, updatedAt = 80_000L)

        val (nonArchived, archived) = WorkbenchSearchMerger.partitionArchived(listOf(s1, s2, s3))
        assertEquals(listOf("s1", "s3"), nonArchived.map { it.id })
        assertEquals(listOf("s2"), archived.map { it.id })

        val runningOnly = WorkbenchSearchMerger.applyFilters(
            nonArchived,
            WorkbenchFilterState(phase = WindowPhase.RUNNING),
            LastSeenState(),
            nowMs = 105_000L,
        )
        assertEquals(listOf("s1"), runningOnly.map { it.id })

        val agyOnly = WorkbenchSearchMerger.applyFilters(
            nonArchived,
            WorkbenchFilterState(selectedFlavors = setOf("agy")),
            LastSeenState(),
            nowMs = 105_000L,
        )
        assertEquals(listOf("s3"), agyOnly.map { it.id })

        val agyAndCodex = WorkbenchSearchMerger.applyFilters(
            nonArchived,
            WorkbenchFilterState().toggleFlavor("agy").toggleFlavor("codex"),
            LastSeenState(),
            nowMs = 105_000L,
        )
        assertEquals(listOf("s1", "s3"), agyAndCodex.map { it.id })

        // Status filters combine orthogonally with selectedFlavors without mutating Agent selection
        val codexRunning = WorkbenchFilterState(selectedFlavors = setOf("codex"), phase = WindowPhase.RUNNING)
        assertEquals(setOf("codex"), codexRunning.selectedFlavors)
        assertEquals(
            listOf("s1"),
            WorkbenchSearchMerger.applyFilters(nonArchived, codexRunning, LastSeenState(), nowMs = 105_000L).map { it.id },
        )
        assertEquals(emptySet<String>(), codexRunning.toggleFlavor(null).selectedFlavors)
    }

    @Test
    fun `local metadata search merges with remote full-text hits without duplicates`() {
        val s1 = session("s1", "Router Refactor", flavor = "codex")
        val s2 = session("s2", "UI Styling", flavor = "agy")
        val local = WorkbenchSearchMerger.localMetadataMatches(listOf(s1, s2), "Router")
        assertEquals(listOf("s1"), local.map { it.id })

        val remote = listOf(
            SessionSearchHit(session = s1, source = "content", snippet = "...Router updated...", matchStart = 3, matchEnd = 9),
            SessionSearchHit(session = s2, source = "content", snippet = "...fixed Router leak...", matchStart = 9, matchEnd = 15),
        )
        val merged = WorkbenchSearchMerger.mergeLocalAndRemote(
            localMatches = local,
            remoteHits = remote,
            filter = WorkbenchFilterState(),
            readState = LastSeenState(),
        )
        assertEquals(listOf("s1", "s2"), merged.map { it.session.id })
        assertEquals("...Router updated...", merged[0].snippet)
        assertEquals("...fixed Router leak...", merged[1].snippet)
        assertTrue(merged[1].fromRemoteContent)
    }

    @Test
    fun `selection quote capture extracts text with zero OS clipboard overwrites (RL-6)`() {
        var systemWriteCount = 0
        var lastSystemText = "original-clipboard-secret"
        val fakeSystemClipboard = object : ClipboardManager {
            override fun setText(annotatedString: AnnotatedString) {
                systemWriteCount++
                lastSystemText = annotatedString.text
            }
            override fun getText(): AnnotatedString = AnnotatedString(lastSystemText)
            override fun hasText(): Boolean = true
            override fun getClip(): ClipEntry? = null
            override fun setClip(clipEntry: ClipEntry?) { systemWriteCount++ }
        }

        val proxy = QuoteInterceptingClipboardManager(fakeSystemClipboard)
        var captured: String? = null
        proxy.captureWithoutWritingSystemClipboard(
            invokeCopy = { proxy.setText(AnnotatedString("  quoted snippet  ")) },
            onCaptured = { captured = it },
        )

        assertEquals("quoted snippet", captured)
        assertEquals(0, systemWriteCount)
        assertEquals("original-clipboard-secret", lastSystemText)

        // Normal copy still passes through to the system clipboard
        proxy.setText(AnnotatedString("explicit copy"))
        assertEquals(1, systemWriteCount)
        assertEquals("explicit copy", lastSystemText)
    }

    @Test
    fun `quick prompt prefs normalize, deduplicate, bound length, and fallback to defaults`() {
        assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, QuickPromptPrefs.normalizePrompts(listOf("  ", "")))
        val normalized = QuickPromptPrefs.normalizePrompts(listOf(" 继续 ", "继续", "跑测试", "A".repeat(100)))
        assertEquals(3, normalized.size)
        assertEquals("继续", normalized[0])
        assertEquals("跑测试", normalized[1])
        assertEquals(QuickPromptPrefs.MAX_PROMPT_LENGTH, normalized[2].length)
        assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, QuickPromptPrefs.decodePrompts("invalid-json"))
    }

    @Test
    fun `in-chat search, pending approval locator, and markdown export work fast and accurately`() {
        val blocks = buildList {
            repeat(500) { i ->
                add(
                    UserTextBlock(
                        id = "u$i",
                        localId = null,
                        createdAt = i.toLong(),
                        invokedAt = i.toLong(),
                        text = "Prompt $i",
                        attachments = null,
                        status = null,
                        originalText = null,
                        meta = null,
                    ),
                )
                add(
                    AgentTextBlock(
                        id = "a$i",
                        localId = null,
                        createdAt = i.toLong(),
                        invokedAt = i.toLong(),
                        text = if (i == 420) "Found needle in block 420" else "Answer $i",
                        meta = null,
                    ),
                )
            }
            add(
                ToolCallBlock(
                    id = "t-pending",
                    localId = null,
                    createdAt = 9999L,
                    invokedAt = 9999L,
                    tool = ChatToolCall(
                        id = "call-1",
                        name = "Bash",
                        state = "running",
                        input = null,
                        createdAt = 9999L,
                        description = "Run tests",
                        permission = ToolPermission(id = "perm-1", status = "pending", presence = setOf("id", "status")),
                    ),
                    children = emptyList(),
                    meta = null,
                ),
            )
        }

        val start = System.nanoTime()
        val matches = TranscriptExporter.findMatchingBlockIndices(blocks, "needle")
        val elapsedMs = (System.nanoTime() - start) / 1_000_000L
        assertEquals(listOf(841), matches)
        assertTrue("1000+ block search took ${elapsedMs}ms (>50ms budget)", elapsedMs <= 50L)

        assertEquals(1000, TranscriptExporter.findFirstPendingApprovalIndex(blocks))

        val md = TranscriptExporter.exportToMarkdown("Test Chat", "codex", blocks.take(2))
        assertTrue(md.contains("# Test Chat"))
        assertTrue(md.contains("## 用户"))
        assertTrue(md.contains("## 助手"))
        assertFalse(md.isBlank())
    }
}
