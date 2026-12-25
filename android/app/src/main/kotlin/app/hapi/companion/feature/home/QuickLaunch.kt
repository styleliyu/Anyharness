package app.hapi.companion.feature.home

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SendMessageRequest
import java.util.UUID
import kotlinx.coroutines.delay

internal data class DirectoryCandidate(
    val machineId: String,
    val path: String,
    val displayName: String,
    val machineLabel: String,
    val isScratch: Boolean = false,
    val preferredAgent: String? = null,
) {
    val key = directoryKey(machineId, path)

    fun draftKey(hubUrl: String, agent: String): String =
        "launch:${hubUrl.length}:$hubUrl:${machineId.length}:$key:${agent.length}:$agent"
}

internal fun launchDirectories(
    grouping: DirectoryGroupingResult,
    machines: List<Machine>,
    initial: DirectoryCandidate?,
): List<DirectoryCandidate> {
    val online = machines.filter { it.active }.associateBy { it.id }
    fun label(machine: Machine) = machine.metadata?.displayName ?: machine.metadata?.host ?: machine.id
    return buildList {
        if (initial != null) {
            val host = online[initial.machineId]
            if (host != null && initial.path.isNotBlank()) {
                val scratch = grouping.scratchRootsByMachine[host.id]?.let { directoryKey(host.id, it) } == initial.key
                add(initial.copy(machineLabel = label(host), isScratch = scratch))
            }
        }
        for (machine in online.values) {
            val path = grouping.scratchRootsByMachine[machine.id] ?: continue
            add(DirectoryCandidate(machine.id, path, "自由对话", label(machine), isScratch = true))
        }
        val dirs = grouping.directories.filterNot { it.isScratch }.sortedByDescending { dir ->
            grouping.sessionsByDir[dir.key].orEmpty().maxOfOrNull { it.updatedAt } ?: 0L
        }
        for (dir in dirs) {
            val machine = online[dir.machineId] ?: continue
            add(DirectoryCandidate(machine.id, dir.path, dir.displayName, label(machine)))
        }
    }.distinctBy { it.key }
}

internal fun pickDirectory(candidates: List<DirectoryCandidate>, key: String?): DirectoryCandidate? =
    if (key == null) candidates.firstOrNull() else candidates.firstOrNull { it.key == key }

internal fun orderLaunchAgents(available: List<String>): List<String> =
    (listOf("agy", "codex", "dsh").filter { it in available } + available).distinct()

internal suspend fun sendOpeningMessage(text: String, send: suspend (SendMessageRequest) -> Unit) {
    if (text.isBlank()) return
    val request = SendMessageRequest(text = text.trim(), localId = UUID.randomUUID().toString())
    var retries = 0
    while (true) {
        try {
            send(request)
            return
        } catch (failure: ApiError) {
            if (failure.status != 409 || failure.code !in setOf("configuration_unconfirmed", "control_unsettled") ||
                retries >= 12) throw failure
            retries++
            delay(500)
        }
    }
}
