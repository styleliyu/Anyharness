package app.hapi.companion.feature.chat

import app.hapi.companion.feature.share.SharedFileStatus
import app.hapi.protocol.catalog.CatalogOption
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.wire.CapabilityExtensions
import app.hapi.protocol.wire.CodexDeviceAuthResponse
import app.hapi.protocol.wire.HarnessTaskIdentity
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionReadState

/** Chat top-bar model: title cascade + status + meta line. */
data class ChatHeaderUi(
    val title: String,
    /** "Flavor · machine · worktree/path" meta line; null when nothing known. */
    val subtitle: String?,
    /** Raw `metadata.flavor` — drives the brand icon next to the meta line. */
    val flavor: String? = null,
    /** Raw custom `metadata.name` (rename-dialog prefill; the title cascade may show more). */
    val name: String? = null,
    val active: Boolean,
    val thinking: Boolean,
    /** Short project folder name (e.g. `AnyHarness`) for clean Tier 2 subtitle. */
    val projectName: String? = null,
    /** Full host workspace path (copyable inside the Tier 2 window status popover). */
    val fullPath: String? = null,
    /** Worktree / git branch name if known. */
    val branch: String? = null,
    /** `'remote' | 'local-cli' | 'local-gui'`. */
    val sessionOrigin: String? = null,
    /** Native agent resume handle (`claudeSessionId`, `codexSessionId`, `agySessionId`, `dshSessionId`, ...). */
    val nativeSessionId: String? = null,
    /** `'desktop-bridge' | 'cli-headless'` (v0.12.0 live desktop sync badge). */
    val bridgeChannel: String? = null,
    /** Target desktop bridge name, e.g. `dsh-desktop` or `codex-daemon`. */
    val bridgeTarget: String? = null,
)

/** Optimistic-permission UI state layered over the reduced blocks (M3b). */
enum class PermissionRowOverride {
    Resolving,
    AlreadyHandled,
}

/** What [ChatScreen] renders. */
data class ChatUiState(
    val sessionId: String,
    val header: ChatHeaderUi,
    val flavor: String?,
    val basePath: String?,
    val blocks: List<VisibleChatBlock>,
    val permissionOverrides: Map<String, PermissionRowOverride>,
    val hasMore: Boolean,
    val isLoadingOlder: Boolean,
    val isSyncingTail: Boolean,
    val isInitialLoading: Boolean,
    val loadFailed: Boolean,
    val warning: String?,
    val tailRevision: Long,
    val historyVersion: Long = 0,
    val messagesVersion: Long = 0,
    val requiresLatestReset: Boolean = false,
    val processSteps: Map<String, Int> = emptyMap(),
    val readThroughRevision: Long? = null,
    val renderedReadState: SessionReadState? = null,
    val messageAggregates: Map<String, AggregatedAssistantMeta> = emptyMap(),
    val managedIdentity: HarnessTaskIdentity? = null,
    val contextUsage: ContextUsageIndicator? = null,
    val approvalSession: Session? = null,
)

/** Composer bar state (M3a). */
data class ComposerUiState(
    val text: String,
    val isSending: Boolean,
    val canSteer: Boolean,
    val focusRequest: Long = 0,
    val isImportingShare: Boolean = false,
    val caretPosition: Int = -1,
    val selectionStart: Int = -1,
    val sendBlocked: Boolean = false,
)

data class ShareImportFailure(val fileId: String, val status: SharedFileStatus)

/** One row of the queued-messages bar (uninvoked sends). */
data class QueuedRowUi(
    val id: String,
    val localId: String?,
    val text: String,
    val attachmentNames: List<String>,
    val scheduledAt: Long?,
    val canAct: Boolean,
    val canSteer: Boolean,
    val indeterminate: Boolean = false,
)

/** Session config sheet model (M3b switching). */
data class SessionConfigUi(
    val flavor: String?,
    val active: Boolean,
    val controlledByUser: Boolean,
    val permissionMode: String?,
    val permissionModes: List<PermissionMode>,
    val model: String?,
    val modelOptions: List<CatalogOption>?,
    val modelOptionsLoading: Boolean,
    val effort: String?,
    val effortOptions: List<CatalogOption>?,
    val runtimeStatus: String? = null,
    val catalogRefreshPending: Boolean = false,
    val changeDisabled: Boolean = false,
    val taskControlPhase: String? = null,
    val executionMode: String? = null,
    val executionModes: List<CatalogOption> = emptyList(),
    val sandboxSupported: Boolean = false,
    val sandboxEnabled: Boolean = false,
    val supportsSteer: Boolean = false,
    val extensions: CapabilityExtensions? = null,
    val deviceAuthPrompt: CodexDeviceAuthResponse? = null,
)

/** Blocked-send / UI-mismatch state surfaced above the composer for desktop bridges (v0.13.0). */
data class BridgeMismatchState(
    val code: String,
    val message: String,
    val isConversationMismatch: Boolean,
)

/** Desktop-pinned Antigravity 9333 bridge offline state with guided remote relaunch (v0.14.0). */
data class AgyBridgeOfflineState(
    val port: Int = 9333,
    val processRunning: Boolean = false,
    val machineId: String? = null,
    val message: String,
    val relaunching: Boolean = false,
    val requiresForceConfirm: Boolean = false,
    val statusHint: String? = null,
)

/** One-shot side effects for the screen. */
sealed interface ChatEvent {
    data class SessionSuperseded(val sessionId: String) : ChatEvent
    data object SessionDeleted : ChatEvent
    data class Notice(val notice: ChatNotice) : ChatEvent
}

/** Semantic snackbar notices resolved to localized strings at the UI layer. */
sealed interface ChatNotice {
    data object AttachmentsUploading : ChatNotice
    data class ResumeFailed(val detail: String? = null) : ChatNotice
    data class SendFailed(val detail: String?) : ChatNotice
    data object QueuedEditKeptDraft : ChatNotice
    data object QueuedEditScheduleDropped : ChatNotice
    data object ScheduleAttachmentConflict : ChatNotice
    data object QueuedAlreadyDelivered : ChatNotice
    data object PermissionAlreadyHandled : ChatNotice
    data object PermissionOnceOnly : ChatNotice
    data object DeleteConflictActive : ChatNotice

    data class AbortFailed(val detail: String?) : ChatNotice
    data class RenameFailed(val detail: String?) : ChatNotice
    data class DeleteFailed(val detail: String?) : ChatNotice
    data class ReopenFailed(val detail: String?) : ChatNotice
    data object NewWindowUnconfirmed : ChatNotice
    data class CancelQueuedFailed(val detail: String?) : ChatNotice
    data class SteerFailed(val detail: String?) : ChatNotice
    data class PermissionRequestFailed(val notSubmitted: Boolean = false) : ChatNotice
    data class ModelsLoadFailed(val detail: String?) : ChatNotice
    data class ReadStateFailed(val detail: String?) : ChatNotice
    data class ConfigUpdateFailed(val detail: String?) : ChatNotice
    data class BridgeUiMismatch(val detail: String?) : ChatNotice
    data class AgyBridgeRelaunched(val detail: String) : ChatNotice
    data class AgyBridgeRelaunchFailed(val detail: String?) : ChatNotice
}

/** A permission decision the UI can request (bodies mirror `PermissionFooter.tsx`). */
sealed interface PermissionAction {
    data object Allow : PermissionAction
    data object AllowForSession : PermissionAction
    data object AllowAllEdits : PermissionAction
    data object Deny : PermissionAction
    data object Abort : PermissionAction
    data class DenyWithNote(val note: String, val abort: Boolean = false) : PermissionAction
    data class FlatAnswers(val answers: Map<String, List<String>>) : PermissionAction
    data class NestedAnswers(val answers: Map<String, List<String>>) : PermissionAction
}
