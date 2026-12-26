package app.hapi.companion.feature.home

import app.hapi.companion.feature.directorybrowser.RemoteDirectoryPath
import app.hapi.protocol.wire.MachineDirectoryEntry
import app.hapi.protocol.wire.MachineListDirectoryResponse
import kotlin.coroutines.cancellation.CancellationException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class MachineFolderListingTest {
    @Test
    fun uncBreadcrumbsStopAtTheShareAndKeepTheHostIntact() {
        for (root in listOf("\\\\server\\共享", "\\\\2001-db8--12.ipv6-literal.net\\共享", "//files/共享")) {
            val repo = RemoteDirectoryPath.join(root, "仓库 🌱")
            val leaf = RemoteDirectoryPath.join(repo, "src")
            val trail = machineFolderBreadcrumbs(leaf)
            assertEquals(listOf(root, repo, leaf), trail.map { it.path })
            assertEquals(listOf(root, "仓库 🌱", "src"), trail.map { it.label })
            assertEquals(listOf(root), machineFolderBreadcrumbs(root).map { it.path })
        }
    }

    @Test
    fun parentOfFirstFolderIsAnAbsoluteRootOnBothPlatforms() {
        assertEquals(listOf("/", "/home"), machineFolderBreadcrumbs("/home").map { it.path })
        assertEquals(listOf("D:\\", "D:\\仓库\\"), machineFolderBreadcrumbs("D:\\仓库\\").map { it.path })
        assertEquals(listOf("C:/", "C:/工作"), machineFolderBreadcrumbs("C:/工作").map { it.path })
        assertEquals("仓库", machineFolderBreadcrumbs("D:\\仓库\\").last().label)
    }

    @Test
    fun readFailureOrMissingPayloadCannotBeConfusedWithAnEmptyListing() = runTest {
        for (response in listOf(
            MachineListDirectoryResponse(success = true),
            MachineListDirectoryResponse(success = false, entries = emptyList(), error = "EACCES"),
        )) {
            assertEquals(MachineFolderListing.Failed, readMachineFolders({ true }) { response })
        }
        assertEquals(MachineFolderListing.Failed, readMachineFolders({ true }) { error("raw host path") })
        val empty = readMachineFolders({ true }) { MachineListDirectoryResponse(true, emptyList()) }
        assertTrue(assertIs<MachineFolderListing.Loaded>(empty).folders.isEmpty())
    }

    @Test
    fun preservesMetadataAndAllFoldersBeyondTheFileSearchLimit() = runTest {
        val git = MachineDirectoryEntry("项目 🚀", "directory", isGitRepo = true)
        val entries = buildList {
            add(git)
            add(MachineDirectoryEntry("broken-link", "other"))
            add(MachineDirectoryEntry("notes.txt", "file"))
            repeat(501) { add(MachineDirectoryEntry("z$it", "directory")) }
            add(MachineDirectoryEntry("Beta", "directory"))
            add(MachineDirectoryEntry("alpha", "directory"))
        }
        val result = readMachineFolders({ true }) { MachineListDirectoryResponse(true, entries) }
        val folders = assertIs<MachineFolderListing.Loaded>(result).folders
        assertEquals(504, folders.size)
        assertEquals(listOf("alpha", "Beta"), folders.take(2).map { it.name })
        assertEquals(git, folders.single { it.name == git.name })
    }

    @Test
    fun rechecksTheSelectionBeforeAndAfterTheRemoteRead() = runTest {
        var calls = 0
        val before = readMachineFolders({ false }) {
            calls++
            MachineListDirectoryResponse(true, emptyList())
        }
        assertEquals(MachineFolderListing.SelectionChanged, before)
        assertEquals(0, calls)
        var current = true
        val after = readMachineFolders({ current }) {
            calls++
            current = false
            MachineListDirectoryResponse(true, emptyList())
        }
        assertEquals(MachineFolderListing.SelectionChanged, after)
        assertEquals(1, calls)
    }

    @Test
    fun switchingAwayPropagatesCancellation() = runTest {
        assertFailsWith<CancellationException> {
            readMachineFolders({ true }) { throw CancellationException("navigation") }
        }
    }
}
