package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionNavigatorTest {
    private fun row(name: String, time: Long, machine: String = "a", path: String = "D:/Repo") = SessionSummary(
        id = name, active = true, updatedAt = time, contentRevision = time,
        metadata = SessionSummaryMetadata(name = name, path = path, machineId = machine, flavor = "codex"),
    )
    private val ask = row("Ask", 8).copy(pendingRequestsCount = 2, thinking = true)
    private val run = row("Run", 12, path = "d:/repo/").copy(thinking = true)
    private val idle = row("Notes", 15)
    private val seen = LastSeenState(lastSeen = mapOf(idle.id to 15))
    private val rows = listOf(idle, run, ask, idle.copy(id = "archive", metadata = idle.metadata?.copy(lifecycleState = "archived")))

    @Test fun activityAndStatusUseIndependentOrder() {
        assertEquals(listOf(ask, run, idle), navigatorRows(rows, seen, NavigatorMode.WINDOWS))
        assertEquals(listOf(idle, run, ask), navigatorRows(rows, seen, NavigatorMode.ACTIVITY))
        assertEquals(listOf(run, ask), navigatorRows(rows, seen, NavigatorMode.UNREAD))
        assertEquals(listOf(run), navigatorRows(rows, seen, NavigatorMode.UNREAD, "RU"))
    }

    @Test fun currentDirectoryRespectsMachineAndPath() {
        val all = rows + row("other", 21, "b") + row("child", 20, path = "D:/Repo/nested")
        assertEquals(listOf(ask, run, idle), navigatorRows(all, seen, NavigatorMode.WINDOWS, directory = ask))
        assertEquals(emptyList<SessionSummary>(), navigatorRows(all, seen, NavigatorMode.WINDOWS, directory = ask.copy(metadata = null)))
    }

    @Test fun unknownTitlesStayPrivateOutsideConfirmationsAndStillMatchTheOldSearch() {
        val unnamed = idle.copy(id = "d926ff63-private", metadata = null)
        assertEquals("未命名窗口", sessionShortTitle(unnamed))
        assertTrue(confirmationTitle(unnamed).contains("d926ff63"))
        assertFalse(confirmationTitle(unnamed).contains("private"))
        assertEquals(listOf(unnamed), navigatorRows(listOf(unnamed), seen, NavigatorMode.WINDOWS, "D926ff63"))
        assertEquals("Repo", sessionShortTitle(unnamed.copy(metadata = idle.metadata?.copy(name = null))))
        assertEquals("Notes", sessionShortTitle(idle))
        assertFalse(matchesSessionTitle(unnamed.copy(metadata = idle.metadata), "d926ff63"))
    }

    @Test fun agentNamesAndExistingShortcutsBothFindTheSameWindows() {
        val agy = ask.copy(metadata = ask.metadata?.copy(flavor = "agy"))
        val deepSeek = idle.copy(metadata = idle.metadata?.copy(flavor = "dsh"))
        fun matches(term: String) = navigatorRows(listOf(agy, deepSeek), seen, NavigatorMode.ACTIVITY, term)
        assertEquals("Antigravity", agentFilterLabel("agy", "AGY"))
        assertEquals("DeepSeek", agentFilterLabel("dsh", "DSH"))
        assertEquals("My Team", agentFilterLabel("custom", "My Team"))
        for (term in listOf("AGY", "antigravity")) assertEquals(listOf(agy), matches(term))
        for (term in listOf("dsh", "DeepSeek")) assertEquals(listOf(deepSeek), matches(term))
    }
}
