package app.hapi.companion.feature.settings

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * Editable one-handed quick reply phrases persisted in DataStore (PRD v0.9.0 FR-1.2).
 * Consumed by Chat composer `+` menu and Dynamic Island expanded composer, and
 * edited inside Settings -> Appearance & Reading.
 */
class QuickPromptPrefs(private val dataStore: DataStore<Preferences>) {

    val prompts: Flow<List<String>> = dataStore.data.map { prefs ->
        decodePrompts(prefs[KEY_QUICK_PROMPTS])
    }

    suspend fun savePrompts(rawList: List<String>) {
        val cleaned = normalizePrompts(rawList)
        dataStore.edit { prefs ->
            prefs[KEY_QUICK_PROMPTS] = Json.encodeToString(ListSerializer(String.serializer()), cleaned)
        }
    }

    suspend fun resetDefaults() {
        dataStore.edit { prefs -> prefs.remove(KEY_QUICK_PROMPTS) }
    }

    companion object {
        private val KEY_QUICK_PROMPTS = stringPreferencesKey("quick_prompt_phrases_v1")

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

        fun decodePrompts(encoded: String?): List<String> {
            if (encoded.isNullOrBlank()) return DEFAULT_PROMPTS
            return runCatching {
                normalizePrompts(Json.decodeFromString(ListSerializer(String.serializer()), encoded))
            }.getOrDefault(DEFAULT_PROMPTS)
        }
    }
}
