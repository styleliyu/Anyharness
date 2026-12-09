package app.hapi.companion.feature.newsession

import app.hapi.protocol.catalog.AgentFlavor
import app.hapi.protocol.catalog.PermissionModes
import app.hapi.protocol.wire.CodexModelSummary
import app.hapi.protocol.wire.SpawnSessionRequest
import kotlinx.serialization.Serializable

/**
 * New-session form model + the pure mapping/validation logic around it.
 * Everything here is Android-free so JVM tests can assert the exact spawn
 * body against `SpawnSessionRequestSchema`.
 */
@Serializable
data class NewSessionForm(
    val machineId: String? = null,
    val directory: String = "",
    /** Flavor id from [AgentFlavor.CREATABLE]. */
    val agent: String = "codex",
    /** `'auto'` = no explicit model (codex/dsh catalog ids). */
    val model: String = "auto",
    /** Launch effort; `'auto'` = omit. */
    val effort: String = "auto",
    /** Codex reasoning effort; `'default'` = omit. */
    val modelReasoningEffort: String = "default",
    /** Native permission mode for codex. */
    val permissionMode: String = "default",
    /** HAPI YOLO preference for flavors using the YOLO toggle (agy). */
    val yolo: Boolean = false,
    /** `'simple' | 'worktree'`. */
    val sessionType: String = SESSION_TYPE_SIMPLE,
    val worktreeName: String = "",
    /** `'standard' | 'fast'` (codex; only sent while the fast tier is visible). */
    val serviceTier: String = "standard",
    /** `'default' | 'plan'` (codex). */
    val collaborationMode: String = "default",
) {
    val trimmedDirectory: String get() = directory.trim()
}

const val SESSION_TYPE_SIMPLE = "simple"
const val SESSION_TYPE_WORKTREE = "worktree"

object NewSessionLogic {

    /** Active flavors sharing the codex-style native permission select. */
    val CODEX_FAMILY_PERMISSION_AGENTS = setOf("codex")

    fun usesCodexFamilyPermissionModes(flavor: String?): Boolean =
        flavor in CODEX_FAMILY_PERMISSION_AGENTS

    fun usesNativePermissionSelect(flavor: String?): Boolean =
        usesCodexFamilyPermissionModes(flavor)

    fun usesSharedPermissionModeState(flavor: String?): Boolean =
        usesNativePermissionSelect(flavor)

    // ------------------------------------------------- launch preferences --

    fun launchPreferenceFrom(form: NewSessionForm): PreferredLaunchSettings = PreferredLaunchSettings(
        model = form.model,
        effort = form.effort,
        modelReasoningEffort = form.modelReasoningEffort,
        permissionMode = form.permissionMode.takeIf { usesSharedPermissionModeState(form.agent) },
    )

    fun resolvePreferredLaunchSettings(
        agent: String?,
        stored: PreferredLaunchSettings?,
    ): PreferredLaunchSettings {
        val model = stored?.model ?: "auto"
        val effort = stored?.effort ?: "auto"
        val modelReasoningEffort = stored?.modelReasoningEffort ?: "default"
        val permissionMode = if (usesSharedPermissionModeState(agent)) {
            stored?.permissionMode
                ?.takeIf { mode -> PermissionModes.forFlavor(agent).any { it.wireId == mode } }
                ?: "default"
        } else {
            null
        }
        return PreferredLaunchSettings(
            model = model,
            effort = effort,
            modelReasoningEffort = modelReasoningEffort,
            permissionMode = permissionMode,
        )
    }

    fun buildSpawnRequest(form: NewSessionForm, codexFastTierVisible: Boolean): SpawnSessionRequest {
        val agent = form.agent
        val resolvedModel = when {
            agent in listOf("codex", "dsh") && form.model != "auto" -> form.model
            else -> null
        }
        return SpawnSessionRequest(
            directory = form.trimmedDirectory,
            agent = agent,
            model = resolvedModel,
            effort = null,
            modelReasoningEffort = if (agent == "codex" && form.modelReasoningEffort != "default") {
                form.modelReasoningEffort
            } else {
                null
            },
            yolo = if (agent == "dsh" || usesNativePermissionSelect(agent)) null else form.yolo,
            permissionMode = if (usesNativePermissionSelect(agent)) form.permissionMode else null,
            sessionType = form.sessionType,
            worktreeName = if (form.sessionType == SESSION_TYPE_WORKTREE) {
                form.worktreeName.trim().ifEmpty { null }
            } else {
                null
            },
            serviceTier = if (agent == "codex" && codexFastTierVisible) form.serviceTier else null,
            collaborationMode = if (agent == "codex" && form.collaborationMode != "default") {
                form.collaborationMode
            } else {
                null
            },
            startingMode = null,
        )
    }

    // ------------------------------------------------------- autocomplete --

    data class ParentQuery(
        val parent: String,
        val prefix: String,
        val separator: String = "/",
    )

    fun parentQuery(input: String): ParentQuery? {
        val text = input.trim()
        val isPosix = text.startsWith("/")
        val isDrive = Regex("^[A-Za-z]:[\\\\/].*").matches(text)
        val isUnc = text.startsWith("\\\\") || text.startsWith("//")
        if (!isPosix && !isDrive && !isUnc) return null

        val lastForward = text.lastIndexOf('/')
        val lastBackward = text.lastIndexOf('\\')
        val separatorIndex = maxOf(lastForward, lastBackward)
        if (separatorIndex < 0) return null
        val separator = text[separatorIndex].toString()
        val rawParent = text.substring(0, separatorIndex)
        val parent = when {
            separatorIndex == 0 -> separator
            Regex("^[A-Za-z]:$").matches(rawParent) -> rawParent + separator
            rawParent.isEmpty() && isUnc -> separator + separator
            else -> rawParent
        }
        return ParentQuery(
            parent = parent,
            prefix = text.substring(separatorIndex + 1),
            separator = separator,
        )
    }

    fun buildSuggestions(
        query: ParentQuery,
        entries: List<app.hapi.protocol.wire.MachineDirectoryEntry>,
        limit: Int = 8,
    ): List<String> {
        val base = if (query.parent.endsWith('/') || query.parent.endsWith('\\')) {
            query.parent
        } else {
            query.parent + query.separator
        }
        return entries.asSequence()
            .filter { it.type == "directory" }
            .filter { it.name.startsWith(query.prefix, ignoreCase = true) }
            .map { "$base${it.name}" }
            .take(limit)
            .toList()
    }

    // ------------------------------------------------------- recent paths --

    const val MAX_RECENT_PATHS = 8

    fun pushRecent(existing: List<String>, path: String, cap: Int = MAX_RECENT_PATHS): List<String> {
        val trimmed = path.trim()
        if (trimmed.isEmpty()) return existing
        return (listOf(trimmed) + existing.filter { it != trimmed }).take(cap)
    }

    // ---------------------------------------------------------- worktree --

    fun worktreeNameError(name: String): String? {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return null
        return if (trimmed.none { it.isLetterOrDigit() }) {
            "Name needs at least one letter or digit"
        } else {
            null
        }
    }

    // ------------------------------------------------------ codex catalog --

    fun resolveCodexModel(models: List<CodexModelSummary>, model: String): CodexModelSummary? {
        val normalized = model.trim()
        if (normalized.isEmpty() || normalized == "auto") {
            return models.firstOrNull { it.isDefault } ?: models.firstOrNull()
        }
        return models.firstOrNull { it.id == normalized }
    }

    fun codexModelAdvertisesFastTier(model: String, models: List<CodexModelSummary>): Boolean {
        if (models.isEmpty()) return false
        val normalized = model.trim().lowercase()
        val active = if (normalized.isNotEmpty() && normalized != "auto") {
            models.firstOrNull { it.id.trim().lowercase() == normalized }
        } else {
            models.firstOrNull { it.isDefault }
        }
        return active?.serviceTiers?.any { it.trim().contains("fast", ignoreCase = true) } == true
    }

    fun codexReasoningEfforts(models: List<CodexModelSummary>, model: String): List<String>? {
        val efforts = resolveCodexModel(models, model)?.supportedReasoningEfforts ?: return null
        val normalized = efforts.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.distinct()
        return normalized.ifEmpty { null }
    }

    // ------------------------------------------------------------- drafts --

    fun sanitizeDraft(draft: NewSessionForm): NewSessionForm {
        val creatable = AgentFlavor.CREATABLE.any { it.id == draft.agent }
        val base = if (creatable) draft else NewSessionForm(
            machineId = draft.machineId,
            directory = draft.directory,
            agent = "codex",
            yolo = draft.yolo,
            sessionType = draft.sessionType,
            worktreeName = draft.worktreeName,
        )
        val allowedModes = PermissionModes.forFlavor(base.agent).map { it.wireId }
        val sessionType = if (base.sessionType == SESSION_TYPE_WORKTREE) SESSION_TYPE_WORKTREE else SESSION_TYPE_SIMPLE
        return base.copy(
            permissionMode = if (base.permissionMode in allowedModes) base.permissionMode else "default",
            serviceTier = if (base.serviceTier == "fast") "fast" else "standard",
            collaborationMode = if (base.collaborationMode == "plan") "plan" else "default",
            sessionType = sessionType,
        )
    }
}
