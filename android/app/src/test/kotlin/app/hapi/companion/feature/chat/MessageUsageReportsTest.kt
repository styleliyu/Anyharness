package app.hapi.companion.feature.chat

import app.hapi.companion.feature.chat.blocks.previewToolCall
import app.hapi.protocol.chat.AgentTextBlock
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.CliOutputBlock
import app.hapi.protocol.chat.RoundModelUsage
import app.hapi.protocol.chat.RoundSummary
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.ToolGroupingOptions
import app.hapi.protocol.chat.UsageData
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.aggregateResponseGroups
import app.hapi.protocol.chat.buildVisibleChatBlocks
import app.hapi.protocol.chat.normalizeDecryptedMessage
import app.hapi.protocol.chat.reduceChatBlocks
import app.hapi.protocol.wire.DecryptedMessage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class MessageUsageReportsTest {
    private fun reply(
        id: String = "one",
        model: String? = null,
        usage: UsageData? = null,
        summary: RoundSummary? = null,
    ) = AgentTextBlock(
        id, id, 1, null, usage = usage, model = model, roundSummary = summary, text = "Hello", meta = null,
    )

    @Test fun rawAssistantEnvelopeReachesTheTranscriptWithoutReadingSessionHints() {
        val envelope = Json.parseToJsonElement("""
            {
              "role": "agent",
              "meta": { "model": "session-hint", "serviceTier": "priority" },
              "content": {
                "type": "output",
                "data": {
                  "type": "assistant", "uuid": "assistant-1", "isSidechain": false,
                  "message": {
                    "role": "assistant", "model": "claude-opus-4-1-20250805",
                    "content": [{"type":"text", "text":"Hello"}],
                    "usage": {
                      "input_tokens": 2413, "output_tokens": 187, "cache_creation_input_tokens": 1204,
                      "cache_read_input_tokens": 88113, "service_tier": "standard"
                    }
                  }
                }
              }
            }
        """.trimIndent())
        val wire = DecryptedMessage("assistant-1", content = envelope, createdAt = 100)
        val message = assertNotNull(normalizeDecryptedMessage(wire))
        val reduced = reduceChatBlocks(listOf(message), agentState = null)
        val visible = buildVisibleChatBlocks(reduced.blocks, ToolGroupingOptions(hasMoreMessages = false))
        val block = TranscriptProjection().project(visible).filterIsInstance<AgentTextBlock>().single()
        val report = messageUsageReports(block, aggregateResponseGroups(visible)[block.id]).single()
        assertEquals(ReportedUsage("claude-opus-4-1-20250805", "standard", 2413, 187, 88113, 1204), report.totals)
    }

    @Test fun standardAndExplicitZeroRemainDistinctFromMissingCounters() {
        val usage = UsageData(
            18_345.0, 0.0, cacheReadInputTokens = 0.0, serviceTier = "standard",
            threadId = "private-thread", contextWindow = 12345.0,
        )
        val report = messageUsageReports(reply(model = "openai/gpt-5.4", usage = usage), null).single()
        assertEquals(ReportScope.MESSAGE, report.scope)
        assertEquals(ReportedUsage("openai/gpt-5.4", "standard", 18_345, 0, 0, null), report.totals)
    }

    @Test fun onlyReportedIdentifiersAreShownWithoutCatalogAliasesOrDefaults() {
        val tuple = """["deepseek-official","deepseek-flash"]"""
        val report = messageUsageReports(reply(model = tuple), null).single()
        assertEquals(ReportedUsage("deepseek-flash", null, null, null, null, null), report.totals)
        val label = "Claude Opus 4.6 (Thinking)"
        assertEquals(label, messageUsageReports(reply(model = label), null).single().totals?.model)
        for (model in listOf(null, "", "default", "auto", "unknown", "provider/auto")) {
            assertTrue(messageUsageReports(reply(model = model), null).isEmpty())
        }
    }

    @Test fun responseGroupCannotReplaceIndividualModelTierOrCounters() {
        val first = reply(model = "alpha", usage = UsageData(21.0, 3.0, serviceTier = "standard"))
        val second = reply("two", "beta", UsageData(51.0, 9.0, serviceTier = "priority"))
        val aggregate = aggregateResponseGroups(listOf(first, second)).getValue(first.id)
        assertEquals(72.0, aggregate.usage?.inputTokens)
        assertEquals("standard", aggregate.usage?.serviceTier)
        assertEquals(
            ReportedUsage("alpha", "standard", 21, 3, null, null),
            messageUsageReports(first, aggregate).single().totals,
        )
        assertEquals(
            ReportedUsage("beta", "priority", 51, 9, null, null),
            messageUsageReports(second, null).single().totals,
        )
        assertTrue(messageUsageReports(reply(), aggregate).isEmpty())
    }

    @Test fun nativeCodexCounterSourceSurvivesReductionAndGrouping() {
        fun report(info: String): UsageReport {
            fun native(id: String, data: String) = assertNotNull(normalizeDecryptedMessage(
                DecryptedMessage(id, content = Json.parseToJsonElement(
                    """{"role":"agent","content":{"type":"codex","data":$data}}"""
                ), createdAt = 100)
            ))
            val messages = listOf(
                native("reply", """{"type":"message","message":"Hello","flavor":"codex","turn_id":"turn"}"""),
                native("usage", """{"type":"token_count","flavor":"codex","turn_id":"turn","model":"demo","info":$info}"""),
            )
            val reduced = reduceChatBlocks(messages, agentState = null)
            val visible = buildVisibleChatBlocks(reduced.blocks, ToolGroupingOptions(hasMoreMessages = false))
            val block = TranscriptProjection().project(visible).filterIsInstance<AgentTextBlock>().single()
            return messageUsageReports(block, aggregateResponseGroups(visible)[block.id]).single()
        }
        val last = """{"inputTokens":0,"outputTokens":2}"""
        val total = """{"inputTokens":50,"outputTokens":8}"""
        val recent = report("""{"total":$total,"last":$last}""")
        assertEquals(ReportScope.CODEX_LAST, recent.scope)
        assertEquals(0L, recent.totals?.input)
        val cumulative = report("""{"total_token_usage":$total}""")
        assertEquals(ReportScope.CODEX_TOTAL, cumulative.scope)
        assertEquals(50L, cumulative.totals?.input)
        assertEquals(ReportScope.CODEX, report(total).scope)
    }

    @Test fun codexReportPreservesTopLevelCacheAndDoesNotInventMessageAttribution() {
        val summary = RoundSummary(
            provider = "codex",
            usage = UsageData(892.0, 27.0, cacheReadInputTokens = 304.0, scopeRole = "root"),
            modelUsage = mapOf("gpt-5.4" to RoundModelUsage(892.0, 27.0)),
            turnId = "private-turn",
        )
        val block = reply(summary = summary)
        val aggregate = aggregateResponseGroups(listOf(block)).getValue(block.id)
        val report = messageUsageReports(block, aggregate).single()
        assertEquals(ReportScope.CODEX, report.scope)
        assertEquals(ReportedUsage("gpt-5.4", null, 892, 27, 304, null), report.totals)
        assertTrue(report.byModel.isEmpty())
    }

    @Test fun messageAndRoundStaySeparateAndPartialPerModelCountersAreNeverSummed() {
        val summary = RoundSummary(
            usage = UsageData(10_023.0, 123.0),
            modelUsage = linkedMapOf(
                "alpha" to RoundModelUsage(inputTokens = 0.0, cacheCreationInputTokens = 0.0),
                "beta" to RoundModelUsage(outputTokens = 23.0, cacheReadInputTokens = 1_000.0),
            ),
        )
        val aggregate = AggregatedAssistantMeta(
            model = "unverified", usage = UsageData(4.0, 5.0, serviceTier = "fast"),
            turnCount = 2, roundSummary = summary,
        )
        val reports = messageUsageReports(reply(model = "alpha"), aggregate)
        assertEquals(listOf(ReportScope.MESSAGE, ReportScope.ROUND), reports.map { it.scope })
        assertEquals(ReportedUsage("alpha", null, null, null, null, null), reports.first().totals)
        val round = reports.last()
        assertEquals(ReportedUsage(null, null, 10_023, 123, null, null), round.totals)
        assertEquals(
            listOf(
                ReportedUsage("alpha", null, 0, null, null, 0),
                ReportedUsage("beta", null, null, 23, 1_000, null),
            ),
            round.byModel,
        )
        val noTotal = messageUsageReports(reply(summary = summary.copy(usage = null)), null).single()
        assertNull(noTotal.totals)
        assertEquals(round.byModel, noTotal.byModel)
    }

    @Test fun unrelatedRolesAndSidechainsDoNotProduceParentReplyDetails() {
        val usage = UsageData(2.0, 0.0, scopeRole = "child")
        val summary = RoundSummary(usage = usage, modelUsage = mapOf("beta" to RoundModelUsage(2.0, 0.0)))
        assertTrue(messageUsageReports(reply(model = "alpha", usage = usage, summary = summary), null).isEmpty())
        assertTrue(messageUsageReports(reply(usage = usage.copy(scopeRole = "other")), null).isEmpty())
        val aggregate = AggregatedAssistantMeta(turnCount = 2, roundSummary = RoundSummary(usage = UsageData(8.0, 6.0)))
        val user = UserTextBlock("user", null, 1, null, "prompt", null, null, null, null)
        val cli = CliOutputBlock("cli", null, 1, null, text = "out", source = "user", model = "alpha", meta = null)
        assertTrue(messageUsageReports(user, aggregate).isEmpty())
        assertTrue(messageUsageReports(cli, aggregate).isEmpty())
    }

    @Test fun absentOrInvalidNumbersAndTimingOrCostAloneCannotCreateFakeTokenCounts() {
        val invalid = UsageData(Double.NaN, -42.0, cacheReadInputTokens = 0.5, cacheCreationInputTokens = 1e18)
        val summary = RoundSummary(durationMs = 10.0, totalCostUsd = 9.0, numTurns = 2.0)
        val block = reply(usage = invalid, summary = summary).apply { durationMs = 222.0 }
        assertTrue(messageUsageReports(block, null).isEmpty())
        val usage = invalid.copy(outputTokens = 0.0, inputTokens = Double.POSITIVE_INFINITY)
        val report = messageUsageReports(reply(usage = usage), null).single()
        assertEquals(ReportedUsage(null, null, null, 0, null, null), report.totals)
    }

    @Test fun payloadsCredentialsAndScopeIdsCannotLeakViaMetadataOrModelKeys() {
        val values = listOf(
            """{"model":"alpha"}""", """["p","alpha","private"]""", """["provider",{"token":"value"}]""",
            "Bearer abc.def.ghi", "sk-private-example", "provider/sk-private-example", "abc\u202emodel",
            "ghp_private", "ahd.session.value", "eyJtest.private.value", "key?token=private", "alpha\nprivate",
            "https://example.test/alpha", "private@example.test", "a".repeat(257),
        )
        for (raw in values) {
            val usage = UsageData(1.0, 2.0, threadId = raw, serviceTier = raw)
            val summary = RoundSummary(modelUsage = mapOf(raw to RoundModelUsage(inputTokens = 8.0)))
            val block = reply(model = raw, usage = usage, summary = summary).apply { meta = JsonPrimitive(raw) }
            val reports = messageUsageReports(block, null)
            assertEquals(ReportedUsage(null, null, 1, 2, null, null), reports.first().totals)
            assertEquals(ReportedUsage(null, null, 8, null, null, null), reports.last().totals)
        }
    }

    @Test fun projectedToolsOnlyShowScopedReportsAndDoNotExposeMixedTierAggregates() {
        val tools = List(4) { previewToolCall("tool-$it", "Read", input = mapOf("file_path" to "/a/$it")) }
        val group = buildVisibleChatBlocks(tools, ToolGroupingOptions(hasMoreMessages = false))
            .filterIsInstance<ToolGroupBlock>().single()
        val projected = TranscriptProjection().project(listOf(group)).single()
        val usage = UsageData(110.0, 3.0, serviceTier = "standard")
        val single = AggregatedAssistantMeta(turnCount = 1, usage = usage, model = "alpha")
        val report = messageUsageReports(projected, single).single()
        assertEquals(ReportScope.ASSOCIATED, report.scope)
        assertEquals(110L, assertNotNull(report.totals).input)
        val multi = AggregatedAssistantMeta(turnCount = 2, usage = usage, model = "alpha, beta")
        assertTrue(messageUsageReports(projected, multi).isEmpty())
        assertTrue(messageUsageReports(tools.first().apply { model = "stale" }, null).isEmpty())
    }

    @Test fun unboundedModelListsAreClippedWithAnExplicitOmittedCount() {
        val models = (1..50).associate { "model-$it" to RoundModelUsage(inputTokens = it.toDouble()) }
        val report = messageUsageReports(reply(summary = RoundSummary(modelUsage = models)), null).single()
        assertEquals(16, report.byModel.size)
        assertEquals(34, report.omittedModels)
        assertNull(report.totals)
    }
}
