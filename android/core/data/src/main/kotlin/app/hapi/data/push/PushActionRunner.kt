package app.hapi.data.push

import app.hapi.data.api.ApiError
import app.hapi.data.api.HapiApi
import app.hapi.protocol.wire.ApprovePermissionRequest
import app.hapi.protocol.wire.SendMessageRequest
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException

/** Terminal state of one source-bound push action (see [PushActionRunner]). */
sealed interface PushActionOutcome {

    /** The call succeeded against [hubUrl]. */
    data class Success(val hubUrl: String) : PushActionOutcome

    /**
     * A hub recognized the session but the permission request is gone —
     * decided elsewhere (web, another device) or expired. 404 `Request not
     * found` from `hub/src/web/routes/permissions.ts`, which the session
     * guard has already passed, so the answer is authoritative.
     */
    data class AlreadyHandled(val hubUrl: String) : PushActionOutcome

    /** A hub recognized the session but it is inactive (409 `session_inactive`). */
    data class SessionInactive(val hubUrl: String) : PushActionOutcome

    /** The bound origin is no longer paired or cannot find the session. Permanent. */
    data object SessionNotFound : PushActionOutcome

    /** A hub rejected the call outright (unexpected 4xx). Permanent. */
    data class Failed(val hubUrl: String, val status: Int) : PushActionOutcome

    /**
     * The bound hub failed transiently (offline, 5xx, auth hiccup); retry
     * the same origin with backoff.
     */
    data object Transient : PushActionOutcome
}


/** Actions are bound to one paired origin. A miss or outage never redirects a write. */
class PushActionRunner(private val hubAccess: PushHubAccess, private val sourceHubUrl: String) {

    /** `POST /sessions/:id/permissions/:rid/approve` with an empty options body. */
    suspend fun approve(sessionId: String, requestId: String): PushActionOutcome =
        callBoundHub { api ->
            api.approvePermission(sessionId, requestId, ApprovePermissionRequest())
        }

    /** `POST /sessions/:id/permissions/:rid/deny` with an empty options body. */
    suspend fun deny(sessionId: String, requestId: String): PushActionOutcome =
        callBoundHub { api ->
            api.denyPermission(sessionId, requestId, decision = null)
        }

    /** `POST /sessions/:id/messages` `{text, localId}` (notification reply). */
    suspend fun sendMessage(sessionId: String, text: String, localId: String): PushActionOutcome =
        callBoundHub { api ->
            api.sendMessage(sessionId, SendMessageRequest(text = text, localId = localId))
        }

    private suspend fun callBoundHub(call: suspend (HapiApi) -> Unit): PushActionOutcome {
        if (sourceHubUrl !in hubAccess.registry.state.value.hubs) return PushActionOutcome.SessionNotFound
        return try {
            hubAccess.withApi(sourceHubUrl, call)
            PushActionOutcome.Success(sourceHubUrl)
        } catch (cancellation: CancellationException) {
            throw cancellation
        } catch (error: ApiError) {
            when (classify(error)) {
                HubVerdict.NOT_THIS_HUB -> PushActionOutcome.SessionNotFound
                HubVerdict.ALREADY_HANDLED -> PushActionOutcome.AlreadyHandled(sourceHubUrl)
                HubVerdict.SESSION_INACTIVE -> PushActionOutcome.SessionInactive(sourceHubUrl)
                HubVerdict.REJECTED -> PushActionOutcome.Failed(sourceHubUrl, error.status)
                HubVerdict.TRANSIENT -> PushActionOutcome.Transient
            }
        } catch (_: IOException) {
            PushActionOutcome.Transient
        }
    }

    private enum class HubVerdict { NOT_THIS_HUB, ALREADY_HANDLED, SESSION_INACTIVE, REJECTED, TRANSIENT }

    /**
     * Maps one hub's [ApiError] to a verdict. The two 404 flavors are told
     * apart by the hub's error string (surfaced as [ApiError.code] pseudo-code
     * fallback, same as the web reference): `Session not found` comes from the
     * session guard (`guards.ts`) — wrong hub; `Request not found` comes from
     * `permissions.ts` *after* that guard passed — right hub, request gone.
     * An unrecognizable 404 body (proxy page, future hub wording) is treated
     * as "not this hub": the safe degradation is a final "session not found"
     * notice, never a false "already handled".
     */
    private fun classify(error: ApiError): HubVerdict = when {
        error.status == 404 && error.code == REQUEST_NOT_FOUND -> HubVerdict.ALREADY_HANDLED
        error.status == 404 -> HubVerdict.NOT_THIS_HUB
        error.status == 403 -> HubVerdict.NOT_THIS_HUB // session owned by another namespace there
        error.status == 409 && error.code == SESSION_INACTIVE_CODE -> HubVerdict.SESSION_INACTIVE
        // 401 surfacing here means the silent re-auth itself failed (offline
        // auth endpoint, rotating secret) — retryable, not a verdict on the
        // session. 5xx / 503 `Not connected` (CLI away from the hub): same.
        error.status == 401 || error.status == 408 || error.status == 429 -> HubVerdict.TRANSIENT
        error.status >= 500 -> HubVerdict.TRANSIENT
        else -> HubVerdict.REJECTED
    }

    private companion object {
        /** Literal error strings from `hub/src/web/routes/{guards,permissions}.ts`. */
        const val REQUEST_NOT_FOUND = "Request not found"
        const val SESSION_INACTIVE_CODE = "session_inactive"
    }
}
