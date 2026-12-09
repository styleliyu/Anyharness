package app.hapi.companion.feature.newsession

/** A `(wire value, display label)` pair for option pickers. */
data class OptionItem(val value: String, val label: String, val enabled: Boolean = true)

/** Static option catalogs for the new-session create form. */
object NewSessionCatalogs {

    /** Static codex fallback when the model row advertises no efforts. */
    val CODEX_REASONING_EFFORTS: List<OptionItem> = listOf(
        OptionItem("default", "Default"),
        OptionItem("low", "Low"),
        OptionItem("medium", "Medium"),
        OptionItem("high", "High"),
        OptionItem("xhigh", "XHigh"),
    )

    /** Capitalized label for a server-advertised effort id (`high` → `High`). */
    fun effortLabel(value: String): String =
        value.replaceFirstChar { if (it.isLowerCase()) it.titlecase() else it.toString() }
}
