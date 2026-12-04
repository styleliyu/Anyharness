package app.hapi.companion.feature.home

import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MachineMetadata
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectoryGroupingTest {

    private fun makeProject(
        id: String,
        path: String,
        displayName: String = path.substringAfterLast('\\').substringAfterLast('/'),
        visibility: String = "visible",
        machineId: String = "m-1",
    ) = HarnessProject(
        projectId = id,
        machineId = machineId,
        path = path,
        displayName = displayName,
        visibility = visibility,
        revision = 1,
        createdAt = 1000L,
        updatedAt = 1000L,
    )

    private fun makeSession(
        id: String,
        path: String,
        machineId: String = "m-1",
        flavor: String = "agy",
        workspaceKind: String? = null,
        active: Boolean = true,
    ) = SessionSummary(
        id = id,
        active = active,
        hasConversationContent = true,
        updatedAt = 2000L,
        metadata = SessionSummaryMetadata(
            name = "Session $id",
            path = path,
            machineId = machineId,
            flavor = flavor,
            workspaceKind = workspaceKind,
        ),
    )

    private fun makeMachine(
        id: String = "m-1",
        workspaceRoots: List<String> = emptyList(),
        happyHomeDir: String? = null,
    ) = Machine(
        id = id,
        namespace = "default",
        seq = 1,
        createdAt = 1000L,
        updatedAt = 1000L,
        active = true,
        activeAt = 1000L,
        metadata = MachineMetadata(
            host = "DEV-WIN",
            platform = "win32",
            happyCliVersion = "0.7.0",
            workspaceRoots = workspaceRoots,
            happyHomeDir = happyHomeDir,
        ),
        metadataVersion = 1,
        runnerStateVersion = 1,
    )

    @Test
    fun `longest-prefix assigns child session ONLY to child directory and excludes removed projects`() {
        val parentProj = makeProject("p-parent", "D:\\Work\\MonoRepo", "MonoRepo")
        val childProj = makeProject("p-child", "D:\\Work\\MonoRepo\\packages\\app", "app")
        val removedProj = makeProject("p-removed", "D:\\Work\\GhostRepo", "GhostRepo", visibility = "removed")

        val parentSession = makeSession("s-parent", "D:\\Work\\MonoRepo\\README.md")
        val childSession = makeSession("s-child", "D:\\Work\\MonoRepo\\packages\\app\\src")

        val result = buildDirectoryGrouping(
            projects = listOf(parentProj, childProj, removedProj),
            sessions = listOf(parentSession, childSession),
            machines = listOf(makeMachine()),
        )

        // Removed project is never surfaced as a ghost card
        assertFalse(result.directories.any { it.project?.projectId == "p-removed" })

        val parentKey = directoryKey("m-1", parentProj.path)
        val childKey = directoryKey("m-1", childProj.path)

        assertEquals(listOf("s-parent"), result.sessionsByDir[parentKey]?.map { it.id })
        assertEquals(listOf("s-child"), result.sessionsByDir[childKey]?.map { it.id })
    }

    @Test
    fun `POSIX root slash and empty path edge cases behave safely without blank names`() {
        assertEquals("/", normalizeDirectoryPath("/"))
        assertEquals("", normalizeDirectoryPath(""))
        assertEquals("", normalizeDirectoryPath("   "))
        assertEquals("C:/", normalizeDirectoryPath("C:\\"))

        assertTrue(isPathWithinDirectory("/var/log", "/"))
        assertFalse(isPathWithinDirectory("", "/"))
        assertFalse(isPathWithinDirectory("/var/log", ""))

        val slashSession = makeSession("s-root", "/")
        assertEquals("/", sessionDirectoryName(slashSession))

        val emptySession = makeSession("s-empty", "")
        assertNull(sessionDirectoryPath(emptySession))
        assertNull(sessionDirectoryName(emptySession))
    }

    @Test
    fun `scratch sessions route exclusively to dedicated scratch group without polluting project cards`() {
        val scratchDir = "C:\\Users\\dev\\.anyharness\\scratch"
        val repoDir = "D:\\AIdeas\\AnyHarness"
        val machine = makeMachine(
            workspaceRoots = listOf(repoDir, scratchDir),
            happyHomeDir = "C:\\Users\\dev\\.anyharness\\hub",
        )
        val proj = makeProject("p-1", repoDir, "AnyHarness")

        val unboundAgy = makeSession("s-unbound", "", flavor = "agy", workspaceKind = "scratch")
        val scratchDirCodex = makeSession("s-scratch-dir", scratchDir, flavor = "codex")
        val repoSession = makeSession("s-repo", repoDir, flavor = "dsh")

        assertEquals(scratchDir, resolveMachineScratchRoot(machine, setOf(repoDir)))

        val result = buildDirectoryGrouping(
            projects = listOf(proj),
            sessions = listOf(unboundAgy, scratchDirCodex, repoSession),
            machines = listOf(machine),
        )

        // Project list contains the real project + dedicated scratch group (never raw "scratch" folder card)
        assertEquals(2, result.directories.size)
        val scratchItem = result.directories.first { it.isScratch }
        assertEquals(SCRATCH_DIRECTORY_KEY, scratchItem.key)
        assertEquals(SCRATCH_DIRECTORY_TITLE, scratchItem.displayName)
        assertEquals(scratchDir, scratchItem.path)

        val scratchIds = result.sessionsByDir[SCRATCH_DIRECTORY_KEY]?.map { it.id }?.toSet()
        assertEquals(setOf("s-unbound", "s-scratch-dir"), scratchIds)

        val repoIds = result.sessionsByDir[directoryKey("m-1", repoDir)]?.map { it.id }
        assertEquals(listOf("s-repo"), repoIds)
    }
}
