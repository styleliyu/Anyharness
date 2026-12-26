package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.CodexUsageSource
import app.hapi.protocol.chat.RoundModelUsage
import app.hapi.protocol.chat.RoundSummary
import app.hapi.protocol.chat.UsageData
import org.junit.Rule
import org.junit.Test

class MessageMetadataViewsTest {
    @get:Rule val compose = createComposeRule()

    private fun reply(model: String? = null, usage: UsageData? = null) = AgentTextBlock(
        id = "stable", localId = null, createdAt = 1, invokedAt = null,
        model = model, usage = usage, text = "Reply", meta = null,
    )

    @Test fun codexReportHasItsOwnScopeAndNeverInheritsTheFirstTierOrAggregateModel() {
        val block = reply()
        val summary = RoundSummary(
            provider = "codex", usage = UsageData(1_234.0, 82.0, cacheReadInputTokens = 99.0),
            modelUsage = mapOf("gpt-5.4" to RoundModelUsage(1_234.0, 82.0)),
        )
        val aggregate = AggregatedAssistantMeta(
            turnCount = 3, model = "different", usage = UsageData(654.0, 456.0, serviceTier = "fast"),
            roundSummary = summary,
        )
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                MessageInfoEntry("session", block, aggregate)
            }
        }
        compose.onNodeWithText("用量报告").assertIsDisplayed().performClick()
        compose.onNodeWithText("Codex 用量报告").assertIsDisplayed()
        compose.onNodeWithText("最近一轮或累计", substring = true).assertIsDisplayed()
        compose.onNodeWithText("本条消息").assertDoesNotExist()
        compose.onNodeWithText("different").assertDoesNotExist()
        compose.onNodeWithText("fast").assertDoesNotExist()
        compose.onNodeWithText("654").assertDoesNotExist()
        compose.onNodeWithText("gpt-5.4").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("99").performScrollTo().assertIsDisplayed()
    }

    @Test fun codexCumulativeValuesAreDistinctFromRecentCounts() {
        val source = mutableStateOf(CodexUsageSource.TOTAL)
        val block = reply()
        compose.setContent {
            val usage = UsageData(100.0, 0.0, codexSource = source.value)
            val summary = RoundSummary(provider = "codex", usage = usage)
            HapiTheme(dynamicColor = false) {
                MessageInfoEntry("session", block, AggregatedAssistantMeta(turnCount = 1, roundSummary = summary))
            }
        }
        compose.onNodeWithText("累计用量").performClick()
        compose.onNodeWithText("Codex 累计用量").assertIsDisplayed()
        compose.onNodeWithText("请勿跨消息相加", substring = true).assertIsDisplayed()
        compose.onNodeWithText("上报时的模型").performScrollTo().assertIsDisplayed()
        compose.runOnIdle { source.value = CodexUsageSource.LAST }
        compose.onNodeWithText("Codex 最近用量").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Codex 累计用量").assertDoesNotExist()
    }

    @Test fun largeTextCanScrollThroughModelBreakdownAndSwitchingSessionsClosesDetails() {
        val session = mutableStateOf("first")
        val block = reply("""["deepseek-official","deepseek-v4-pro"]""")
        val summary = RoundSummary(
            modelUsage = linkedMapOf(
                "one-model" to RoundModelUsage(inputTokens = 0.0, cacheReadInputTokens = 45.0),
                "two-model" to RoundModelUsage(outputTokens = 789.0, cacheCreationInputTokens = 456.0),
            ),
        )
        val aggregate = AggregatedAssistantMeta(turnCount = 2, roundSummary = summary)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1.6f)) {
                HapiTheme(darkTheme = true, dynamicColor = false) {
                    Box(Modifier.width(200.dp)) {
                        MessageInfoEntry(session.value, block, aggregate)
                    }
                }
            }
        }
        compose.onNodeWithText("deepseek-official", substring = true).assertDoesNotExist()
        compose.onNodeWithText("详情").assertIsDisplayed().performClick()
        compose.onNodeWithText("本条消息").assertIsDisplayed()
        compose.onNodeWithText("本轮汇总").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("按模型上报").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("one-model").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("0").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("two-model").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("456").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("缓存可能已计入输入", substring = true).performScrollTo().assertIsDisplayed()
        compose.runOnIdle { session.value = "second" }
        compose.onNodeWithTag("chat-message-details").assertDoesNotExist()
        compose.onNodeWithTag("chat-message-info").assertIsDisplayed()
    }

    @Test fun invalidModelAndTierDoNotLeakIntoTheCaptionOrDialog() {
        val block = reply(
            model = """{"secret":"private-value"}""",
            usage = UsageData(21.0, 4.0, serviceTier = "Bearer private-tier", threadId = "private-thread"),
        )
        compose.setContent {
            HapiTheme(dynamicColor = false) {
                MessageInfoEntry("session", block, null)
            }
        }
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()
        compose.onNodeWithText("用量详情").performClick()
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()
        compose.onNodeWithText("21").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("4").performScrollTo().assertIsDisplayed()
    }
}
