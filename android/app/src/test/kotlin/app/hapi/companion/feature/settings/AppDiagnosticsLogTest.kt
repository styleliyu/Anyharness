package app.hapi.companion.feature.settings

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class AppDiagnosticsLogTest {

    @Before
    fun setUp() {
        AppDiagnosticsLog.clear()
    }

    @After
    fun tearDown() {
        AppDiagnosticsLog.clear()
    }

    @Test
    fun `redactSecrets strips JWT, Bearer, HAPI tokens, API keys, and query secrets (RL-2)`() {
        val sample = listOf(
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig_value_123",
            "grant=ahp.abc12345.secret999 device=ahd.dev999.tok888",
            "apiKey=sk-proj-1234567890abcdefghijklmnop",
            "https://hub.example.com/bind?code=SUPER_SECRET_CODE&token=TOK_999&ok=1",
        ).joinToString(" | ")

        val clean = AppDiagnosticsLog.redactSecrets(sample)

        assertFalse("JWT leaked: $clean", clean.contains("eyJhbGci"))
        assertFalse("ahp token leaked: $clean", clean.contains("ahp.abc12345"))
        assertFalse("ahd token leaked: $clean", clean.contains("ahd.dev999"))
        assertFalse("sk- key leaked: $clean", clean.contains("sk-proj-1234567890"))
        assertFalse("query code leaked: $clean", clean.contains("SUPER_SECRET_CODE"))
        assertFalse("query token leaked: $clean", clean.contains("TOK_999"))
        assertTrue("Non-secret parameter preserved: $clean", clean.contains("ok=1"))
    }

    @Test
    fun `ring buffer enforces 200 entry cap and exports redacted bundle`() {
        for (i in 1..250) {
            AppDiagnosticsLog.record("INFO", "Net", "probe #$i Bearer secret_tok_$i")
        }

        val entries = AppDiagnosticsLog.snapshot()
        assertEquals(200, entries.size)
        assertTrue(entries.first().message.contains("#51"))
        assertTrue(entries.last().message.contains("#250"))
        assertFalse(entries.last().message.contains("secret_tok_250"))

        val bundle = AppDiagnosticsLog.exportRedactedBundle(
            context = null,
            extraSummary = mapOf("url" to "https://hub.example.com/?token=HIDDEN_123"),
        )
        assertTrue(bundle.contains("=== AnyHarness Android Diagnostics ==="))
        assertFalse("Summary token leaked: $bundle", bundle.contains("HIDDEN_123"))
        assertTrue(bundle.contains("[REDACTED]"))
    }
}
