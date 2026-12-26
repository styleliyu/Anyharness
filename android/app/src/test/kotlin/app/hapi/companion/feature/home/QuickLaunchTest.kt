package app.hapi.companion.feature.home

import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SendMessageResponse
import app.hapi.protocol.wire.Machine
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class QuickLaunchTest {
    private val target = DirectoryCandidate("studio", "D:/Projects/Notes", "Notes", "Studio")
    private val account = LaunchAccount("account-a", "team")
    private val directory = QuickDirectory(account, target, 10L)
    private val draft = directory.draftKey("codex")

    @Test fun samePathOnDifferentHostsDoesNotRedirectADraft() {
        val another = directory.copy(candidate = target.copy(machineId = "office"))
        assertEquals(directory, pickDirectory(listOf(another, directory), directory.selectionKey, null))
        assertNull(pickDirectory(listOf(another), directory.selectionKey, null))
        assertNull(pickDirectory(listOf(another), null, target))
        assertEquals(another, pickDirectory(listOf(another, directory), null, null))
        assertEquals(target.key, target.copy(path = "d:\\projects\\Notes\\").key)
        assertNotEquals(draft, another.draftKey("codex"))
        assertNotEquals(draft, directory.draftKey("dsh"))
        assertNotEquals(target.copy(path = "/Apps").key, target.copy(path = "/apps").key)
    }

    @Test fun recentAgentDraftAndReviewFollowTheAccountAndOriginalMachineRegistration() {
        val other = account.copy(key = "different-user-same-namespace")
        assertNotEquals(account.quickLastDirectoryKey, other.quickLastDirectoryKey)
        val replacement = directory.copy(machineCreatedAt = 11L)
        assertNull(pickDirectory(listOf(replacement), directory.selectionKey, target))
        for (different in listOf(
            directory.copy(account = other),
            replacement,
            directory.copy(candidate = target.copy(path = "D:/Projects/Notes:private")),
        )) {
            assertNotEquals(directory.lastAgentKey, different.lastAgentKey)
            assertNotEquals(draft, different.draftKey("codex"))
            assertNotEquals("review:$draft", "review:${different.draftKey("codex")}")
        }
        val spelling = directory.copy(candidate = target.copy(path = "d:\\PROJECTS\\notes\\", machineLabel = "Reconnected"))
        assertEquals(draft, spelling.draftKey("codex"))
        assertEquals(directory.lastAgentKey, spelling.lastAgentKey)
        val legacy = target.legacyDraftKey("https://example.test", "codex")
        assertEquals("launch:20:https://example.test:6:studio::d:/projects/notes:5:codex", legacy)
        assertNotEquals(legacy, draft)
    }

    @Test fun onlyTheOriginalOnlineMachineOwnedByTheCurrentNamespaceCanBeUsed() {
        val machine = Machine("studio", "team", 1, 10L, 2, true, 1, metadataVersion = 1, runnerStateVersion = 1)
        val other = machine.copy(namespace = "other")
        assertEquals(listOf(machine), launchMachines(account, listOf(machine, other.copy(id = "private"))))
        assertTrue(launchMachines(account, listOf(machine, other)).isEmpty())
        assertTrue(directory.matches(listOf(machine.copy(updatedAt = 100, metadataVersion = 3))))
        assertFalse(directory.matches(listOf(machine, other)))
        assertFalse(directory.matches(listOf(other)))
        assertFalse(directory.matches(listOf(machine.copy(active = false))))
        assertFalse(directory.matches(listOf(machine.copy(createdAt = 11L))))
        assertFalse(directory.matches(emptyList()))
    }

    @Test fun aKnownSessionMustAgreeWithTheChosenComputerFolderAndAgent() {
        val chosen = QuickDraftTarget(directory, "codex")
        assertTrue(chosen.acceptsSession(null, null, null))
        assertTrue(chosen.acceptsSession("studio", "d:\\projects\\NOTES\\", "codex"))
        assertFalse(chosen.acceptsSession("office", target.path, "codex"))
        assertFalse(chosen.acceptsSession("studio", "${target.path}/other", "codex"))
        assertFalse(chosen.acceptsSession("studio", target.path, "dsh"))
        val unix = chosen.copy(directory = directory.copy(candidate = target.copy(path = "/work/Private")))
        assertFalse(unix.acceptsSession("studio", "/work/private", "codex"))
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

    @Test fun missingComputerNamesAreDistinctWithoutExposingMachineIds() {
        val first = Machine("private-1", "default", 1, 1, 1, true, 1, metadataVersion = 1, runnerStateVersion = 1)
        val second = first.copy(id = "private-2")
        val machines = listOf(first, second)
        assertEquals("工作电脑", machineLabel(first, listOf(first)))
        assertNotEquals(machineLabel(first, machines), machineLabel(second, machines))
        assertFalse(machineLabel(second, machines).contains("private"))
        val selected = target.copy(machineId = second.id)
        val result = launchDirectories(DirectoryGroupingResult(emptyList(), emptyMap(), emptyMap()), machines, selected).single()
        assertEquals(selected.key, result.key)
        assertEquals(machineLabel(second, machines), result.machineLabel)
    }

    @Test fun homeActionsNeverDisplayTransportOrServerText() {
        val raw = "HTTP 500 private-host /secret/path"
        for (failure in listOf(IOException(raw), ApiError(500, raw, raw), ApiError(409, raw, raw), ApiError(403, raw, raw))) {
            val text = failure.homeActionIssue("归档")
            assertTrue(text.contains("归档"))
            assertFalse(text.contains("HTTP"))
            assertFalse(text.contains("secret"))
            assertFalse(text.contains("private-host"))
        }
        assertTrue(ApiError(403).homeActionIssue("更改置顶").contains("权限"))
        assertTrue(ApiError(409).homeActionIssue("更改置顶").contains("刷新"))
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

    @Test fun staleSelectionNeverStartsAndSwitchingAfterCreationRetainsOnlyTheOriginalReview() = runTest {
        val reviews = mutableMapOf<String, String>()
        var selection = "other"
        var created = 0
        var sent = 0
        suspend fun attempt() = submitQuickLaunch(
            draftKey = draft,
            message = "private",
            isCurrent = { selection == draft },
            create = { current ->
                assertTrue(current())
                created++
                selection = "other"
                "created"
            },
            rememberCreated = { reviews["review:$draft"] = it },
            send = { _, _ -> sent++; SendMessageResponse() },
        )
        assertTrue(runCatching { attempt() }.exceptionOrNull() is QuickSelectionChanged)
        assertEquals(0, created)
        assertTrue(reviews.isEmpty())
        selection = draft
        assertTrue(runCatching { attempt() }.exceptionOrNull() is QuickSelectionChanged)
        assertEquals(1, created)
        assertEquals(0, sent)
        assertEquals(mapOf("review:$draft" to "created"), reviews)
    }

    @Test fun retryAndSuccessfulResponseBothRecheckSelectionBeforeContinuing() = runTest {
        for (retry in listOf(true, false)) {
            var current = true
            val requests = mutableListOf<SendMessageRequest>()
            var review: String? = null
            val result = runCatching {
                submitQuickLaunch(
                    draft, "private", { current }, { "created" }, { review = it },
                ) { id, request ->
                    assertEquals("created", id)
                    assertEquals(id, review)
                    requests.add(request)
                    current = false
                    if (retry) throw ApiError(409, "configuration_unconfirmed")
                    SendMessageResponse(ok = true, sessionId = id)
                }
            }
            assertTrue(result.exceptionOrNull() is QuickSelectionChanged)
            assertEquals("private", requests.single().text)
            assertEquals("created", review)
            assertFalse(draft in launchingDrafts.value)
        }
    }

    @Test fun leavingDuringSpawnDoesNotLoseReviewOrStartDuplicateOrSendThePrompt() = runTest {
        val response = CompletableDeferred<String>()
        var currentBeforeSend = true
        var sent = 0
        var review: String? = null
        val job = launch(start = CoroutineStart.UNDISPATCHED) {
            submitQuickLaunch(
                draft, "private", { true },
                create = { current ->
                    assertTrue(current())
                    val id = response.await()
                    currentBeforeSend = current()
                    id
                },
                rememberCreated = { review = it },
                send = { _, _ -> sent++; SendMessageResponse() },
            )
        }
        job.cancel()
        assertTrue(draft in launchingDrafts.value)
        val duplicate = runCatching {
            submitQuickLaunch(draft, "", { true }, { "duplicate" }, {}, { _, _ -> SendMessageResponse() })
        }
        response.complete("original")
        job.join()
        assertTrue(duplicate.exceptionOrNull() is QuickSelectionChanged)
        assertEquals("original", review)
        assertFalse(currentBeforeSend)
        assertEquals(0, sent)
        assertFalse(draft in launchingDrafts.value)
    }

    @Test fun onlyConfirmedDeliveryToTheCreatedWindowUnlocksAutomaticOpening() = runTest {
        suspend fun deliver(response: SendMessageResponse) =
            submitQuickLaunch(draft, "hello", { true }, { "original" }, {}, { _, _ -> response })
        assertTrue(runCatching { deliver(SendMessageResponse(ok = false)) }.isFailure)
        assertTrue(runCatching { deliver(SendMessageResponse(sessionId = "elsewhere")) }.isFailure)
        assertEquals("original", deliver(SendMessageResponse(sessionId = "original")))
        var recorded: String? = null
        val blank = submitQuickLaunch(draft, "   ", { true }, { "empty" }, { recorded = it }) { _, _ ->
            error("Blank prompts must not be sent")
        }
        assertEquals("empty", blank)
        assertEquals("empty", recorded)
    }
}
