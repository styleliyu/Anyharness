package app.hapi.companion.feature.home

import app.hapi.companion.ui.components.CLIPBOARD_TEXT_LIMIT
import app.hapi.protocol.wire.AgentActivityResponse
import app.hapi.protocol.wire.AgentActivitySession
import app.hapi.protocol.wire.AgentActivityTurn
import app.hapi.protocol.wire.AgentActivityWait
import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SummaryText
import java.io.File
import java.time.ZoneOffset
import kotlin.random.Random
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ComputerActivityTest {
    private fun turn(start: Long, end: Long?) = AgentActivityTurn(start, end, "idle", "agent")
    private fun waiting(start: Long, end: Long?, kind: String = "input") = AgentActivityWait(start, end, kind, "tool")
    private val sample = AgentActivitySession(
        id = "build", title = "Build UI", machineId = "a", machineName = "Studio", flavor = "codex",
        path = "D:/Repo/App", turns = listOf(turn(1, 11)), waits = emptyList(),
    )
    private fun namedSession(name: String) = SessionSummary(
        id = sample.id, active = true,
        metadata = SessionSummaryMetadata(name = name, path = "D:/Repo/App", machineId = "a"),
    )

    @Test fun unnamedWindowsUseTheLeafOrAStableReportNumberWithoutExposingIds() {
        val rows = listOf(
            sample.copy(id = "session-secret", title = "窗口 session-", path = "D:/", turns = listOf(turn(0, 8))),
            sample.copy(id = "folder", title = null, path = """D:\private\Repo\""", turns = listOf(turn(9, 12))),
            sample.copy(id = "third", title = null, path = null, turns = listOf(turn(5, 6))),
        )
        val review = AgentActivityResponse(0, 12, 12, rows).computerActivity()
        assertEquals(listOf("Repo", "窗口 2", "窗口 3"), review.windows.map { it.title })
        assertEquals("窗口 2", review.select("", ActivityOrder.EXECUTION).windows.first().title)
        assertEquals("窗口 3", review.select("窗口 3").windows.single().title)
        val folder = review.select("D:/private").windows.single()
        assertEquals("Repo", folder.directory?.name)
        assertEquals("Studio", folder.directory?.machine)
        assertEquals("D:/private/Repo/", folder.directory?.path)
        assertFalse(checkNotNull(review.handoff(emptyList(), false)).text.contains("Repo"))
    }

    @Test fun embeddedMachineSessionAndPathLabelsAreHiddenEvenWhenTheSameNameIsKnown() {
        val title = "Build UI (2) 2026/12/26"
        val rows = listOf(
            sample.copy(title = title),
            sample.copy(id = "private-1", title = "整理 private-1"),
            sample.copy(id = "private-2", title = "来自 device-a", machineId = "device-a", machineName = "device-a"),
            sample.copy(id = "private-3", title = "处理 thread-123", agentSessionId = "thread-123"),
            sample.copy(id = "private-4", title = "更新 D:\\other\\demo"),
            sample.copy(id = "private-5", title = "更新 /home/test/project"),
        )
        val known = rows.map { row ->
            SessionSummary(
                id = row.id, active = true,
                metadata = SessionSummaryMetadata(name = row.title, path = "D:/Repo/App", machineId = row.machineId),
            )
        }
        val review = AgentActivityResponse(0, 12, 12, rows).computerActivity()
        assertEquals(title, review.windows.single { it.id == "build" }.title)
        assertEquals("Studio", review.windows.single { it.id == "build" }.machine)
        assertNull(review.windows.single { it.id == "private-2" }.machine)
        assertTrue(review.windows.filterNot { it.id == "build" }.all { it.title == "App" && it.suppliedTitle == null })
        assertFalse(checkNotNull(review.handoff(known, true)).text.contains(title))
        val shared = checkNotNull(review.handoff(known, false)).text
        assertTrue(shared.contains(title))
        for (privateValue in listOf("private-", "thread-123", "device-a", "D:", "/home/", "Studio", "App")) {
            assertFalse(shared.contains(privateValue))
        }
    }

    @Test fun directoryFocusMatchesOnlyTheSelectedMachineAndCompleteDirectory() {
        val sessions = listOf(
            sample,
            sample.copy(id = "same", path = """d:\repo\App\""", waits = listOf(waiting(2, 5))),
            sample.copy(id = "other-machine", machineId = "b"),
            sample.copy(id = "nested", path = "D:/Repo/App/android"),
            sample.copy(id = "sibling", path = "D:/Repo/App2"),
            sample.copy(id = "legacy", machineId = null),
            sample.copy(id = "missing", path = "   "),
        )
        val snapshot = AgentActivityResponse(0, 100, 100, sessions).computerActivity()
        val focus = checkNotNull(snapshot.windows.single { it.id == sample.id }.directory)
        val result = snapshot.select("", ActivityOrder.WAITING, directory = focus)
        assertEquals(listOf("same", "build"), result.windows.map { it.id })
        assertTrue(result.filtered)
        assertEquals(listOf("same"), snapshot.select("ui", waitingOnly = true, directory = focus).windows.map { it.id })
        assertTrue(snapshot.select("android", directory = focus).windows.isEmpty())
        assertNull(snapshot.windows.single { it.id == "legacy" }.directory)
        assertNull(snapshot.windows.single { it.id == "missing" }.directory)
        val posix = result.windows.first().copy(path = "/home/Repo")
        assertFalse(checkNotNull(posix.directory).includes(posix.copy(path = "/home/repo")))
        assertNull(posix.copy(path = "relative/project").directory)
        assertNull(posix.copy(path = "//shared/folder").directory)
        assertFalse(checkNotNull(posix.copy(path = "D:/").directory).includes(posix.copy(path = "D:")))
        assertEquals(sessions.size, snapshot.select("").windows.size)
    }

    @Test fun sharedHubFixtureProducesTheExpectedPerWindowSummary() {
        val raw = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
            .resolve("activity/turns-and-waits.json").readText()
        val response = HapiJson.parseToJsonElement(raw).jsonObject.getValue("response")
        val rows = HapiJson.decodeFromJsonElement(AgentActivityResponse.serializer(), response).computerActivity().windows
        assertEquals(listOf("session-1", "session-2"), rows.map { it.id })
        assertEquals(listOf(4_000L, 2_000L), rows.map { it.executionMs })
        assertEquals(listOf(4_000L, 0L), rows.map { it.waitingMs })
        assertEquals("服务重启", rows.last().turns.single().ending)
        assertTrue(rows.last().title.isNotBlank())
    }

    @Test fun onlyCountsWaitsInsideTurnsAndClipsOpenIntervalsAtSnapshot() {
        val session = sample.copy(
            turns = listOf(turn(100, 200), turn(340, null), turn(420, 460), turn(220, 220), turn(250, 230)),
            waits = listOf(
                waiting(325, 365), waiting(160, 180), waiting(175, 215, "permission"),
                waiting(235, 250), waiting(380, null, "custom"), waiting(405, null),
            ),
        )
        val result = AgentActivityResponse(150, 450, 400, listOf(session)).computerActivity()
        assertEquals(400L, result.until)
        val window = result.windows.single()
        assertEquals(2, window.turns.size)
        assertEquals(85L, window.waitingMs)
        assertEquals(25L, window.executionMs)
        val (latest, first) = window.turns
        assertEquals(15L, latest.executionMs)
        assertEquals("当时未结束", latest.ending)
        assertEquals(listOf("回答", "其他"), latest.waitKinds)
        assertEquals(150L, first.start)
        assertEquals("从区间前延续", first.source)
        assertEquals(listOf("回答", "审批"), first.waitKinds)
        assertEquals(40L, first.waitingMs)
    }

    @Test fun overlappingTurnsFromSessionMergeCountOnceButRemainInspectable() {
        val session = sample.copy(
            turns = listOf(turn(10, 60), turn(40, 80), turn(15, 35), turn(80, 120)),
            waits = listOf(waiting(55, 95), waiting(20, 55), waiting(17, 24)),
        )
        val row = AgentActivityResponse(10, 100, 150, listOf(session)).computerActivity().windows.single()
        assertEquals(listOf(100L, 80L, 60L, 35L), row.turns.map { it.end })
        assertEquals(listOf(15L, 40L, 43L, 18L), row.turns.map { it.waitingMs })
        assertEquals(78L, row.waitingMs)
        assertEquals(12L, row.executionMs)
    }

    @Test fun compareIntervalUnionsWithDiscreteMillisecondOracle() {
        val random = Random(27)
        fun start() = random.nextLong(-10, 61)
        fun end() = if (random.nextInt(8) == 0) null else start()
        repeat(300) {
            val sampleTurns = List(random.nextInt(12)) { turn(start(), end()) }
            val sampleWaits = List(random.nextInt(12)) { waiting(start(), end(), if (it % 2 == 0) "permission" else "input") }
            val response = AgentActivityResponse(
                5, 50, 45, listOf(sample.copy(turns = sampleTurns, waits = sampleWaits)),
            ).computerActivity()
            val occupied = (5L until 45L).filter { t -> sampleTurns.any { t >= it.start && t < (it.end ?: 45L) } }
            val blocked = occupied.count { t -> sampleWaits.any { t >= it.start && t < (it.end ?: 45L) } }
            if (occupied.isEmpty()) {
                assertTrue(response.windows.isEmpty())
            } else {
                val row = response.windows.single()
                assertEquals(blocked.toLong(), row.waitingMs)
                assertEquals((occupied.size - blocked).toLong(), row.executionMs)
            }
        }
    }

    @Test fun ordersByClippedLastActivityAndHandlesUnfamiliarFields() {
        val recent = sample.copy(
            id = "new", title = " ", turns = listOf(AgentActivityTurn(5, 40, "custom", "custom")),
            waits = listOf(waiting(3, 9, "custom")),
        )
        val outside = sample.copy(id = "boundary", turns = listOf(turn(0, 2), turn(60, null)))
        val rows = AgentActivityResponse(2, 60, 100, listOf(sample, outside, recent)).computerActivity().windows
        assertEquals(listOf("new", "build"), rows.map { it.id })
        assertEquals("App", rows.first().title)
        val turn = rows.first().turns.single()
        assertEquals("开始执行", turn.source)
        assertEquals("本轮结束", turn.ending)
        assertEquals(listOf("其他"), turn.waitKinds)
        assertEquals(4L, turn.waitingMs)
    }

    @Test fun searchDoesNotAuthorizeMissingArchivedOrDifferentWindows() {
        val row = AgentActivityResponse(0, 60, 100, listOf(sample)).computerActivity().windows.single()
        for (term in listOf(" UI ", "REPO/app", "D:\\Repo\\app", "CoDeX", "studio", "")) assertTrue(row.matches(term))
        assertTrue(row.copy(flavor = "agy").matches("Antigravity"))
        assertTrue(row.copy(flavor = "dsh").matches("DeepSeek"))
        assertFalse(row.matches("other"))
        fun match(machine: String = "a", phase: String? = null) = SessionSummary(
            id = "build", active = true,
            metadata = SessionSummaryMetadata(path = "D:/Repo/App", machineId = machine, lifecycleState = phase),
        )
        assertTrue(row.canOpen(match()))
        assertTrue(row.copy(path = "D:\\Repo\\App\\").canOpen(match()))
        assertFalse(row.copy(path = "D:/Repo/Other").canOpen(match()))
        assertFalse(row.canOpen(match("b")))
        assertFalse(row.canOpen(match().copy(metadata = null)))
        assertFalse(row.canOpen(match(phase = "archived")))
        assertFalse(row.canOpen(match().copy(id = "other")))
        assertFalse(row.canOpen(null))
    }

    @Test fun waitingFilterAndDurationOrderingPreserveRecencyAndHandoffScope() {
        val raw = AgentActivityResponse(0, 60, 60, listOf(
            sample.copy(id = "recent", turns = listOf(turn(56, 60))),
            sample.copy(id = "long", turns = listOf(turn(1, 52)), waits = listOf(waiting(5, 8))),
            sample.copy(id = "longerWait", turns = listOf(turn(1, 11)), waits = listOf(waiting(1, 7))),
            sample.copy(id = "older", path = "E:/Extra", waits = listOf(waiting(1, 4))),
        )).computerActivity()
        val active = raw.select("", ActivityOrder.EXECUTION)
        assertEquals(listOf("long", "older", "recent", "longerWait"), active.windows.map { it.id })
        assertFalse(active.filtered)
        val waiting = raw.select("repo", ActivityOrder.WAITING, waitingOnly = true)
        assertEquals(listOf("longerWait", "long"), waiting.windows.map { it.id })
        val text = checkNotNull(waiting.handoff(emptyList(), true)).text
        assertTrue(text.contains("2 个窗口 · 2 轮"))
        assertTrue(text.contains("筛选结果"))
        assertEquals(listOf("recent", "long", "longerWait", "older"), raw.windows.map { it.id })
        assertTrue(raw.select("missing", waitingOnly = true).windows.isEmpty())
    }

    @Test fun durationLabelsKeepSmallAndLongValuesDistinct() {
        assertEquals("0 秒", activityDuration(0))
        assertEquals("不足 1 秒", activityDuration(999))
        assertEquals("1 秒", activityDuration(1_000))
        assertEquals("1 分 30 秒", activityDuration(90_000))
        assertEquals("1 小时", activityDuration(3_600_000))
        assertEquals("26 小时 1 分", activityDuration(26L * 3_600_000 + 60_000))
    }

    @Test fun handoffSummarizesOnlyVisibleWindowsWithoutTheQueryOrRawFields() {
        val first = sample.copy(
            agentSessionId = "thread-id", turns = listOf(turn(0, 6_000), turn(8_000, null)),
            waits = listOf(AgentActivityWait(2_000, 4_000, "permission", "shell command")),
        )
        val other = sample.copy(id = "unrelated", title = "Unrelated title", path = "E:/unrelated")
        val activity = AgentActivityResponse(0, 10_000, 10_000, listOf(first, other)).computerActivity()
        val known = listOf(namedSession("Build UI"))
        val selection = activity.select("D:/Repo")
        val summary = checkNotNull(selection.handoff(known, false, ZoneOffset.UTC))
        assertEquals(2, summary.sections.size)
        assertEquals(summary.sections.joinToString("\n\n"), summary.text)
        assertTrue(summary.text.contains("任务回顾 · 筛选结果"))
        assertTrue(summary.text.contains("1970-01-01 00:00:00 +00:00 至 1970-01-01 00:00:10 +00:00"))
        assertTrue(summary.text.contains("1 个窗口 · 2 轮"))
        assertTrue(summary.text.contains("1. Build UI"))
        assertTrue(summary.text.contains("2 轮 · 执行 6 秒 · 等待 2 秒"))
        assertTrue(summary.text.contains("末次 01-01 00:00:10 · 当时未结束"))
        for (privateValue in listOf("D:/Repo", "build", "thread-id", "shell command", "Studio", "Unrelated title")) {
            assertFalse(summary.text.contains(privateValue))
        }
        val hidden = checkNotNull(selection.handoff(known, true))
        assertFalse(hidden.text.contains("Build UI"))
        assertTrue(hidden.text.contains("窗口 1"))
        assertFalse(checkNotNull(selection.handoff(emptyList(), false)).text.contains("Build UI"))
        val renamed = listOf(namedSession("Other title"))
        assertFalse(checkNotNull(selection.handoff(renamed, false)).text.contains("Build UI"))
        assertNull(activity.select("missing").handoff(emptyList(), false))
    }

    @Test fun handoffNeverCopiesFallbackPathsIdentifiersOrKnownSummaryText() {
        val records = listOf(
            sample.copy(id = "private.id.1", title = null, path = "D:/private.project"),
            sample.copy(id = "private.id.2", title = null, path = null),
            sample.copy(id = "private.id.3", title = "private.body"),
            sample.copy(id = "private.id.4", title = "title\nprivate.command"),
            sample.copy(id = "private.id.5", title = "private.id.5"),
            sample.copy(id = "private.id.6", title = "Open D:\\private.project", path = "D:/private.project"),
        )
        val session = SessionSummary(
            id = "private.id.3", active = false,
            metadata = SessionSummaryMetadata(path = "/repo", summary = SummaryText("private.body and more")),
        )
        val activity = AgentActivityResponse(0, 12, 12, records).computerActivity()
        val known = records.map { record ->
            if (record.id == session.id) session else namedSession(record.title.orEmpty()).copy(id = record.id)
        }
        val summary = checkNotNull(activity.handoff(known, false))
        assertEquals(7, summary.sections.size)
        assertFalse(summary.text.contains("private"))
        assertTrue(summary.text.contains("窗口 6"))
    }

    @Test fun oversizedHandoffCanHideTitlesButNeverSilentlyTruncates() {
        val activity = AgentActivityResponse(0, 12, 12, listOf(sample.copy(title = "x"))).computerActivity()
        val base = checkNotNull(activity.handoff(listOf(namedSession("x")), false))
        val length = CLIPBOARD_TEXT_LIMIT - base.text.length + 1
        fun withTitle(size: Int, hideTitles: Boolean = false): ActivityHandoff? {
            val title = "x".repeat(size)
            val review = activity.copy(windows = listOf(activity.windows.single().copy(suppliedTitle = title)))
            return review.handoff(listOf(namedSession(title)), hideTitles)
        }
        val exact = checkNotNull(withTitle(length))
        assertEquals(CLIPBOARD_TEXT_LIMIT, exact.text.length)
        assertNull(withTitle(length + 1))
        assertTrue(withTitle(length + 1, hideTitles = true) != null)
        assertNull(activity.copy(windows = List(2_000) { activity.windows.single() }).handoff(emptyList(), true))
    }
}
