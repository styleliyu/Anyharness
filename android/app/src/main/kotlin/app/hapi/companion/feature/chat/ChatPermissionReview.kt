package app.hapi.companion.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import app.hapi.companion.di.HubGraph
import app.hapi.data.api.acceptsPermissionActions
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.Session
import kotlinx.coroutines.isActive

private fun Session.canReview(): Boolean {
    val meta = metadata ?: return false
    return acceptsPermissionActions() && namespace.isNotBlank() && meta.path.isNotBlank() && queueControl?.settled != false
}

private fun Session.sameTargetAs(displayed: Session): Boolean {
    val target = displayed.metadata ?: return false
    val current = metadata ?: return false
    return canReview() && displayed.canReview() && id == displayed.id && namespace == displayed.namespace &&
        createdAt == displayed.createdAt && agentStateVersion >= displayed.agentStateVersion &&
        metadataVersion >= displayed.metadataVersion && current.machineId == target.machineId &&
        current.path == target.path && current.worktree == target.worktree && current.host == target.host &&
        current.flavor == target.flavor
}

internal fun samePendingRequest(
    displayed: Session?,
    latest: Session?,
    requestId: String,
    displayedEpoch: Long?,
    latestEpoch: Long?,
): Boolean {
    if (requestId.isBlank() || displayedEpoch == null || latestEpoch != displayedEpoch) return false
    val request = displayed?.agentState?.requests?.get(requestId) ?: return false
    return latest != null && latest.sameTargetAs(displayed) && latest.agentState?.requests?.get(requestId) == request
}

/** Keep the rendered request fixed while checking newer SSE and REST snapshots. */
internal class ChatPermissionReview(
    val displayed: Session,
    val epoch: Long,
    val currentEpoch: () -> Long?,
    val readSession: suspend () -> Session?,
) {
    suspend fun verify(sessionId: String, requestId: String?, current: () -> Session?): Boolean {
        fun matches(session: Session?): Boolean = if (requestId != null) {
            samePendingRequest(displayed, session, requestId, epoch, currentEpoch())
        } else {
            // A successful denial normally removes the request before the note is sent.
            currentEpoch() == epoch && session?.sameTargetAs(displayed) == true
        }
        if (displayed.id != sessionId || !matches(current())) return false
        return matches(readSession()) && matches(current())
    }
}

@Composable
internal fun rememberChatPermissionReview(hub: HubGraph?, displayed: Session?): ChatPermissionReview? {
    if (hub == null || displayed == null || !displayed.canReview() || displayed.agentState?.requests.isNullOrEmpty()) {
        return null
    }
    val connection = remember(hub, displayed.id) {
        hub.sseEngine.connectionState(SseSubscriptionKey.Session(displayed.id))
    }
    val state by connection.collectAsState()
    val namespace by hub.namespace.collectAsState()
    val epoch = state.connectedEpoch ?: return null
    if (namespace != displayed.namespace) return null
    val machineId = displayed.metadata?.machineId
    if (!machineId.isNullOrBlank()) {
        val machines by hub.machineStore.machines.collectAsState()
        if (machines.none { it.active && it.id == machineId && it.namespace == displayed.namespace }) {
            LaunchedEffect(hub, machineId, epoch) { hub.machineStore.scheduleRefresh() }
            return null
        }
    }
    return remember(hub, displayed, epoch) {
        ChatPermissionReview(
            displayed, epoch,
            currentEpoch = {
                connection.value.connectedEpoch?.takeIf { hub.scope.isActive && hub.namespace.value == displayed.namespace }
            },
            readSession = {
                val api = hub.session.api
                val online = machineId.isNullOrBlank() || api.getMachines().machines.any {
                    it.active && it.id == machineId && it.namespace == displayed.namespace
                }
                if (online) api.getSession(displayed.id).session else null
            },
        )
    }
}
