package app.hapi.protocol.catalog

/**
 * Agent flavor catalog — port of `shared/src/modes.ts` (`AGENT_FLAVORS`) and
 * `shared/src/flavors.ts` (capabilities/labels). Wire models keep flavor as a
 * raw string; resolve it here. Unknown strings map to [AgentFlavor.Other] so
 * sessions from a newer hub or custom ACP connectors stay renderable.
 */
sealed interface AgentFlavor {
    /** Wire id (`metadata.flavor`). */
    val id: String

    data object Agy : AgentFlavor { override val id = "agy" }
    data object Codex : AgentFlavor { override val id = "codex" }
    data object Dsh : AgentFlavor { override val id = "dsh" }

    /** A flavor this client build does not know. */
    data class Other(val raw: String) : AgentFlavor {
        override val id: String get() = raw
    }

    companion object {
        /** `AGENT_FLAVORS` — declaration order preserved. */
        val KNOWN: List<AgentFlavor> = listOf(Agy, Codex, Dsh)

        /** `CREATABLE_AGENT_FLAVORS`: flavors offered when creating a session. */
        val CREATABLE: List<AgentFlavor> = KNOWN

        private val BY_ID: Map<String, AgentFlavor> = KNOWN.associateBy { it.id }

        /** Resolve a wire flavor string; `null` stays `null`, unknown → [Other]. */
        fun from(raw: String?): AgentFlavor? {
            if (raw == null) return null
            return BY_ID[raw] ?: Other(raw)
        }

        /** `isKnownFlavor` (`shared/src/flavors.ts`). */
        fun isKnown(raw: String?): Boolean = raw != null && raw in BY_ID
    }
}

/** Capability ids (`Capabilities` in `shared/src/flavors.ts`). */
enum class FlavorCapability {
    ModelChange,
    Effort,
}

object Flavors {
    private val CAPS: Map<String, Set<FlavorCapability>> = mapOf(
        "agy" to setOf(FlavorCapability.ModelChange, FlavorCapability.Effort),
        "codex" to setOf(FlavorCapability.ModelChange),
        "dsh" to setOf(FlavorCapability.ModelChange, FlavorCapability.Effort),
    )

    private val LABELS: Map<String, String> = mapOf(
        "agy" to "Antigravity",
        "codex" to "Codex",
        "dsh" to "DeepSeek Harness",
    )

    fun hasCapability(flavor: String?, capability: FlavorCapability): Boolean =
        CAPS[flavor]?.contains(capability) == true

    /** `getFlavorLabel`: unknown → `"Unknown"`. */
    fun label(flavor: String?): String = LABELS[flavor] ?: "Unknown"

    fun supportsModelChange(flavor: String?): Boolean =
        hasCapability(flavor, FlavorCapability.ModelChange)

    fun supportsEffort(flavor: String?): Boolean =
        hasCapability(flavor, FlavorCapability.Effort)

    /** `isCodexFamilyFlavor`: flavors sharing the codex-style generic envelope UX. */
    fun isCodexFamily(flavor: String?): Boolean = flavor == "codex"
}
