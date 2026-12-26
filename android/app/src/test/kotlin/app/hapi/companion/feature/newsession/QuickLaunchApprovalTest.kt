package app.hapi.companion.feature.newsession

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class QuickLaunchApprovalTest {
    private fun saved(agent: String, mode: String) = NewSessionPrefsData(
        launchSettings = mapOf("one" to mapOf(agent to PreferredLaunchSettings(permissionMode = mode))),
    )

    private fun request(agent: String, mode: String) = NewSessionLogic.buildSpawnRequest(
        NewSessionForm(machineId = "one", directory = "/project", agent = agent, permissionMode = mode),
        codexFastTierVisible = false,
    )

    @Test
    fun `Codex labels match the actual launch and only unrestricted access needs another confirmation`() {
        for ((mode, text) in mapOf(
            "default" to "按需审批", "read-only" to "只读",
            "autoReview" to "自动审核", "yolo" to "跳过审批",
        )) {
            val choice = QuickLaunchApproval.resolve(saved("codex", mode), "one", "codex")
            assertTrue(choice.description.startsWith(text))
            assertEquals(mode == "yolo", choice.skipsApproval)
            val actual = request("codex", mode)
            assertTrue(choice.matches("one", actual))
            assertFalse(choice.matches("two", actual))
            assertFalse(choice.matches("one", actual.copy(agent = "dsh")))
            assertFalse(choice.matches("one", actual.copy(permissionMode = null)))
            assertFalse(choice.matches("one", actual.copy(yolo = true)))
            assertFalse(choice.matches("one", actual.copy(permissionMode = if (mode == "yolo") "default" else "yolo")))
        }
    }

    @Test
    fun `missing invalid or different computer preferences keep Codex on approval by request`() {
        val others = listOf(
            NewSessionPrefsData(),
            saved("codex", "always-proceed"),
            saved("agy", "yolo"),
            saved("codex", "yolo").copy(launchSettings = mapOf(
                "two" to mapOf("codex" to PreferredLaunchSettings(permissionMode = "yolo")),
            )),
        )
        for (stored in others) {
            val choice = QuickLaunchApproval.resolve(stored, "one", "codex")
            assertFalse(choice.skipsApproval)
            assertTrue(choice.matches("one", request("codex", "default")))
            assertFalse(choice.matches("one", request("codex", "yolo")))
        }
    }

    @Test
    fun `managed and background assistants do not inherit an old permission override`() {
        val dsh = QuickLaunchApproval.resolve(saved("dsh", "auto"), "one", "dsh")
        assertEquals("助手请求授权时，逐次确认。", dsh.description)
        assertTrue(dsh.matches("one", request("dsh", "auto")))
        assertFalse(dsh.matches("one", request("dsh", "auto").copy(permissionMode = "auto")))
        val agy = QuickLaunchApproval.resolve(saved("agy", "always-proceed"), "one", "agy")
        assertTrue(agy.description.contains("后台运行"))
        assertTrue(agy.matches("one", request("agy", "always-proceed")))
        assertFalse(agy.matches("one", request("agy", "always-proceed").copy(yolo = true)))
        assertFalse(agy.matches("one", request("agy", "always-proceed").copy(yolo = null)))
    }
}
