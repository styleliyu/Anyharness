package app.hapi.companion.feature.home

import android.content.SharedPreferences
import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.companion.feature.newsession.onlineTarget
import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SendMessageResponse
import java.util.UUID
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.Json

@Serializable
internal data class DirectoryCandidate(
    val machineId: String,
    val path: String,
    val displayName: String,
    val machineLabel: String,
    val isScratch: Boolean = false,
    val preferredAgent: String? = null,
) {
    @Transient val key = directoryKey(machineId, path)

    // Used only for contains() so old unowned text is neither read nor migrated.
    fun legacyDraftKey(hubUrl: String, agent: String): String =
        "launch:${hubUrl.length}:$hubUrl:${machineId.length}:$key:${agent.length}:$agent"
}

internal val LaunchAccount.quickLastDirectoryKey: String
    get() = "quick-v2:${key.length}:$key:last"

internal data class QuickDirectory(
    val account: LaunchAccount,
    val candidate: DirectoryCandidate,
    val machineCreatedAt: Long,
) {
    val selectionKey = "${candidate.machineId.length}:$machineCreatedAt:${candidate.key}"
    val lastAgentKey = "${account.quickLastDirectoryKey}:${selectionKey.length}:$selectionKey"

    fun draftKey(agent: String) = "$lastAgentKey:${agent.length}:$agent"

    fun matches(machines: List<Machine>): Boolean =
        machines.onlineTarget(candidate.machineId, account.namespace)?.createdAt == machineCreatedAt
}

@Serializable
private data class SavedQuickTarget(val candidate: DirectoryCandidate, val registeredAt: Long, val agent: String)

internal data class QuickDraftTarget(val directory: QuickDirectory, val agent: String) {
    val key = directory.draftKey(agent)
    val headerKey = "target:$key"
    val reviewKey = "review:$key"

    // The spawn receipt may arrive before session details. Never ignore a known conflict.
    fun acceptsSession(machineId: String?, path: String?, flavor: String?): Boolean {
        val selected = directory.candidate
        return (machineId.isNullOrBlank() || machineId == selected.machineId) &&
            (path.isNullOrBlank() || directoryKey(selected.machineId, path) == selected.key) &&
            (flavor.isNullOrBlank() || flavor == agent)
    }
}

// null means editable. The empty marker covers a spawn whose response has not arrived.
internal data class QuickDraftValue(val text: String = "", val reviewId: String? = null)

internal data class QuickDraftItem(val target: QuickDraftTarget, val reviewId: String?)

internal class QuickDraftStore(private val prefs: SharedPreferences, private val account: LaunchAccount) {
    fun read(target: QuickDraftTarget): QuickDraftValue {
        require(target.directory.account == account)
        return synchronized(prefs) {
            QuickDraftValue(prefs.getString(target.key, null).orEmpty(), prefs.getString(target.reviewKey, null))
        }
    }

    /** Each write must still own the exact draft and review state the user saw. */
    fun replace(target: QuickDraftTarget, expected: QuickDraftValue, next: QuickDraftValue): Boolean =
        synchronized(prefs) {
            if (target.directory.account != account || read(target) != expected) return@synchronized false
            val edit = prefs.edit()
            if (next.text.isEmpty()) edit.remove(target.key)
            else if (next.text != expected.text) edit.putString(target.key, next.text)
            if (next.reviewId == null) edit.remove(target.reviewKey) else edit.putString(target.reviewKey, next.reviewId)
            if (next.text.isEmpty() && next.reviewId == null) {
                edit.remove(target.headerKey)
            } else if (!prefs.contains(target.headerKey)) {
                val header = SavedQuickTarget(target.directory.candidate, target.directory.machineCreatedAt, target.agent)
                edit.putString(target.headerKey, Json.encodeToString(SavedQuickTarget.serializer(), header))
            }
            edit.apply()
            true
        }

    // Headers contain routing metadata only. The original text is read on explicit selection.
    fun items(): List<QuickDraftItem> {
        val snapshot = prefs.all
        val prefix = "target:${account.quickLastDirectoryKey}:"
        return snapshot.mapNotNull { (key, value) ->
            if (!key.startsWith(prefix) || value !is String) return@mapNotNull null
            val saved = runCatching { Json.decodeFromString(SavedQuickTarget.serializer(), value) }.getOrNull()
                ?: return@mapNotNull null
            if (saved.candidate.machineId.isBlank() || saved.candidate.path.isBlank() || saved.agent.isBlank()) return@mapNotNull null
            val directory = QuickDirectory(account, saved.candidate, saved.registeredAt)
            val target = QuickDraftTarget(directory, saved.agent)
            if (key != target.headerKey) return@mapNotNull null
            val review = snapshot[target.reviewKey] as? String
            if (review == null && (snapshot[target.key] as? String).isNullOrEmpty()) return@mapNotNull null
            QuickDraftItem(target, review)
        }.sortedWith(compareBy({ it.reviewId == null }, { it.target.directory.candidate.path }, { it.target.agent }))
    }
}

internal fun launchMachines(account: LaunchAccount, machines: List<Machine>): List<Machine> =
    machines.groupBy { it.id }.values.mapNotNull { entries ->
        entries.singleOrNull()?.takeIf { it.id.isNotBlank() && it.namespace == account.namespace }
    }

internal fun machineLabel(machine: Machine, machines: List<Machine>): String =
    machine.metadata?.displayName?.takeIf(String::isNotBlank)
        ?: machine.metadata?.host?.takeIf(String::isNotBlank)
        ?: if (machines.size > 1) "工作电脑 ${machines.indexOfFirst { it.id == machine.id } + 1}" else "工作电脑"

internal fun launchDirectories(
    grouping: DirectoryGroupingResult,
    machines: List<Machine>,
    initial: DirectoryCandidate?,
): List<DirectoryCandidate> {
    val online = machines.filter { it.active }.associateBy { it.id }
    fun label(machine: Machine) = machineLabel(machine, machines)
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

internal fun pickDirectory(
    candidates: List<QuickDirectory>,
    selected: String?,
    initial: DirectoryCandidate?,
): QuickDirectory? = when {
    selected != null -> candidates.singleOrNull { it.selectionKey == selected }
    initial != null -> candidates.singleOrNull { it.candidate.machineId == initial.machineId && it.candidate.key == initial.key }
    else -> candidates.firstOrNull()
}

internal fun orderLaunchAgents(available: List<String>): List<String> =
    (listOf("agy", "codex", "dsh").filter { it in available } + available).distinct()

internal class QuickSelectionChanged : IllegalStateException()

// A configuration change can reopen this same draft before an in-flight spawn returns.
private val launching = MutableStateFlow<Set<String>>(emptySet())
internal val launchingDrafts = launching.asStateFlow()

internal suspend fun submitQuickLaunch(
    draftKey: String,
    message: String,
    isCurrent: () -> Boolean,
    create: suspend (stillCurrent: () -> Boolean) -> String,
    rememberCreated: (String) -> Unit,
    send: suspend (String, SendMessageRequest) -> SendMessageResponse,
): String {
    val owner = currentCoroutineContext().job
    fun verify() {
        owner.ensureActive()
        if (!isCurrent()) throw QuickSelectionChanged()
    }

    synchronized(launching) {
        if (draftKey in launching.value) throw QuickSelectionChanged()
        launching.value += draftKey
    }
    try {
        verify()
        // Once an approved spawn is in flight, keep its reply long enough to record the
        // original account's review, even when switching computers disposed this sheet.
        val id = withContext(NonCancellable) {
            val created = create { owner.isActive && isCurrent() }
            check(created.isNotBlank())
            rememberCreated(created)
            created
        }
        verify()
        sendOpeningMessage(message) { request ->
            verify()
            val response = send(id, request)
            check(response.ok && (response.sessionId == null || response.sessionId == id))
        }
        verify()
        return id
    } finally {
        synchronized(launching) { launching.value -= draftKey }
    }
}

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
