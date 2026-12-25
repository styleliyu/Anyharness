package app.hapi.companion.feature.settings

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.companion.testPreferencesDataStore
import java.io.File
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class QuickPromptPrefsTest {
    @get:Rule val tmp = TemporaryFolder()
    private val project = PromptScope("https://hub", "one:two", "pc", "D:\\Work\\Repo")
    private val phrasesKey = stringPreferencesKey("quick_prompt_phrases_v1")

    private suspend fun <T> withStore(block: suspend (DataStore<Preferences>, QuickPromptPrefs) -> T): T {
        val job = SupervisorJob()
        val store = testPreferencesDataStore(CoroutineScope(Dispatchers.IO + job), File(tmp.root, "prompts.preferences_pb"))
        return try {
            block(store, QuickPromptPrefs(store))
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test fun legacyPhrasesKeepTheirFormatAndIdentityAcrossEditsAndColdStarts() = runTest {
        val saved = withStore { store, prefs ->
            store.edit { it[phrasesKey] = """["原文","验证"]""" }
            val (first, second) = prefs.library(null).first()
            assertEquals(listOf("原文", "验证"), prefs.prompts.first())
            assertNull(prefs.delete(null, first))
            assertNull(prefs.save(null, second, "不使用名称", "重新验证"))
            assertEquals("""["重新验证"]""", store.data.first()[phrasesKey])
            second.copy(body = "重新验证")
        }
        withStore { store, prefs ->
            assertEquals("", saved.name)
            assertEquals(saved, prefs.library(null).first().single())
            assertNull(prefs.delete(null, saved))
            assertEquals("[]", store.data.first()[phrasesKey])
        }
        withStore { _, prefs ->
            assertTrue(prefs.prompts.first().isEmpty())
            assertTrue(prefs.library(null).first().isEmpty())
            prefs.resetDefaults()
            assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, prefs.prompts.first())
        }
    }

    @Test fun projectLibraryPreservesMultilineContentAndSeparatesEveryScopeComponent() = runTest {
        val body = "  核对以下内容：\n" + "    验证路径和权限\n".repeat(12)
        val posix = project.copy(path = "/Work/Repo")
        val saved = withStore { _, prefs ->
            assertNull(prefs.save(project, null, "验收", body))
            assertNull(prefs.save(posix, null, "验收", "单独保存"))
            assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, prefs.prompts.first())
            prefs.library(project).first().single()
        }
        withStore { _, prefs ->
            assertEquals(body, saved.body)
            assertEquals(saved, prefs.library(project.copy(path = "d:/WORK//repo/")).first().single())
            assertEquals("单独保存", prefs.library(posix.copy(path = "/Work/Repo/")).first().single().body)
            for (other in listOf(
                project.copy(hubUrl = "https://other"),
                project.copy(namespace = "other"),
                project.copy(machineId = "other"),
                project.copy(path = "D:/Work"),
                project.copy(namespace = "one", machineId = "two:pc"),
                posix.copy(path = "/work/repo"),
            )) {
                assertTrue(prefs.library(other).first().isEmpty(), other.toString())
                assertNotNull(prefs.delete(other, saved))
            }
            assertNull(prefs.delete(project, saved))
            assertTrue(prefs.library(project).first().isEmpty())
            assertEquals("单独保存", prefs.library(posix).first().single().body)
        }
    }

    @Test fun simultaneousEditsHaveOneWinnerAndStaleDeletesCannotRemoveIt() = runTest {
        withStore { store, prefs ->
            val secondEditor = QuickPromptPrefs(store)
            assertNull(prefs.save(project, null, "准备", "原始内容"))
            val original = prefs.library(project).first().single()
            assertNull(secondEditor.save(project, null, "检查", "保留"))
            val edits = listOf(
                async { prefs.save(project, original, "准备", "甲") },
                async { secondEditor.save(project, original, "准备", "乙") },
            )
            val results = edits.map { it.await() }
            assertEquals(1, results.count { it == null })
            assertNotNull(prefs.delete(project, original))
            val winner = original.copy(body = if (results.first() == null) "甲" else "乙")
            assertEquals(winner, prefs.library(project).first().first())
            assertNull(secondEditor.delete(project, winner))
            assertNull(prefs.save(project, null, winner.name, winner.body))
            assertNotEquals(winner.id, prefs.library(project).first().last().id)
            assertNotNull(secondEditor.save(project, winner, "重命名", "过期"))
            assertEquals(listOf("保留", winner.body), prefs.library(project).first().map { it.body })
        }
    }

    @Test fun invalidAndOverCapacityWritesDoNotTruncateOrDisplaceExistingPhrases() = runTest {
        withStore { _, prefs ->
            prefs.savePrompts(List(QuickPromptPrefs.MAX_PROMPTS) { "全局 $it" })
            val first = prefs.library(null).first().first()
            val limit = "字".repeat(QuickPromptPrefs.MAX_PROMPT_LENGTH)
            assertNull(prefs.save(null, first, "", limit))
            val full = prefs.library(null).first()
            assertNotNull(prefs.save(null, null, "", "已满"))
            assertNotNull(prefs.save(null, full.first(), "", limit + "！"))
            assertNotNull(prefs.save(null, full.first(), "", full.last().body))
            assertNotNull(prefs.delete(null, first))
            assertEquals(full, prefs.library(null).first())
            assertNotNull(prefs.save(project, null, " ", "内容"))
            assertNotNull(prefs.save(project, null, "名称", "\n"))
            assertNull(prefs.save(project, null, "名称", "原文"))
            assertNotNull(prefs.save(project, null, " 名称 ", "修改"))
            assertEquals("原文", prefs.library(project).first().single().body)
        }
    }

    @Test fun aDamagedProjectListIsNotOverwrittenByAnAdd() = runTest {
        withStore { store, prefs ->
            store.edit { it[project.storageKey()] = "invalid-json" }
            assertTrue(prefs.library(project).first().isEmpty())
            assertNotNull(prefs.save(project, null, "名称", "内容"))
            assertEquals("invalid-json", store.data.first()[project.storageKey()])
        }
    }

    @Test fun displayingDefaultsCannotOverwriteDamagedGlobalStorage() = runTest {
        withStore { store, prefs ->
            store.edit { it[phrasesKey] = "invalid-json" }
            val displayed = prefs.library(null).first()
            assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, displayed.map { it.body })
            assertNotNull(prefs.save(null, null, "", "新增"))
            assertNotNull(prefs.save(null, displayed.first(), "", "替换"))
            assertNotNull(prefs.delete(null, displayed.first()))
            assertFailsWith<IOException> { prefs.savePrompts(listOf("覆盖")) }
            assertNull(prefs.save(project, null, "目录", "仍可保存"))
            assertEquals("invalid-json", store.data.first()[phrasesKey])
            prefs.resetDefaults()
            assertNull(prefs.save(null, null, "", "新增"))
        }
    }

    @Test fun legacyBulkSaveStillNormalizesAndReusesIdsByBody() = runTest {
        withStore { _, prefs ->
            val raw = listOf(" 验证 ", "验证", "", "长".repeat(100)) + List(8) { "项目 $it" }
            prefs.savePrompts(raw)
            val stored = prefs.library(null).first()
            assertEquals(QuickPromptPrefs.normalizePrompts(raw), stored.map { it.body })
            prefs.savePrompts(stored.reversed().map { it.body })
            assertEquals(stored.reversed(), prefs.library(null).first())
            prefs.savePrompts(emptyList())
            assertEquals(QuickPromptPrefs.DEFAULT_PROMPTS, prefs.prompts.first())
        }
    }
}
