package app.hapi.companion.feature.settings

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

private val stringList = ListSerializer(String.serializer())
private val projectList = ListSerializer(SavedPrompt.serializer())
private val drivePath = Regex("^[A-Za-z]:[/\\\\]")
private val windowsSeparators = Regex("[/\\\\]+")

internal data class PromptScope(
    val hubUrl: String,
    val namespace: String,
    val machineId: String,
    val path: String,
) {
    fun storageKey(): Preferences.Key<String> {
        val directory = if (drivePath.containsMatchIn(path)) {
            val normalized = path.replace(windowsSeparators, "/").lowercase()
            if (normalized.length == 3) normalized else normalized.trimEnd('/')
        } else {
            path.trimEnd('/').ifEmpty { "/" }
        }
        val identity = Json.encodeToString(stringList, listOf(hubUrl, namespace, machineId, directory))
        return stringPreferencesKey("quick_prompt_project_v1:" + identity)
    }
}

@Serializable
internal data class SavedPrompt(val id: String, val name: String, val body: String)

class QuickPromptPrefs(private val dataStore: DataStore<Preferences>) {
    private val preferences = dataStore.data.catch { error ->
        if (error is IOException) emit(emptyPreferences()) else throw error
    }
    val prompts: Flow<List<String>> = preferences.map { decodePrompts(it[KEY_QUICK_PROMPTS]) }.distinctUntilChanged()

    internal fun library(scope: PromptScope?): Flow<List<SavedPrompt>> {
        val key = scope?.storageKey()
        return preferences.map { it.readLibrary(key, allowDefaultsOnError = true).orEmpty() }.distinctUntilChanged()
    }

    internal suspend fun save(scope: PromptScope?, original: SavedPrompt?, name: String, body: String): String? {
        if (body.isBlank()) return "请输入指令内容"
        if (scope == null && body.trim().length > MAX_PROMPT_LENGTH) return "全局指令最多 $MAX_PROMPT_LENGTH 个字"
        if (scope != null && name.isBlank()) return "请输入指令名称"
        val next = SavedPrompt(
            id = original?.id ?: UUID.randomUUID().toString(),
            name = if (scope == null) "" else name.trim(),
            body = if (scope == null) body.trim() else body,
        )
        return update(scope, original, next)
    }

    internal suspend fun delete(scope: PromptScope?, original: SavedPrompt): String? = update(scope, original, null)

    private suspend fun update(scope: PromptScope?, original: SavedPrompt?, next: SavedPrompt?): String? {
        val key = scope?.storageKey()
        var error: String? = null
        try {
            dataStore.edit { prefs ->
                val items = prefs.readLibrary(key) ?: run {
                    error = "无法读取原有指令，请稍后重试"
                    return@edit
                }
                val index = original?.let(items::indexOf) ?: -1
                error = when {
                    original != null && index < 0 -> "指令已修改或删除，请重新打开"
                    next != null && scope == null && items.any { it.id != next.id && it.body == next.body } ->
                        "已有相同的全局指令"
                    next != null && scope != null && items.any { it.id != next.id && it.name == next.name } ->
                        "当前目录已有同名指令"
                    original == null && scope == null && items.size >= MAX_PROMPTS -> "最多保存 $MAX_PROMPTS 条全局指令"
                    else -> null
                }
                if (error != null) return@edit
                val updated = items.toMutableList()
                when {
                    next == null -> updated.removeAt(index)
                    original == null -> updated.add(next)
                    else -> updated[index] = next
                }
                prefs.writeLibrary(key, updated)
            }
        } catch (_: IOException) {
            return "无法保存指令，请检查本机存储"
        }
        return error
    }

    private fun Preferences.readLibrary(
        key: Preferences.Key<String>?,
        allowDefaultsOnError: Boolean = false,
    ): List<SavedPrompt>? {
        if (key != null) {
            val encoded = this[key] ?: return emptyList()
            val items = runCatching { Json.decodeFromString(projectList, encoded) }.getOrNull() ?: return null
            val ids = mutableSetOf<String>()
            return items.takeIf { list -> list.all { it.id.isNotBlank() && ids.add(it.id) } }
        }

        // Display defaults must never become the starting point for editing a damaged list.
        val encoded = this[KEY_QUICK_PROMPTS]
        val bodies = if (encoded == null || allowDefaultsOnError) {
            decodePrompts(encoded)
        } else {
            val stored = decodeStrings(encoded) ?: return null
            if (stored.isNotEmpty() && stored != normalizePrompts(stored)) return null
            stored
        }
        val ids = decodeStrings(this[KEY_GLOBAL_IDS])?.takeIf {
            it.size == bodies.size && it.none(String::isBlank) && it.distinct().size == it.size
        }
        return bodies.mapIndexed { index, body -> SavedPrompt(ids?.get(index) ?: "global-$index", "", body) }
    }

    private fun MutablePreferences.writeLibrary(key: Preferences.Key<String>?, items: List<SavedPrompt>) {
        if (key == null) {
            this[KEY_QUICK_PROMPTS] = Json.encodeToString(stringList, items.map { it.body })
            this[KEY_GLOBAL_IDS] = Json.encodeToString(stringList, items.map { it.id })
        } else if (items.isEmpty()) {
            remove(key)
        } else {
            this[key] = Json.encodeToString(projectList, items)
        }
    }

    suspend fun savePrompts(rawList: List<String>) {
        val cleaned = normalizePrompts(rawList)
        dataStore.edit { prefs ->
            val current = prefs.readLibrary(null)?.associateBy { it.body } ?: throw IOException("无法读取原有全局指令")
            prefs.writeLibrary(null, cleaned.map { current[it] ?: SavedPrompt(UUID.randomUUID().toString(), "", it) })
        }
    }

    suspend fun resetDefaults() {
        dataStore.edit { prefs ->
            prefs.remove(KEY_QUICK_PROMPTS)
            prefs.remove(KEY_GLOBAL_IDS)
        }
    }

    companion object {
        private val KEY_QUICK_PROMPTS = stringPreferencesKey("quick_prompt_phrases_v1")
        private val KEY_GLOBAL_IDS = stringPreferencesKey("quick_prompt_ids_v1")

        const val MAX_PROMPTS = 6
        const val MAX_PROMPT_LENGTH = 80

        val DEFAULT_PROMPTS: List<String> = listOf(
            "继续",
            "跑测试验证",
            "总结改动与风险",
            "先停一下",
        )

        fun normalizePrompts(rawList: List<String>): List<String> {
            val cleaned = rawList
                .map { it.trim().take(MAX_PROMPT_LENGTH) }
                .filter { it.isNotEmpty() }
                .distinct()
                .take(MAX_PROMPTS)
            return cleaned.ifEmpty { DEFAULT_PROMPTS }
        }

        private fun decodeStrings(encoded: String?): List<String>? =
            encoded?.let { runCatching { Json.decodeFromString(stringList, it) }.getOrNull() }

        fun decodePrompts(encoded: String?): List<String> {
            val stored = decodeStrings(encoded) ?: return DEFAULT_PROMPTS
            return if (stored.isEmpty()) emptyList() else normalizePrompts(stored)
        }
    }
}
