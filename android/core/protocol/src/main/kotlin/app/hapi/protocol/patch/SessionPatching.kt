package app.hapi.protocol.patch

import app.hapi.protocol.wire.SessionReadState
import app.hapi.protocol.wire.OptionalField
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionPatch
import kotlin.math.abs
import kotlin.math.max

/**
 * Pure session-patch application (`docs/api/client-contract/sse.md`
 * "Versioned patch algorithm").
 */

fun isNewerVersionedPatch(patchVersion: Long, currentVersion: Long): Boolean {
    return patchVersion > currentVersion
}

fun isRenderIrrelevantSessionPatch(session: Session, patch: SessionPatch): Boolean {
    patch.active?.let { if (session.active != it) return false }
    patch.thinking?.let { if (session.thinking != it) return false }
    if (patch.activeTurnStartedAt is OptionalField.Present
        && session.activeTurnStartedAt != patch.activeTurnStartedAt.value
    ) {
        return false
    }
    patch.activeAt?.let { if (abs(it - session.activeAt) >= 60_000) return false }
    patch.contentRevision?.let { if (session.contentRevision != it) return false }
    patch.readState?.let { if (session.readState != it) return false }
    patch.updatedAt?.let { if (session.updatedAt != it) return false }
    patch.lastUserMessageAt?.let { if (session.lastUserMessageAt != it) return false }
    if (patch.metadata != null) return false
    if (patch.agentState != null) return false
    if (patch.todos != null) return false
    if (patch.teamState != null) return false
    if (patch.model is OptionalField.Present && session.model != patch.model.value) return false
    if (patch.modelReasoningEffort is OptionalField.Present
        && session.modelReasoningEffort != patch.modelReasoningEffort.value
    ) {
        return false
    }
    if (patch.effort is OptionalField.Present && session.effort != patch.effort.value) return false
    if (patch.serviceTier is OptionalField.Present && session.serviceTier != patch.serviceTier.value) return false
    patch.permissionMode?.let { if (session.permissionMode != it) return false }
    patch.collaborationMode?.let { if (session.collaborationMode != it) return false }
    patch.backgroundTaskCount?.let { if (session.backgroundTaskCount != it) return false }
    return true
}

fun applySessionDetailPatch(session: Session, patch: SessionPatch): Session? {
    if (isRenderIrrelevantSessionPatch(session, patch)) {
        return null
    }
    var next = session
    var changed = false

    fun set(value: Session) {
        next = value
        changed = true
    }

    patch.active?.let { if (next.active != it) set(next.copy(active = it)) }
    patch.thinking?.let { if (next.thinking != it) set(next.copy(thinking = it)) }
    patch.activeAt?.let { if (next.activeAt != it) set(next.copy(activeAt = it)) }
    patch.lastUserMessageAt?.let {
        val at = max(next.lastUserMessageAt ?: 0, it)
        if (next.lastUserMessageAt != at) set(next.copy(lastUserMessageAt = at))
    }
    patch.contentRevision?.let { set(next.copy(contentRevision = max(next.contentRevision ?: 0, it))) }
    patch.readState?.let { set(next.copy(readState = SessionReadState.merge(next.readState, it))) }
    patch.updatedAt?.let {
        val nextUpdatedAt = max(next.updatedAt, it)
        if (next.updatedAt != nextUpdatedAt) set(next.copy(updatedAt = nextUpdatedAt))
    }
    val model = patch.model
    if (model is OptionalField.Present && next.model != model.value) {
        set(next.copy(model = model.value))
    }
    val modelReasoningEffort = patch.modelReasoningEffort
    if (modelReasoningEffort is OptionalField.Present && next.modelReasoningEffort != modelReasoningEffort.value) {
        set(next.copy(modelReasoningEffort = modelReasoningEffort.value))
    }
    val effort = patch.effort
    if (effort is OptionalField.Present && next.effort != effort.value) {
        set(next.copy(effort = effort.value))
    }
    val serviceTier = patch.serviceTier
    if (serviceTier is OptionalField.Present && next.serviceTier != serviceTier.value) {
        set(next.copy(serviceTier = serviceTier.value))
    }
    patch.permissionMode?.let { if (next.permissionMode != it) set(next.copy(permissionMode = it)) }
    patch.collaborationMode?.let { if (next.collaborationMode != it) set(next.copy(collaborationMode = it)) }
    patch.backgroundTaskCount?.let { if (next.backgroundTaskCount != it) set(next.copy(backgroundTaskCount = it)) }
    patch.todos?.let {
        if (isNewerVersionedPatch(it.version, next.todosUpdatedAt ?: 0)) {
            set(next.copy(todos = it.value, todosUpdatedAt = it.version))
        }
    }
    patch.teamState?.let {
        if (isNewerVersionedPatch(it.version, next.teamStateUpdatedAt ?: 0)) {
            set(next.copy(teamState = it.value, teamStateUpdatedAt = it.version))
        }
    }
    patch.metadata?.let {
        if (isNewerVersionedPatch(it.version, next.metadataVersion)) {
            set(next.copy(metadata = it.value, metadataVersion = it.version))
        }
    }
    patch.agentState?.let {
        if (isNewerVersionedPatch(it.version, next.agentStateVersion)) {
            set(next.copy(agentState = it.value, agentStateVersion = it.version))
        }
    }
    return if (changed) next else null
}
