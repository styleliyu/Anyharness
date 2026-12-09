package app.hapi.companion.feature.chat

import app.hapi.protocol.chat.LatestUsage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ContextUsageTest {

    // ----------------------------------------------------- formatTokenCount --

    @Test fun tokenCountStaysPlainBelowOneThousand() {
        assertEquals("0", ContextUsage.formatTokenCount(0.0))
        assertEquals("86", ContextUsage.formatTokenCount(86.0))
        assertEquals("999", ContextUsage.formatTokenCount(999.0))
    }

    @Test fun tokenCountUsesWholeKFromOneThousand() {
        assertEquals("1k", ContextUsage.formatTokenCount(1_000.0))
        assertEquals("90k", ContextUsage.formatTokenCount(90_000.0))
        assertEquals("168k", ContextUsage.formatTokenCount(168_400.0))
        assertEquals("258k", ContextUsage.formatTokenCount(258_400.0))
        // Still the k branch right below 1M — rounding may reach 1000k.
        assertEquals("1000k", ContextUsage.formatTokenCount(999_999.0))
    }

    @Test fun tokenCountUsesOneDecimalMFromOneMillion() {
        assertEquals("1.0M", ContextUsage.formatTokenCount(1_000_000.0))
        assertEquals("1.1M", ContextUsage.formatTokenCount(1_050_000.0))
        assertEquals("2.5M", ContextUsage.formatTokenCount(2_500_000.0))
    }

    // -------------------------------------------------- contextPercentages --

    @Test fun percentagesRoundAndComplementToHundred() {
        assertEquals(35 to 65, ContextUsage.contextPercentages(90_000.0, 258_400.0))
        // Mid-point (34.5) rounds up; the complement comes off the same
        // rounded value so the pair never tears apart.
        assertEquals(35 to 65, ContextUsage.contextPercentages(69.0, 200.0))
        assertEquals(0 to 100, ContextUsage.contextPercentages(0.0, 190_000.0))
    }

    @Test fun percentagesClampWhenTheContextExceedsTheWindow() {
        assertEquals(100 to 0, ContextUsage.contextPercentages(300_000.0, 200_000.0))
    }

    // ----------------------------------------------------------- warning --

    @Test fun warningBandsFollowTheRawUsedRatio() {
        assertEquals(ContextUsageWarning.NORMAL, ContextUsage.warning(69_000.0, 100_000.0))
        // 69.999% is below the 70 threshold because the ratio is unrounded.
        assertEquals(ContextUsageWarning.NORMAL, ContextUsage.warning(69_999.0, 100_000.0))
        assertEquals(ContextUsageWarning.ELEVATED, ContextUsage.warning(70_000.0, 100_000.0))
        assertEquals(ContextUsageWarning.ELEVATED, ContextUsage.warning(89_000.0, 100_000.0))
        // 89.999% is still amber — only the raw 90% mark turns red.
        assertEquals(ContextUsageWarning.ELEVATED, ContextUsage.warning(89_999.0, 100_000.0))
        assertEquals(ContextUsageWarning.CRITICAL, ContextUsage.warning(90_000.0, 100_000.0))
        assertEquals(ContextUsageWarning.CRITICAL, ContextUsage.warning(95_000.0, 100_000.0))
        assertEquals(ContextUsageWarning.CRITICAL, ContextUsage.warning(200_000.0, 100_000.0))
    }

    // ----------------------------------------------------------- details --

    @Test fun detailsWithAKnownWindowCarryEveryField() {
        val d = ContextUsage.details(contextSize = 90_000.0, maxContextSize = 258_000.0, contextCacheRead = 86_000.0)
        assertEquals("86k", d.cacheRead)
        assertEquals("90k", d.used)
        assertEquals(35, d.usedPercent)
        assertEquals("168k", d.remaining)
        assertEquals(65, d.remainingPercent)
    }

    @Test fun detailsWithoutAWindowDropPercentagesAndRemainder() {
        val d = ContextUsage.details(contextSize = 90_000.0, maxContextSize = null, contextCacheRead = 86_000.0)
        assertEquals("86k", d.cacheRead)
        assertEquals("90k", d.used)
        assertNull(d.usedPercent)
        assertNull(d.remaining)
        assertNull(d.remainingPercent)
    }

    @Test fun detailsTreatZeroAndNullWindowsTheSame() {
        val zero = ContextUsage.details(90_000.0, 0.0, null)
        val absent = ContextUsage.details(90_000.0, null, null)
        assertEquals(absent, zero)
    }

    @Test fun detailsHideCacheReadUnlessPositive() {
        assertNull(ContextUsage.details(90_000.0, 258_000.0, null).cacheRead)
        assertNull(ContextUsage.details(90_000.0, 258_000.0, 0.0).cacheRead)
        assertNull(ContextUsage.details(90_000.0, 258_000.0, -5.0).cacheRead)
        assertEquals("500", ContextUsage.details(90_000.0, 258_000.0, 500.0).cacheRead)
    }

    @Test fun detailsClampTheRemainingCountAtZero() {
        val d = ContextUsage.details(contextSize = 300_000.0, maxContextSize = 258_000.0, contextCacheRead = null)
        assertEquals("0", d.remaining)
        assertEquals(100, d.usedPercent)
        assertEquals(0, d.remainingPercent)
    }

    // ------------------------------------------------- contextBudgetTokens --

    @Test fun codexBudgetIgnoresTheModel() {
        assertEquals(248_400.0, ContextUsage.contextBudgetTokens(null, "codex"))
        assertEquals(248_400.0, ContextUsage.contextBudgetTokens("gpt-5.4", "codex"))
    }

    @Test fun flavorsWithoutAEstimateReturnNull() {
        assertNull(ContextUsage.contextBudgetTokens("sonnet", null))
        assertNull(ContextUsage.contextBudgetTokens("sonnet", "opencode"))
        assertNull(ContextUsage.contextBudgetTokens("sonnet", "copilot"))
        assertEquals(990_000.0, ContextUsage.contextBudgetTokens("gemini-2.5-pro", "agy"))
        assertEquals(121_072.0, ContextUsage.contextBudgetTokens("deepseek-chat", "dsh"))
    }

    // ---------------------------------------------------------- indicator --

    private fun usage(
        contextSize: Double,
        contextWindow: Double? = null,
        model: String? = null,
        cacheRead: Double = 0.0,
    ) = LatestUsage(
        inputTokens = 0.0,
        outputTokens = 0.0,
        cacheCreation = 0.0,
        cacheRead = cacheRead,
        contextSize = contextSize,
        contextWindow = contextWindow,
        model = model,
        timestamp = 0L,
    )

    @Test fun indicatorStaysHiddenUntilUsageExists() {
        assertNull(ContextUsage.indicator(usage = null, sessionModel = "sonnet", flavor = "claude"))
    }

    @Test fun indicatorPrefersTheReportedWindowOverAnyEstimate() {
        val i = ContextUsage.indicator(usage(90_000.0, contextWindow = 258_400.0), "gpt-5.4", "agy")
        assertEquals("90k", i?.used)
        assertEquals("258k", i?.budget)
        assertEquals(35, i?.usedPercent)
        assertEquals(65, i?.remainingPercent)
        assertEquals(ContextUsageWarning.NORMAL, i?.warning)
    }

    @Test fun indicatorFallsBackToTheFlavorModelEstimate() {
        val codex = ContextUsage.indicator(usage(90_000.0), null, "codex")
        assertEquals("248k", codex?.budget)
        assertEquals(36, codex?.usedPercent)
        assertEquals(64, codex?.remainingPercent)
        assertEquals("990k", ContextUsage.indicator(usage(90_000.0), null, "agy")?.budget)
        assertEquals("121k", ContextUsage.indicator(usage(90_000.0), null, "dsh")?.budget)
    }

    @Test fun indicatorShowsOnlyTheSizeWhenNoEstimateExists() {
        val i = ContextUsage.indicator(usage(90_000.0, model = "gpt-5.4"), "gpt-5.4", "claude")
        assertEquals("90k", i?.used)
        assertNull(i?.budget)
        assertNull(i?.usedPercent)
        assertNull(i?.remainingPercent)
        assertEquals(ContextUsageWarning.NORMAL, i?.warning)
    }

    @Test fun indicatorWithoutAFlavorShowsOnlyTheSize() {
        val i = ContextUsage.indicator(usage(120_000.0), "sonnet", null)
        assertEquals("120k", i?.used)
        assertNull(i?.budget)
    }

    @Test fun indicatorEscalatesAsTheWindowFills() {
        fun band(size: Double): ContextUsageWarning? =
            ContextUsage.indicator(usage(size), null, "codex")?.warning

        assertEquals(ContextUsageWarning.NORMAL, band(100_000.0))
        assertEquals(ContextUsageWarning.ELEVATED, band(180_000.0))
        assertEquals(ContextUsageWarning.CRITICAL, band(230_000.0))
    }

    @Test fun indicatorCarriesRawNumbersForTheLabel() {
        // Codex-style: explicit window straight from the usage signal.
        val i = ContextUsage.indicator(usage(90_000.0, contextWindow = 258_400.0, cacheRead = 86_000.0), null, null)
        assertEquals("258k", i?.budget)
        assertEquals(65, i?.remainingPercent)
        assertEquals("90k", i?.used)
    }
}
