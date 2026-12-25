package app.hapi.data.api

import app.hapi.protocol.wire.AgyBridgeRelaunchResponse
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.CancelMessageResponse
import app.hapi.protocol.wire.CodexDeviceAuthResponse
import app.hapi.protocol.wire.RetryIndeterminateMessageResponse
import app.hapi.protocol.wire.CodexModelsResponse
import app.hapi.protocol.wire.DeleteUploadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.ResumeSessionResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.SendMessageResponse
import app.hapi.protocol.wire.SessionCapabilitiesResponse
import app.hapi.protocol.wire.SlashCommandsResponse
import app.hapi.protocol.wire.SteerQueuedMessageResponse
import app.hapi.protocol.wire.UploadFileResponse

/**
 * Message-attachment upload seam (B-M3f). Split from [ChatSessionApi] so the
 * composer attachment controller can be tested against a two-method fake.
 */
interface AttachmentUploadApi {
    /**
     * `POST /api/sessions/:id/upload` — JSON + base64 (NOT multipart),
     * ≤ 50 MB decoded → 413. The returned `path` becomes
     * `AttachmentMetadata.path` in the send-message body.
     */
    suspend fun uploadFile(
        sessionId: String,
        filename: String,
        contentBase64: String,
        mimeType: String,
    ): UploadFileResponse

    /**
     * Low-memory `multipart/form-data` binary streaming upload with real byte-level
     * progress (`v0.8.0` Stage 2). Defaults to [uploadFile] so existing test fakes keep working.
     */
    suspend fun uploadFileMultipart(
        sessionId: String,
        filename: String,
        bytes: ByteArray,
        mimeType: String,
        onProgress: (bytesTransferred: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): UploadFileResponse {
        onProgress(0L, bytes.size.toLong())
        val base64 = java.util.Base64.getEncoder().encodeToString(bytes)
        val res = uploadFile(sessionId, filename, base64, mimeType)
        onProgress(bytes.size.toLong(), bytes.size.toLong())
        return res
    }

    /** `POST /api/sessions/:id/upload/delete` — best-effort orphan cleanup. */
    suspend fun deleteUpload(sessionId: String, path: String): DeleteUploadResponse
}

/**
 * The endpoint seam the chat interaction layer (B-M3ab) drives — send /
 * queued-message actions / abort-resume / permission decisions / per-flavor
 * session config. [HapiApi] is the production implementation; ViewModel tests
 * substitute a scripted fake and assert the exact request bodies.
 *
 * Extends [MessagesApi] so one fake covers the window store's transport too,
 * and [AttachmentUploadApi] for the composer attachment flow (B-M3f).
 */
interface ChatSessionApi : MessagesApi, AttachmentUploadApi {
    /** Shared root creation; only the initiating client navigates. */
    suspend fun clearConversation(sessionId: String): ResumeSessionResponse

    /** Shared Codex client action, separate from permissions. Never auto-retry an unconfirmed result. */
    suspend fun implementCodexPlan(sessionId: String, planId: String)

    /** `POST /api/sessions/:id/messages` — `{ok:true, sessionId?, deduplicated?}`; the row arrives via SSE. */
    suspend fun sendMessage(sessionId: String, message: SendMessageRequest): SendMessageResponse

    /** `DELETE /api/sessions/:id/messages/:messageId` — `cancelled` or `invoked` (too late). */
    suspend fun cancelMessage(sessionId: String, messageId: String): CancelMessageResponse

    /** `POST /api/sessions/:id/messages/:messageId/retry` — explicit unknown-delivery retry. */
    suspend fun retryIndeterminateMessage(sessionId: String, messageId: String): RetryIndeterminateMessageResponse

    /** `POST /api/sessions/:id/messages/:messageId/steer` — `steered`/`invoked`/`failed`. */
    suspend fun steerMessage(sessionId: String, messageId: String): SteerQueuedMessageResponse

    /** `POST /api/sessions/:id/abort` — active sessions only, confirm-free. */
    suspend fun abortSession(sessionId: String)

    /** `POST /api/sessions/:id/resume` — the returned id may differ (superseding spawn). */
    suspend fun resumeSession(sessionId: String, permissionMode: String? = null): ResumeSessionResponse

    /** `POST .../permissions/:rid/approve`; 404 not-pending, 409 `session_inactive`. */
    suspend fun approvePermission(
        sessionId: String,
        requestId: String,
        options: ApprovePermissionRequest = ApprovePermissionRequest(),
    )

    /** Codex distinguishes rejecting this action (`denied`) from stopping the turn (`abort`). */
    suspend fun denyPermission(sessionId: String, requestId: String, decision: String? = null)

    /** `POST /api/sessions/:id/permission-mode` — allowed set per flavor. */
    suspend fun setPermissionMode(sessionId: String, mode: String)

    /** `POST /api/sessions/:id/model` — string id, null clears to the agent default. */
    suspend fun setModel(sessionId: String, model: String?)

    /** `POST /api/sessions/:id/effort` (claude, grok, pi) — null clears. */
    suspend fun setEffort(sessionId: String, effort: String?)

    /** `POST /api/sessions/:id/model-reasoning-effort` (codex, opencode) — null clears. */
    suspend fun setModelReasoningEffort(sessionId: String, modelReasoningEffort: String?)

    /** `GET /api/sessions/:id/codex-models` (RPC-wrapped: check `success`). */
    suspend fun getSessionCodexModels(sessionId: String): CodexModelsResponse

    /** `GET /api/sessions/:id/capabilities` — unified single-source capability catalog. */
    suspend fun getSessionCapabilities(
        sessionId: String,
        refresh: Boolean = false,
    ): SessionCapabilitiesResponse = SessionCapabilitiesResponse(success = false)

    /** `POST /api/sessions/:id/execution-mode` (AGY `accept-edits`/`auto`/`plan`, Codex `default`/`plan`). */
    suspend fun setExecutionMode(sessionId: String, executionMode: String) {}

    /** `POST /api/sessions/:id/sandbox` (AGY `--sandbox`). */
    suspend fun setSandbox(sessionId: String, enabled: Boolean) {}

    /** `POST /api/sessions/:id/codex-device-auth` — controlled `codex login --device-auth`. */
    suspend fun startCodexDeviceAuth(sessionId: String): CodexDeviceAuthResponse =
        CodexDeviceAuthResponse(success = false, error = "Unsupported")

    /** `POST /api/machines/:id/agy-bridge/relaunch` — guarded remote Antigravity 9333 bridge relaunch (v0.14.0). */
    suspend fun relaunchAgyBridge(
        machineId: String,
        confirmed: Boolean = true,
        forceHungTray: Boolean = false,
        port: Int = 9333,
    ): AgyBridgeRelaunchResponse = AgyBridgeRelaunchResponse(ok = false, error = "Unsupported")

    /**
     * `GET /api/sessions/:id/slash-commands` (RPC-wrapped: check `success`) —
     * the composer's `/` autocomplete source (B-M3ce), merged with the
     * session's `metadata.slashCommands` names.
     */
    suspend fun getSlashCommands(sessionId: String): SlashCommandsResponse

    /**
     * `GET /api/sessions/:id/files?query=&limit=` — ripgrep-backed file search,
     * the composer `@`-mention file source (codex/copilot flavors only; the
     * web passes `limit=50`). RPC-wrapped: check `success`.
     */
    suspend fun searchSessionFiles(
        sessionId: String,
        query: String,
        limit: Int? = null,
    ): FileSearchResponse
}
