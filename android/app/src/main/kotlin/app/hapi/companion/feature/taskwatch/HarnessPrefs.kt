package app.hapi.companion.feature.taskwatch

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray

// AgentConnectorManifestSchema also allows custom ACP connectors.
private val agentFilterId = Regex("[a-z0-9][a-z0-9_-]{0,63}")

internal fun normalizeAgentFilters(values: Iterable<String>): Set<String> =
    values.mapNotNullTo(mutableSetOf()) { it.trim().lowercase().takeIf(agentFilterId::matches) }

/**
 * Process-wide reactive mirror of [HarnessPrefs] feature switches so Compose UI
 * and services react immediately with zero stale fake switches (RL-4).
 */
internal object HarnessPrefsRuntime {
    private val mutableIslandEnabled = MutableStateFlow(true)
    val islandEnabled: StateFlow<Boolean> = mutableIslandEnabled.asStateFlow()

    private val mutableCodeWrapEnabled = MutableStateFlow(true)
    val codeWrapEnabled: StateFlow<Boolean> = mutableCodeWrapEnabled.asStateFlow()

    private val mutableDiffSoftWrapEnabled = MutableStateFlow(true)
    val diffSoftWrapEnabled: StateFlow<Boolean> = mutableDiffSoftWrapEnabled.asStateFlow()

    private val mutableSelectedAgentFlavors = MutableStateFlow<Set<String>>(emptySet())
    val selectedAgentFlavors: StateFlow<Set<String>> = mutableSelectedAgentFlavors.asStateFlow()

    fun syncFrom(context: Context) {
        val prefs = HarnessPrefs(context)
        mutableIslandEnabled.value = prefs.islandEnabled()
        mutableCodeWrapEnabled.value = prefs.codeWrapEnabled()
        mutableDiffSoftWrapEnabled.value = prefs.diffSoftWrapEnabled()
        mutableSelectedAgentFlavors.value = prefs.selectedAgentFlavors()
    }

    fun updateIslandEnabled(enabled: Boolean) {
        mutableIslandEnabled.value = enabled
    }

    fun updateCodeWrapEnabled(enabled: Boolean) {
        mutableCodeWrapEnabled.value = enabled
    }

    fun updateDiffSoftWrapEnabled(enabled: Boolean) {
        mutableDiffSoftWrapEnabled.value = enabled
    }

    fun updateSelectedAgentFlavors(flavors: Set<String>) {
        mutableSelectedAgentFlavors.value = flavors
    }
}

/** Small user choices; contains no authentication material. */
internal class HarnessPrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("anyharness", Context.MODE_PRIVATE)
    fun list(key: String, defaults: List<String> = emptyList()): List<String> {
        val raw = prefs.getString(key, null) ?: return defaults
        return runCatching { val array = JSONArray(raw); List(array.length()) { array.getString(it) } }.getOrDefault(defaults)
    }
    fun saveList(key: String, values: List<String>) { prefs.edit().putString(key, JSONArray(values).toString()).apply() }
    fun model(agent: String): String? = prefs.getString("model:$agent", null)
    fun saveModel(agent: String, value: String?) { prefs.edit().putString("model:$agent", value ?: "auto").apply() }
    /** Remembers the batch default native Agent per directory with a global fallback (FR-2.3). */
    fun lastAgent(directoryKey: String? = null): String? {
        if (!directoryKey.isNullOrBlank()) {
            prefs.getString("batch_agent:$directoryKey", null)?.let { return it }
        }
        return prefs.getString("batch_agent:global", null)
    }
    fun saveLastAgent(agent: String, directoryKey: String? = null) {
        prefs.edit().apply {
            putString("batch_agent:global", agent)
            if (!directoryKey.isNullOrBlank()) putString("batch_agent:$directoryKey", agent)
        }.apply()
    }
    fun saveTarget(target: WatchTarget) {
        prefs.edit().putString("hub", target.hubUrl).putString("session", target.sessionId).putString("task", target.taskId).apply()
    }
    fun lastTarget(): WatchTarget? {
        val hub = prefs.getString("hub", null) ?: return null
        val session = prefs.getString("session", null) ?: return null
        return WatchTarget(hub, session, true, prefs.getString("task", null))
    }
    fun clearTarget() { prefs.edit().remove("hub").remove("session").remove("task").apply() }
    fun reading(key: String) = Triple(prefs.getInt("reading:$key:index", 0), prefs.getInt("reading:$key:offset", 0), prefs.getBoolean("reading:$key:tail", true))
    fun saveReading(key: String, index: Int, offset: Int, tail: Boolean) {
        prefs.edit().putInt("reading:$key:index", index).putInt("reading:$key:offset", offset).putBoolean("reading:$key:tail", tail).apply()
    }
    fun islandEnabled(): Boolean = prefs.getBoolean("island:enabled", true)
    fun setIslandEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("island:enabled", enabled).apply()
        HarnessPrefsRuntime.updateIslandEnabled(enabled)
    }
    fun islandAutoHideInApp(): Boolean = prefs.getBoolean("island:auto_hide_in_app", true)
    fun setIslandAutoHideInApp(enabled: Boolean) { prefs.edit().putBoolean("island:auto_hide_in_app", enabled).apply() }
    fun codeWrapEnabled(): Boolean = prefs.getBoolean("ui:code_wrap", true)
    fun setCodeWrapEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("ui:code_wrap", enabled).apply()
        HarnessPrefsRuntime.updateCodeWrapEnabled(enabled)
    }
    fun diffSoftWrapEnabled(): Boolean = prefs.getBoolean("ui:diff_soft_wrap", true)
    fun setDiffSoftWrapEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("ui:diff_soft_wrap", enabled).apply()
        HarnessPrefsRuntime.updateDiffSoftWrapEnabled(enabled)
    }
    fun selectedAgentFlavors(): Set<String> =
        normalizeAgentFilters(list("ui:selected_agent_flavors"))
    fun setSelectedAgentFlavors(flavors: Set<String>) {
        val normalized = normalizeAgentFilters(flavors)
        saveList("ui:selected_agent_flavors", normalized.sorted())
        HarnessPrefsRuntime.updateSelectedAgentFlavors(normalized)
    }
    fun capsulePosition(): Pair<Int, Int>? {
        if (!prefs.contains("capsule:x") || !prefs.contains("capsule:y")) return null
        return prefs.getInt("capsule:x", 0) to prefs.getInt("capsule:y", 0)
    }
    fun saveCapsulePosition(x: Int, y: Int) {
        prefs.edit().putInt("capsule:x", x).putInt("capsule:y", y).apply()
    }
    companion object {
        val CAPSULE_ACTIONS = listOf("files", "model", "agent", "modes", "usage")
        val NOTIFICATION_ACTIONS = listOf("reply", "stop", "resume", "approval", "open")
    }
}
