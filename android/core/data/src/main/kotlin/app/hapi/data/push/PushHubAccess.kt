package app.hapi.data.push

import app.hapi.data.HubSession
import app.hapi.data.api.HapiApi
import app.hapi.data.auth.AuthEvents
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.HubRegistry

/**
 * Authenticated per-hub API access for background push work (FCM service,
 * WorkManager workers). The UI-side `HubGraph` only exists for the *active*
 * hub and may not exist at all in a background process — so this constructs a
 * throwaway [HubSession] from the stored credentials on demand instead:
 * `TokenAuthenticator` reuses the persisted JWT and silently re-exchanges the
 * access token on 401, exactly like the foreground client.
 *
 * Sessions are opened per call and closed immediately; push actions are rare
 * enough that connection reuse is irrelevant.
 */
class PushHubAccess internal constructor(
    val registry: HubRegistry,
    private val sessionFactory: (String) -> HubSession,
) {
    constructor(
        registry: HubRegistry,
        credentialStore: CredentialStore,
        authEvents: AuthEvents? = null,
    ) : this(
        registry = registry,
        sessionFactory = { hubUrl ->
            HubSession(
                hubUrl = hubUrl,
                credentialStore = credentialStore,
                authEvents = authEvents,
            )
        },
    )

    /** Runs [block] against a freshly constructed authed client for [hubUrl]. */
    suspend fun <T> withApi(hubUrl: String, block: suspend (HapiApi) -> T): T {
        val session = sessionFactory(hubUrl)
        return try {
            block(session.api)
        } finally {
            session.close()
        }
    }

    /** Discovery is read-only. Ambiguous or unreachable origins never receive actions. */
    suspend fun resolveSessionSource(sessionId: String): String? {
        val found = mutableListOf<String>()
        for (hub in registry.state.value.hubs) {
            try { withApi(hub) { it.getSession(sessionId) }; found.add(hub) }
            catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (failure: app.hapi.data.api.ApiError) { if (failure.status !in listOf(403, 404)) return null }
            catch (_: java.io.IOException) { return null }
        }
        return found.singleOrNull()
    }
}
