package app.hapi.companion.feature.home

import app.hapi.data.store.LastSeenState
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionConfigurationTest {
    private fun session(id: String = "one", flavor: String = "codex", path: String = "D:/repo") = SessionSummary(
        id = id, active = true, updatedAt = 500, contentRevision = 500, model = "gpt-6", modelReasoningEffort = "xhigh",
        effort = "low", serviceTier = "fast",
        metadata = SessionSummaryMetadata(name = "Work $id", path = path, machineId = "local", flavor = flavor),
    )

    @Test fun agentDeterminesWhichExplicitReasoningSettingIsUsed() {
        val codex = session(flavor = "Codex")
        val agy = session(flavor = "agy")
        assertEquals("模型 gpt-6 · 推理 极高 · 服务 Fast", codex.sessionConfiguration().description)
        assertEquals("低", agy.sessionConfiguration().reasoningLabel)
        assertEquals("低", codex.copy(modelReasoningEffort = "   ").sessionConfiguration().reasoningLabel)
        assertEquals("极高", agy.copy(effort = null).sessionConfiguration().reasoningLabel)
        assertFalse(SessionConfigurationSearch("low").matches(codex.sessionConfiguration()))
        assertFalse(SessionConfigurationSearch("xhigh").matches(agy.sessionConfiguration()))
    }

    @Test fun absentFieldsDoNotInheritDefaultsOrStatusFromTheModelIdentifier() {
        val row = session(flavor = "agy").copy(
            model = "gemini-fast-high", effort = null, modelReasoningEffort = null, serviceTier = null,
        )
        val fields = row.sessionConfiguration()
        assertEquals("模型 gemini-fast-high", fields.description)
        assertNull(fields.reasoningLabel)
        assertNull(fields.tierLabel)
        for (word in listOf("fast", "high", "高", "标准", "standard")) {
            assertFalse(SessionConfigurationSearch(word).matches(fields))
        }
        assertEquals("暂无可显示的设置", row.copy(model = " ").sessionConfiguration().description)
        assertEquals("priority", row.copy(serviceTier = "priority").sessionConfiguration().tierLabel)
    }

    @Test fun searchCombinesExplicitFieldsAndLocalizedLabelsWithoutMergingHighAndXhigh() {
        val fast = session().sessionConfiguration()
        val standard = session().copy(modelReasoningEffort = "high", serviceTier = "STANDARD").sessionConfiguration()
        assertEquals("标准", standard.tierLabel)
        for (term in listOf("Gpt-6   XHIGH Fast", "极高", "gpt Fast", "  ")) {
            assertTrue(SessionConfigurationSearch(term).matches(fast))
        }
        for (term in listOf("GPT high standard", "标准 高", "High", "STANDARD")) {
            assertTrue(SessionConfigurationSearch(term).matches(standard))
            assertFalse(SessionConfigurationSearch(term).matches(fast))
        }
        assertFalse(SessionConfigurationSearch("fast").matches(standard))
    }

    @Test fun deepseekTupleExposesOnlyTheModelAndRejectsMalformedValues() {
        val row = session(flavor = "dsh")
        val fields = row.copy(model = "[\"private-provider\",\"deepseek-v4-pro\"]").sessionConfiguration()
        assertEquals("deepseek-v4-pro", fields.model)
        assertTrue(SessionConfigurationSearch("V4-Pro low").matches(fields))
        assertFalse(SessionConfigurationSearch("private-provider").matches(fields))
        for (bad in listOf("[bad]", "[\"provider\",null]", "[null,\"model\"]", "[\"x\",42]", "[\"a\",\"b\",\"c\"]")) {
            assertNull(row.copy(model = bad).sessionConfiguration().model)
        }
    }

    @Test fun unsafeOrOversizedValuesNeverEnterDescriptionsOrTheSearchIndex() {
        for (bad in listOf(
            "Bearer sample-credential", "sk-testonly", "model?token=private", "https://private/model",
            "api_key:private", "private\nmodel", "D:/private/model", "x".repeat(513), "ahd.private.secret",
            "Basic private", "model.sk_private", "xoxb-private", "github_pat_private",
        )) {
            val fields = session().copy(model = bad, modelReasoningEffort = bad, serviceTier = bad).sessionConfiguration()
            assertEquals("暂无可显示的设置", fields.description)
            assertFalse(SessionConfigurationSearch("private").matches(fields))
        }
        val fields = session().copy(model = "gpt-" + "x".repeat(80) + "tail").sessionConfiguration()
        assertEquals(72, fields.model?.length)
        assertTrue(fields.model?.endsWith("…") == true)
        assertFalse(SessionConfigurationSearch("tail").matches(fields))
    }

    @Test fun exactModelUsesTheWholeIdentifierAndNeverInfersTheTierFromItsName() {
        val model = ConfigurationField.MODEL
        val tier = ConfigurationField.TIER
        val base = session().sessionConfiguration()
        val longer = session().copy(model = "gpt-6-fast", serviceTier = null).sessionConfiguration()
        val differentCase = session().copy(model = "GPT-6").sessionConfiguration()
        val otherProvider = session(flavor = "dsh").copy(model = "[\"provider\",\"gpt-6\"]").sessionConfiguration()
        val rows = listOf(base, longer, differentCase, otherProvider)
        assertEquals(rows, rows.filter(SessionConfigurationSearch("gpt-6")::matches))
        val byModel = SessionConfigurationSearch("", mapOf(model to checkNotNull(base.option(model))))
        assertEquals(listOf(base, otherProvider), rows.filter(byModel::matches))
        val missing = checkNotNull(longer.option(tier))
        assertEquals("未上报", missing.label)
        assertEquals(listOf(longer), rows.filter(SessionConfigurationSearch("", mapOf(tier to missing))::matches))
    }

    @Test fun exactOptionsPreserveRawDistinctionsAndNormalizeOnlyKnownEnumCasing() {
        val tier = ConfigurationField.TIER
        val effort = ConfigurationField.EFFORT
        val settings = listOf("fast", " FAST ", "standard", "标准", "priority", "Priority", "未上报", " ", null)
            .map { session().copy(serviceTier = it).sessionConfiguration() }
        val choices = SessionConfigurationSearch("").choices(tier, settings.asSequence())
        assertEquals(
            mapOf("Fast" to 2, "标准" to 1, "「标准」" to 1, "priority" to 1, "Priority" to 1, "「未上报」" to 1, "未上报" to 2),
            choices.counts.mapKeys { it.key.label },
        )
        val efforts = listOf("off", "none", "high", "xhigh", "高")
            .map { session().copy(modelReasoningEffort = it).sessionConfiguration() }
        val labels = SessionConfigurationSearch("").choices(effort, efforts.asSequence()).counts.keys.map { it.label }
        assertEquals(listOf("关闭（off）", "关闭（none）", "高", "极高", "「高」"), labels)
        assertTrue(efforts[0].description.contains("推理 关闭"))
        assertFalse(efforts[0].description.contains("off"))
        assertFalse(efforts[1].description.contains("none"))
        assertTrue(efforts[4].description.contains("推理 「高」"))
        assertTrue(settings[6].description.contains("服务 「未上报」"))
    }

    @Test fun redactedAndAmbiguouslyTruncatedValuesAreNeitherExactMatchesNorMissing() {
        val prefix = "m".repeat(72)
        val complete = session().copy(model = prefix).sessionConfiguration()
        val missing = session().copy(model = null).sessionConfiguration()
        val excluded = listOf(prefix + "1", prefix + "2", "Bearer private", "[bad]", "a".repeat(513))
            .map { session().copy(model = it).sessionConfiguration() }
        assertEquals(excluded[0].model, excluded[1].model)
        val model = ConfigurationField.MODEL
        assertTrue(excluded.all { it.option(model) == null })
        val rows = listOf(complete, missing) + excluded
        val choices = SessionConfigurationSearch("").choices(model, rows.asSequence())
        assertEquals(5, choices.excluded)
        assertEquals(setOf(prefix, null), choices.counts.keys.map { it.value }.toSet())
        for (allowed in listOf(complete, missing)) {
            val search = SessionConfigurationSearch("", mapOf(model to checkNotNull(allowed.option(model))))
            assertEquals(listOf(allowed), rows.filter(search::matches))
        }
        val invalid = session().copy(modelReasoningEffort = "sk-test", serviceTier = "z".repeat(33)).sessionConfiguration()
        assertNull(invalid.option(ConfigurationField.EFFORT))
        assertNull(invalid.option(ConfigurationField.TIER))
    }

    @Test fun choiceCountsRespectTextAndOtherFieldsWhileAllowingReplacementAndStaleRemoval() {
        val tier = ConfigurationField.TIER
        val effort = ConfigurationField.EFFORT
        val base = session()
        val settings = listOf(
            base, base.copy(serviceTier = "STANDARD"), base.copy(serviceTier = null),
            base.copy(modelReasoningEffort = "high"), base.copy(model = "unrelated"),
            base.copy(serviceTier = "Bearer private"), base.copy(model = "other", serviceTier = "Bearer private"),
        ).map { it.sessionConfiguration() }
        val selected = settings.first()
        val fast = checkNotNull(selected.option(tier))
        val xhigh = checkNotNull(selected.option(effort))
        val search = SessionConfigurationSearch("GPT", mapOf(tier to fast, effort to xhigh))
        assertEquals(listOf(selected), settings.filter(search::matches))
        val tiers = search.choices(tier, settings.asSequence())
        assertEquals(mapOf("Fast" to 1, "标准" to 1, "未上报" to 1), tiers.counts.mapKeys { it.key.label })
        assertEquals(1, tiers.excluded)
        val efforts = search.choices(effort, settings.asSequence())
        assertEquals(mapOf("极高" to 1, "高" to 1), efforts.counts.mapKeys { it.key.label })
        val updated = settings.drop(1)
        assertTrue(updated.none(search::matches))
        assertEquals(0, search.choices(tier, updated.asSequence()).counts[fast])
        val withoutTier = SessionConfigurationSearch("GPT", mapOf(effort to xhigh))
        assertEquals(listOf(settings[1], settings[2], settings[5]), updated.filter(withoutTier::matches))
    }

    @Test fun aThousandWindowsReuseSettingsAcrossMessageUpdatesAndInvalidateOnlyChangedInputs() {
        val index = SessionConfigurationIndex()
        val sessions = List(1_000) {
            session("$it").copy(model = "[\"provider\",\"model-${it % 20}\"]")
        }
        val original = index.update(sessions)
        assertEquals(1_000, original.size)
        assertSame(original.getValue("0"), original.getValue("20"))
        val moved = sessions.asReversed().map {
            it.copy(updatedAt = 999, contentRevision = 999, metadata = it.metadata?.copy(name = "Updated ${it.id}"))
        }
        assertSame(original, index.update(moved))
        val changed = moved.toMutableList()
        changed[0] = changed[0].copy(serviceTier = "standard")
        changed[1] = changed[1].copy(metadata = changed[1].metadata?.copy(flavor = "dsh"))
        changed[2] = changed[2].copy(model = "new-model")
        val updated = index.update(changed)
        assertEquals("标准", updated.getValue("999").tierLabel)
        assertEquals("低", updated.getValue("998").reasoningLabel)
        assertEquals("new-model", updated.getValue("997").model)
        assertSame(original.getValue("996"), updated.getValue("996"))
        assertEquals("Fast", original.getValue("999").tierLabel)
        assertTrue(index.update(emptyList()).isEmpty())
        assertEquals(setOf("999"), index.update(changed.take(1)).keys)
    }

    @Test fun aLargeOptionListKeepsStableOrderAndSeparatesLookingUpAnOptionFromApplyingIt() {
        val model = ConfigurationField.MODEL
        val rows = List(1_000) { session("$it").copy(model = "model-$it").sessionConfiguration() }
        val current = checkNotNull(rows[987].option(model))
        val search = SessionConfigurationSearch("", mapOf(model to current))
        val choices = search.choices(model, rows.asSequence())
        assertEquals(current, choices.options("").first())
        assertEquals(choices.options(""), search.choices(model, rows.asReversed().asSequence()).options(""))
        assertEquals(11, choices.options(" MODEL-98 ").size)
        assertEquals(listOf(current), choices.options("model-987"))
        assertEquals(listOf(rows[987]), rows.filter(search::matches))
        val effort = search.choices(ConfigurationField.EFFORT, rows.asSequence())
        assertEquals(effort.options("极高"), effort.options("XHIGH"))
        assertEquals(1, effort.options("XHIGH").size)
    }

    @Test fun configurationBrowsingKeepsWorkbenchScopeAndDoesNotExpandBatchActions() {
        val base = session().copy(pinned = true)
        val other = session("second").copy(active = false, hasConversationContent = true)
        val archived = session("old").copy(metadata = base.metadata?.copy(lifecycleState = "archived"))
        val all = listOf(base, other, archived)
        val pinned = workbenchRows(all, WorkbenchFilterState(focus = TaskFocus.PINNED), LastSeenState(), "", emptyList())
        assertEquals(listOf(base), pinned.configurationWindows(searching = false))
        val filtered = workbenchRows(all, WorkbenchFilterState(), LastSeenState(), "second", emptyList())
        assertEquals(listOf(other), filtered.configurationWindows(searching = true))
        val regular = workbenchRows(all, WorkbenchFilterState(), LastSeenState(), "fast", emptyList())
        assertTrue(regular.unread.isEmpty())
        assertTrue(regular.cleanup.isEmpty())
        assertTrue(regular.search.isEmpty())
    }

    @Test fun switcherConfigurationHitsRespectDirectoryAndUnreadScopes() {
        val here = session()
        val elsewhere = session("other", path = "D:/elsewhere")
        val all = listOf(here, elsewhere)
        val hits = all.associate { it.id to it.sessionConfiguration() }
            .filterValues(SessionConfigurationSearch("fast")::matches).keys
        val seen = LastSeenState(lastSeen = mapOf(here.id to here.updatedAt))
        assertEquals(listOf(here), navigatorRows(all, seen, NavigatorMode.WINDOWS, "fast", here, hits))
        assertEquals(listOf(elsewhere), navigatorRows(all, seen, NavigatorMode.UNREAD, "fast", configurationMatches = hits))
        assertTrue(navigatorRows(all, seen, NavigatorMode.ACTIVITY, "fast").isEmpty())
    }
}
