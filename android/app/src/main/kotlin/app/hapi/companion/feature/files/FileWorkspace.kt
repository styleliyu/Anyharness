package app.hapi.companion.feature.files

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.WorktreeMetadata
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged

internal data class FileWorkspace(
    val hubUrl: String,
    val namespace: String,
    val sessionId: String,
    val machineId: String,
    val path: String,
    val worktree: WorktreeMetadata?,
) {
    // A single workspace is shared by the file viewer, diff and annotation list.
    val cacheScope: String by lazy {
        val fields = listOf(
            hubUrl, namespace, sessionId, machineId, path, worktree?.basePath, worktree?.worktreePath,
            worktree?.name, worktree?.branch, worktree?.createdAt?.toString(),
        )
        val bytes = fields.joinToString("") { "${it?.length ?: -1}:${it.orEmpty()}" }.toByteArray()
        "workspace-v1-" + Base64.getUrlEncoder().withoutPadding()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes))
    }
}

internal fun fileWorkspace(
    hubUrl: String,
    namespace: String?,
    summary: SessionSummary?,
    detail: Session?,
): FileWorkspace? {
    if (hubUrl.isBlank() || namespace.isNullOrBlank() || summary == null || summary.id.isBlank()) return null
    val meta = summary.metadata ?: return null
    val machine = meta.machineId?.takeIf(String::isNotBlank) ?: return null
    if (meta.path.isBlank()) return null
    // A chat detail may still belong to the previous checkout while SSE catches up.
    if (detail != null) {
        val checkout = detail.metadata ?: return null
        if (detail.id != summary.id || detail.namespace != namespace || checkout.machineId != machine ||
            checkout.path != meta.path || checkout.worktree != meta.worktree) return null
    }
    return FileWorkspace(hubUrl, namespace, summary.id, machine, meta.path, meta.worktree)
}

internal fun HubGraph.currentFileWorkspace(sessionId: String): FileWorkspace? = fileWorkspace(
    hubUrl, namespace.value, sessionStore.sessions.value.firstOrNull { it.id == sessionId },
    sessionStore.currentDetail(sessionId),
)

@Composable
internal fun rememberFileWorkspace(hub: HubGraph, sessionId: String): FileWorkspace? = key(hub, sessionId) {
    val target = remember(hub, sessionId) {
        combine(hub.namespace, hub.sessionStore.sessions, hub.sessionStore.sessionDetail(sessionId)) { ns, rows, detail ->
            fileWorkspace(hub.hubUrl, ns, rows.firstOrNull { it.id == sessionId }, detail)
        }.distinctUntilChanged()
    }
    target.collectAsState(initial = remember(hub, sessionId) { hub.currentFileWorkspace(sessionId) }).value
}
