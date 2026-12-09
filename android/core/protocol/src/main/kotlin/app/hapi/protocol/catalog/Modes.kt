package app.hapi.protocol.catalog

/**
 * Permission-mode / collaboration-mode catalogs — data port of
 * `shared/src/modes.ts`. Labels and tones are carried verbatim from the TS
 * source (en labels; i18n is a UI concern).
 */
enum class PermissionModeTone {
    Neutral,
    Info,
    Warning,
    Danger,
}

/**
 * All permission modes across active flavors (`PERMISSION_MODES` — declaration
 * order preserved, it is the canonical listing order).
 */
enum class PermissionMode(
    val wireId: String,
    val label: String,
    val tone: PermissionModeTone,
) {
    Default("default", "Default", PermissionModeTone.Neutral),
    Auto("auto", "Auto", PermissionModeTone.Warning),
    Plan("plan", "Plan Mode", PermissionModeTone.Info),
    AutoReview("autoReview", "Auto", PermissionModeTone.Warning),
    ReadOnly("read-only", "Read Only", PermissionModeTone.Warning),
    Yolo("yolo", "Yolo", PermissionModeTone.Danger),
    RequestReview("request-review", "Request Review", PermissionModeTone.Neutral),
    AgentDecides("agent-decides", "Agent Decides", PermissionModeTone.Warning),
    AlwaysProceed("always-proceed", "Always Proceed", PermissionModeTone.Danger),
    ;

    companion object {
        private val BY_WIRE_ID: Map<String, PermissionMode> = entries.associateBy { it.wireId }

        /** Resolve a wire string; unknown → null (render raw, offer no switch). */
        fun fromWireId(raw: String?): PermissionMode? = raw?.let(BY_WIRE_ID::get)
    }
}

object PermissionModes {
    /** `AGY_PERMISSION_MODES`. */
    val AGY = listOf(PermissionMode.RequestReview, PermissionMode.AgentDecides, PermissionMode.AlwaysProceed)

    /** `CODEX_PERMISSION_MODES`. */
    val CODEX = listOf(
        PermissionMode.Default, PermissionMode.ReadOnly,
        PermissionMode.AutoReview, PermissionMode.Yolo,
    )

    /** `DSH_PERMISSION_MODES` (matches `shared/src/modes.ts`). */
    val DSH = listOf(PermissionMode.Default, PermissionMode.Auto, PermissionMode.Plan)

    /** `getPermissionModesForFlavor`: returns active flavor modes, or empty for unknown/null. */
    fun forFlavor(flavor: String?): List<PermissionMode> = when (flavor) {
        "codex" -> CODEX
        "dsh" -> DSH
        "agy" -> AGY
        else -> emptyList()
    }

    /** `isPermissionModeAllowedForFlavor`. */
    fun isAllowedForFlavor(mode: PermissionMode, flavor: String?): Boolean =
        mode in forFlavor(flavor)
}

/** `CODEX_COLLABORATION_MODES` + labels. */
enum class CodexCollaborationMode(val wireId: String, val label: String) {
    Default("default", "Default"),
    Plan("plan", "Plan"),
    ;

    companion object {
        private val BY_WIRE_ID: Map<String, CodexCollaborationMode> = entries.associateBy { it.wireId }

        fun fromWireId(raw: String?): CodexCollaborationMode? = raw?.let(BY_WIRE_ID::get)
    }
}
