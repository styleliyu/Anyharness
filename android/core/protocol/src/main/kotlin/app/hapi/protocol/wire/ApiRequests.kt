package app.hapi.protocol.wire

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * Request bodies for the hub REST surface (`docs/api/client-contract/rest.md`;
 * zod sources in `shared/src/apiTypes.ts`, named per schema).
 */

/** `POST /api/auth` (`AuthRequestSchema`, accessToken variant). */
@Serializable
data class AuthRequest(
    val accessToken: String,
)

/**
 * `POST /api/sessions/:id/messages` (`SendMessageRequestSchema`).
 */
@Serializable
data class SendMessageRequest(
    val text: String,
    val localId: String? = null,
    val attachments: List<AttachmentMetadata>? = null,
    val scheduledAt: Long? = null,
    /** `'queue' | 'steer'` (`MessageDeliveryModeSchema`); absent = hub default (queue). */
    val deliveryMode: String? = null,
)

/** `POST /api/sessions/:id/messages/queued-state` (`QueuedStateRequestSchema`, ≤ 1000 ids). */
@Serializable
data class QueuedStateRequest(
    val localIds: List<String>,
)

/**
 * `POST /api/sessions/:id/permissions/:requestId/approve`
 * (`hub/src/web/routes/permissions.ts`).
 */
@Serializable
data class ApprovePermissionRequest(
    /** Optionally switch permission mode while approving (validated per flavor). */
    val mode: String? = null,
    val allowTools: List<String>? = null,
    /** `'approved' | 'approved_for_session' | 'denied' | 'abort'`. */
    val decision: String? = null,
    val answers: JsonElement? = null,
)

/** `POST /api/sessions/:id/permissions/:requestId/deny`. */
@Serializable
data class DenyPermissionRequest(
    /** `'approved' | 'approved_for_session' | 'denied' | 'abort'`. */
    val decision: String? = null,
)

/** `POST /api/sessions/:id/resume` (`ResumeSessionRequestSchema`). */
@Serializable
data class ResumeSessionRequest(
    val permissionMode: String? = null,
)

/** `PATCH /api/sessions/:id` (`RenameSessionRequestSchema`, 1–255 chars). */
@Serializable
data class RenameSessionRequest(
    val name: String,
)

/** `PATCH /api/sessions/:id/summary` (`UpdateSessionSummaryRequestSchema`, 1–255 chars). */
@Serializable
data class UpdateSessionSummaryRequest(
    val text: String,
)

/** `PUT /api/sessions/:id/pin` (`SetSessionPinnedRequestSchema`). */
@Serializable
data class SetSessionPinRequest(
    /** `'none' | 'project' | 'global'`. */
    val mode: String,
)

/** Five required preconditions from the selected row for `POST /api/sessions/:id/cleanup`. */
@Serializable
data class CleanupSessionRequest(
    val createdAt: Long,
    val updatedAt: Long,
    val metadataVersion: Long,
    val agentStateVersion: Long,
    val contentRevision: Long,
) {
    init {
        require(valid(createdAt, updatedAt, metadataVersion, agentStateVersion, contentRevision))
    }

    companion object {
        private fun valid(vararg values: Long) = values.all { it in 0L..9_007_199_254_740_991L }

        fun from(summary: SessionSummary): CleanupSessionRequest? {
            val created = summary.createdAt ?: return null
            val revision = summary.contentRevision ?: return null
            with(summary) {
                if (!valid(created, updatedAt, metadataVersion, agentStateVersion, revision)) return null
                return CleanupSessionRequest(created, updatedAt, metadataVersion, agentStateVersion, revision)
            }
        }
    }
}

/** `POST /api/machines/:id/spawn` (`SpawnSessionRequestSchema`). */
@Serializable
data class SpawnSessionRequest(
    val directory: String,
    /** Agent flavor id (`AgentFlavorSchema`); absent = machine default. */
    val agent: String? = null,
    val model: String? = null,
    val effort: String? = null,
    val modelReasoningEffort: String? = null,
    val yolo: Boolean? = null,
    val permissionMode: String? = null,
    /** `'simple' | 'worktree'`. */
    val sessionType: String? = null,
    val worktreeName: String? = null,
    /** `'fast' | 'standard'` (codex). */
    val serviceTier: String? = null,
    /** `'default' | 'plan'` (codex). */
    val collaborationMode: String? = null,
    /** `'remote' | 'pty'` (agy accepts only `remote`). */
    val startingMode: String? = null,
)

/**
 * `PATCH /api/machines/:id` (`RenameMachineRequestSchema`). An empty string
 * clears the custom name back to the hostname.
 */
@Serializable
data class RenameMachineRequest(
    val displayName: String,
)

/** `POST /api/machines/:id/list-directory` (`MachineListDirectoryRequestSchema`). */
@Serializable
data class MachineListDirectoryRequest(
    val path: String,
    val includeHidden: Boolean? = null,
)

/** `POST /api/machines/:id/paths/exists` (`MachinePathsExistsRequestSchema`, ≤ 1000 paths). */
@Serializable
data class MachinePathsExistsRequest(
    val paths: List<String>,
)

/** `POST /api/sessions/:id/upload` (`UploadFileRequestSchema`; [content] is base64, ≤ 50 MB decoded). */
@Serializable
data class UploadFileRequest(
    val filename: String,
    val content: String,
    val mimeType: String,
)

/** `POST /api/sessions/:id/upload/delete` (`DeleteUploadRequestSchema`). */
@Serializable
data class DeleteUploadRequest(
    val path: String,
)

/**
 * `POST /api/visibility` (`hub/src/web/routes/events.ts`). [subscriptionId]
 * comes from the SSE `connection-changed` event; reporting foreground /
 * background lets the hub suppress redundant notifications while visible.
 */
@Serializable
data class VisibilityRequest(
    val subscriptionId: String,
    /** `'visible' | 'hidden'`. */
    val visibility: String,
)
