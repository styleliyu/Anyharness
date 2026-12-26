package app.hapi.companion.feature.home

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.AgentConnectorManifest
import app.hapi.protocol.wire.BuiltinConnectors
import app.hapi.protocol.wire.SessionSummary

/**
 * Loads connector manifests from Hub (`GET /api/connectors`) with immediate fallback to
 * [BuiltinConnectors.manifests] + any observed session flavors so filter chips dynamically
 * support 4th..Nth custom ACP agents with zero hardcoded vendor lists (FR-0.4 / RL-7).
 */
@Composable
fun rememberDynamicFilterFlavors(
    hub: HubGraph?,
    sessions: List<SessionSummary>,
): List<Pair<String?, String>> {
    var manifests by remember(hub?.hubUrl) {
        mutableStateOf<List<AgentConnectorManifest>>(BuiltinConnectors.manifests)
    }
    LaunchedEffect(hub?.hubUrl) {
        if (hub == null) return@LaunchedEffect
        val fetched = runCatching { hub.session.api.getConnectors() }.getOrNull()
        val remote = fetched?.connectors?.map { it.manifest }.orEmpty()
        if (remote.isNotEmpty()) {
            manifests = remote
        }
    }
    val observed = remember(sessions) {
        sessions.mapNotNull { it.metadata?.flavor?.trim()?.lowercase() }.distinct()
    }
    return remember(manifests, observed) {
        BuiltinConnectors.buildFilterChips(manifests, observed).map { (id, label) ->
            id to agentFilterLabel(id, label)
        }
    }
}

internal fun agentFilterLabel(id: String?, label: String): String =
    if ((id == "agy" || id == "dsh") && label.equals(id, ignoreCase = true)) agentDisplayName(id) else label
