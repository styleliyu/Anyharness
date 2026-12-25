package app.hapi.companion.feature.home

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Machine
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class QuickLaunchTest {
    private val target = DirectoryCandidate("studio", "D:/Projects/Notes", "Notes", "Studio")

    @Test fun samePathOnDifferentHostsDoesNotRedirectADraft() {
        val another = target.copy(machineId = "office")
        assertEquals(target, pickDirectory(listOf(another, target), target.key))
        assertNull(pickDirectory(listOf(another), target.key))
        assertEquals(target.key, target.copy(path = "d:\\projects\\Notes\\").key)
        assertNotEquals(target.draftKey("alpha", "codex"), another.draftKey("alpha", "codex"))
        assertNotEquals(target.draftKey("beta", "codex"), target.draftKey("alpha", "codex"))
        assertNotEquals(target.draftKey("alpha", "dsh"), target.draftKey("alpha", "codex"))
        assertNotEquals(target.copy(path = "/Apps").key, target.copy(path = "/apps").key)
    }

    @Test fun freshProjectsCanStartOnlyOnTheirOwnOnlineHost() {
        val machine = Machine("studio", "default", 1, 1, 1, true, 1, metadataVersion = 1, runnerStateVersion = 1)
        val dir = DirectoryItem(target.key, target.machineId, target.path, target.displayName, null)
        val grouping = DirectoryGroupingResult(listOf(dir), emptyMap(), emptyMap())
        assertEquals(listOf(target.key), launchDirectories(grouping, listOf(machine), null).map { it.key })
        assertTrue(launchDirectories(grouping, listOf(machine.copy(active = false)), target).isEmpty())
        assertTrue(launchDirectories(grouping, listOf(machine.copy(id = "elsewhere")), target).isEmpty())
    }

    @Test fun availableCustomAgentsRemainSelectable() {
        assertEquals(listOf("agy", "codex", "extra"), orderLaunchAgents(listOf("codex", "extra", "agy", "extra")))
    }

    @Test fun startupRejectionRetriesSameMessageOnly() = runTest {
        val calls = mutableListOf<SendMessageRequest>()
        sendOpeningMessage("  Run tests ") {
            calls += it
            if (calls.size < 3) throw ApiError(409, "control_unsettled")
        }
        assertEquals(3, calls.size)
        assertEquals("Run tests", calls.distinct().single().text)
        assertFalse(calls.first().localId.isNullOrEmpty())
    }

    @Test fun timeoutOrOtherConflictDoesNotReplay() = runTest {
        for (failure in listOf(IOException(), ApiError(409, "other"), ApiError(500))) {
            var calls = 0
            val result = runCatching { sendOpeningMessage("Build") { calls++; throw failure } }
            assertSame(failure, result.exceptionOrNull())
            assertEquals(1, calls)
        }
        sendOpeningMessage("   ") { fail("Empty first message") }
    }
}
