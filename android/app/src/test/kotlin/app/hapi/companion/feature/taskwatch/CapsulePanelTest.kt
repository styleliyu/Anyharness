package app.hapi.companion.feature.taskwatch

import app.hapi.companion.feature.chat.samePendingRequest
import app.hapi.protocol.wire.AgentState
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.QueueControl
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.WorktreeMetadata
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

class CapsulePanelTest {
    private val target = SessionMetadata(path = "/repo", host = "devbox", machineId = "m-1", flavor = "codex")
    private val command = AgentStateRequest("CodexBash", buildJsonObject { put("command", "git status") })
    private val question = AgentStateRequest("request_user_input")
    private val session = Session(
        id = "window", namespace = "account", seq = 1, createdAt = 1, updatedAt = 1, active = true,
        metadata = target, metadataVersion = 3,
        agentState = AgentState(requests = mapOf("first" to command, "second" to question)),
        agentStateVersion = 4, thinking = false, thinkingAt = 0,
    )

    @Test fun `a single command stays compact and complete even across long lines`() {
        val command = "  git status --short\n" + "long ".repeat(300) + " end  "
        for (key in listOf("command", "cmd")) {
            assertEquals(command, capsuleApprovalArguments(buildJsonObject { put(key, command) }))
        }
        assertEquals(command, capsuleApprovalArguments(JsonPrimitive(command)))
        assertEquals("未提供参数", capsuleApprovalArguments(JsonNull))
    }

    @Test fun `the command cannot mask other arguments or the actual target`() {
        val args = buildJsonObject {
            put("command", "git diff")
            put("cmd", "git diff --cached")
            put("cwd", "D:/work/feature")
            putJsonObject("permissions") {
                put("network", true)
                put("reason", "need access")
            }
        }
        val text = capsuleApprovalArguments(args)
        assertTrue(text.startsWith("git diff\n"))
        assertEquals(JsonObject(args - "command").toString(), text.substringAfter('\n'))
        val change = buildJsonObject {
            put("file_path", "/repo/app.kt")
            put("old_string", "before")
            put("new_string", "after")
        }
        assertEquals(change.toString(), capsuleApprovalArguments(change))
    }

    @Test fun `location uses the full current path and distinguishes a separate worktree`() {
        val tree = WorktreeMetadata("/base", "feature", "tree", worktreePath = "/actual/tree")
        val metadata = SessionMetadata(path = "/chosen", host = "devbox", worktree = tree)
        assertEquals("devbox · /chosen · 分支 feature · 工作树 /actual/tree", capsuleApprovalLocation(metadata))
        assertEquals("devbox · /actual/tree · 分支 feature", capsuleApprovalLocation(metadata.copy(path = "/actual/tree")))
        assertEquals("目录未知", capsuleApprovalLocation(null))
    }

    @Test fun `a live session without a host label still identifies the machine and complete directory`() {
        val path = "/repo/" + "subfolder/".repeat(50) + "feature"
        val metadata = target.copy(host = " ", path = path)
        assertEquals("m-1 · $path", capsuleApprovalLocation(metadata))
        assertNull(capsuleApprovalProblem(session.copy(metadata = metadata), "window", "account", 1, ready = true))
    }

    @Test fun `an old ready flag cannot authorize a stopped unknown or disconnected target`() {
        fun issue(detail: Session?) = capsuleApprovalProblem(detail, "window", "account", 1, ready = true)
        assertNull(issue(session))
        assertNotNull(issue(null))
        assertNotNull(issue(session.copy(id = "other")))
        assertNotNull(issue(session.copy(namespace = "other")))
        assertNotNull(issue(session.copy(active = false)))
        assertNotNull(issue(session.copy(metadata = null)))
        for (invalid in listOf(
            target.copy(lifecycleState = "archived"), target.copy(lifecycleState = "stopped"),
            target.copy(machineId = null), target.copy(machineId = " "), target.copy(path = " "),
        )) {
            assertNotNull(issue(session.copy(metadata = invalid)))
        }
        val control = QueueControl(1, "auto", "syncing", "runtime")
        assertNotNull(issue(session.copy(queueControl = control)))
        assertNull(issue(session.copy(queueControl = control.copy(phase = "synced"))))
        assertNotNull(capsuleApprovalProblem(session, "window", null, 1, ready = true))
        assertNotNull(capsuleApprovalProblem(session, "window", "account", null, ready = true))
        assertNotNull(capsuleApprovalProblem(session, "window", "account", 1, ready = false))
    }

    @Test fun `switching requests allows the same question after another request is resolved`() {
        val latest = session.copy(
            metadata = target.copy(name = "renamed"), metadataVersion = 4,
            agentState = AgentState(requests = mapOf("second" to question)), agentStateVersion = 5,
        )
        assertTrue(samePendingRequest(session, latest, "second", 1, 1))
        assertFalse(samePendingRequest(session, latest, "first", 1, 1))
        assertFalse(samePendingRequest(session, latest, "second", 1, null))
        assertFalse(samePendingRequest(session, latest, "second", 1, 2))
    }

    @Test fun `recheck rejects a changed session target or command even with the same request id`() {
        fun matches(latest: Session?) = samePendingRequest(session, latest, "first", 1, 1)
        assertTrue(matches(session))
        assertFalse(matches(null))
        assertFalse(matches(session.copy(id = "other")))
        assertFalse(matches(session.copy(namespace = "other")))
        assertFalse(matches(session.copy(createdAt = 5)))
        assertFalse(matches(session.copy(metadataVersion = 2)))
        assertFalse(matches(session.copy(agentStateVersion = 3)))
        for (changed in listOf(
            target.copy(host = "new"), target.copy(machineId = "m-2"), target.copy(path = "/other"),
            target.copy(worktree = WorktreeMetadata("/repo", "other", "tree")), target.copy(flavor = "agy"),
        )) {
            assertFalse(matches(session.copy(metadata = changed, metadataVersion = 4)))
        }
        val replacement = command.copy(arguments = buildJsonObject { put("command", "git diff") })
        assertFalse(matches(session.copy(
            agentState = AgentState(requests = mapOf("first" to replacement)), agentStateVersion = 5,
        )))
    }
}
