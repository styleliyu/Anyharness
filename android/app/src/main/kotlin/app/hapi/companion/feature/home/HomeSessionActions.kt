package app.hapi.companion.feature.home

import app.hapi.data.store.SessionListStore

internal suspend fun SessionListStore.archiveHomeSession(sessionId: String) {
    archiveSession(sessionId)
    runCatching { refresh() }
}

internal suspend fun SessionListStore.toggleHomeSessionPin(sessionId: String, pinned: Boolean) {
    setPinMode(sessionId, if (pinned) "none" else "project")
}
