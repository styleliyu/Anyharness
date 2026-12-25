package app.hapi.companion.feature.settings

internal data class PromptLibraryState(
    val target: PromptScope?,
    val original: SavedPrompt? = null,
    val editing: Boolean = false,
    val name: String = original?.name.orEmpty(),
    val body: String = original?.body.orEmpty(),
) {
    val browsing: Boolean get() = !editing && original == null

    fun availableIn(directory: PromptScope?): Boolean =
        target == null || target.storageKey() == directory?.storageKey()
}
