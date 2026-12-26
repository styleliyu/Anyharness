package app.hapi.companion.feature.files

import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.WorktreeMetadata
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class FileWorkspaceTest {
    private val tree = WorktreeMetadata("/repo", "topic", "topic", "/repo-topic", 10L)
    private val metadata = SessionSummaryMetadata(path = "/repo-topic", machineId = "m", worktree = tree)
    private val row = SessionSummary("s", true, metadata = metadata)
    private val detail = Session(
        id = row.id, namespace = "n", seq = 1, createdAt = 1, updatedAt = 1, active = true,
        metadata = SessionMetadata(metadata.path, "host", machineId = "m", worktree = tree),
        metadataVersion = 1, agentStateVersion = 1, thinking = false, thinkingAt = 0,
    )

    @Test fun `shared previews require a known account and a consistent checkout`() {
        fun resolve(summary: SessionSummary? = row, session: Session? = detail, ns: String? = "n") =
            fileWorkspace("https://hub", ns, summary, session)
        val scope = assertNotNull(resolve())
        assertEquals(scope, resolve(session = null))
        assertEquals(scope, resolve(row.copy(updatedAt = 12, active = false, metadataVersion = 2)))
        assertNull(resolve(ns = null))
        assertNull(resolve(summary = null))
        assertNull(resolve(session = detail.copy(namespace = "foreign")))
        assertNull(resolve(session = detail.copy(id = "other")))
        assertNull(resolve(row.copy(metadata = metadata.copy(path = "/another"))))
        assertNull(resolve(row.copy(metadata = metadata.copy(machineId = null))))
        assertNull(resolve(row.copy(metadata = metadata.copy(machineId = "elsewhere"))))
        assertNull(resolve(row.copy(metadata = metadata.copy(worktree = tree.copy(branch = "other")))))
    }

    @Test fun `cache keys separate accounts hosts and checkouts including separator characters`() {
        val target = assertNotNull(fileWorkspace("https://hub", "n", row, detail))
        val variants = listOf(
            target, target.copy(hubUrl = "https://other"), target.copy(namespace = "b"),
            target.copy(sessionId = "t"), target.copy(machineId = "m2"), target.copy(path = "/repo"),
            target.copy(worktree = null), target.copy(worktree = tree.copy(createdAt = 11)),
            target.copy(namespace = "n|extra"), target.copy(sessionId = "extra|s"),
        )
        assertEquals(variants.size, variants.map { it.cacheScope }.distinct().size)
        assertEquals(target.cacheScope, target.copy().cacheScope)
    }
}
