package app.hapi.companion.feature.newsession

/** A `(wire value, display label)` pair for option pickers. */
data class OptionItem(val value: String, val label: String, val enabled: Boolean = true)

/** Static option catalogs for the new-session create form. */
object NewSessionCatalogs {

    /** Static codex fallback when the model row advertises no efforts. */
    val CODEX_REASONING_EFFORTS: List<OptionItem> = listOf(
        OptionItem("default", "默认"),
        OptionItem("low", "低"),
        OptionItem("medium", "中"),
        OptionItem("high", "高"),
        OptionItem("xhigh", "极高"),
    )

    fun effortLabel(value: String): String =
        CODEX_REASONING_EFFORTS.firstOrNull { it.value == value }?.label ?: value
}
