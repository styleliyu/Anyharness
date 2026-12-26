package app.hapi.companion.feature.update

import java.io.IOException
import javax.net.ssl.SSLException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdatePresentationTest {
    @Test
    fun `a normal version and the same-version fix are distinguishable without build identifiers`() {
        assertEquals("v0.20.0", updateVersionLabel("0.20.0"))
        assertEquals("v0.20.0", updateVersionLabel(" v0.20.0 "))
        assertEquals("v1.0.0-rc.2", updateVersionLabel("1.0.0-rc.2"))
        val newer = availableUpdateLabel("0.20.0", 2L * 1024 * 1024, false)
        val fix = availableUpdateLabel("0.20.0", 2L * 1024 * 1024, true)
        assertTrue(newer.startsWith("新版本 v0.20.0 · "))
        assertTrue(fix.startsWith("同版本修复 v0.20.0 · "))
        assertTrue(newer.endsWith(" MB"))
        assertEquals(newer.substringAfter(" · "), fix.substringAfter(" · "))
    }

    @Test
    fun `unexpected version text never becomes a link or an extra status line`() {
        for (input in listOf(null, "", "https://private.example", "0.20.0\n安装完成", "0.20.0-" + "x".repeat(100))) {
            assertEquals("版本未知", updateVersionLabel(input))
        }
    }

    @Test
    fun `unknown failures only display the recovery hint for the active step`() {
        val detail = "https://private.example:7443/?token=sensitive HTTP 403"
        val hints = UpdateStage.entries.map { stage ->
            val hint = updateFailureHint(stage, IOException(detail))
            assertEquals(hint, updateFailureHint(stage, IllegalStateException(detail)))
            assertFalse(hint.contains("private"))
            assertFalse(hint.contains("HTTP"))
            hint
        }
        assertEquals(UpdateStage.entries.size, hints.distinct().size)
        assertTrue(hints[UpdateStage.CHECK.ordinal].contains("电脑服务"))
        assertTrue(hints[UpdateStage.DOWNLOAD.ordinal].contains("重新下载"))
        assertTrue(hints[UpdateStage.INSTALL.ordinal].contains("安装权限"))
        assertTrue(hints[UpdateStage.BROWSER.ordinal].contains("浏览器"))
        val certificate = updateFailureHint(UpdateStage.CHECK, SSLException(detail))
        assertTrue(certificate.contains("连接安全"))
        assertFalse(certificate.contains("private"))
    }

    @Test
    fun `a missing local fingerprint cannot be presented as a confirmed match or a hotfix`() {
        val sha = "b".repeat(64)
        for (missing in listOf(null, "", "invalid")) {
            val unknown = AppUpdatePolicy.evaluateCandidate(21, missing, 21, sha)
            assertFalse(unknown.canUpdate)
            assertFalse(unknown.isSameVersionHotfix)
            assertTrue(unknown.reason.orEmpty().contains("无法核对"))
        }
        val same = AppUpdatePolicy.evaluateCandidate(21, sha, 21, sha)
        assertFalse(same.canUpdate)
        assertTrue(same.reason.orEmpty().contains("无需更新"))
        val fix = AppUpdatePolicy.evaluateCandidate(21, "c".repeat(64), 21, sha)
        assertTrue(fix.canUpdate && fix.isSameVersionHotfix)
        assertNull(fix.reason)
    }
}
