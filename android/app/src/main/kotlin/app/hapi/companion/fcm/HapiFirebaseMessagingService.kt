package app.hapi.companion.fcm

import app.hapi.companion.HapiApp
import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.localizedForAppLanguage
import app.hapi.data.push.PushPayload
import app.hapi.data.push.shouldSuppressPush
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * FCM entry point (B-M4a). Messages are **data-only** by contract
 * (`docs/api/native-companion-contract.md`) — a `notification` block would
 * stop `onMessageReceived` from running in the background — so every render
 * decision is client-side: [PushPayload] parses/routes, [PushNotifications]
 * builds, and the one suppression rule ([shouldSuppressPush]) skips the OS
 * notification only when the app is foreground *with that session's chat
 * open* (the in-app SSE stream is already showing the event).
 *
 * Without a Firebase config this service is inert — no token, no delivery —
 * and [app.hapi.companion.push.PushBinding] keeps the rest of the push
 * surface no-op'd to match.
 */
class HapiFirebaseMessagingService : FirebaseMessagingService() {

    private val appGraph: AppGraph
        get() = (application as HapiApp).appGraph

    /** Token minted or rotated: (re-)register it with every paired hub. */
    override fun onNewToken(token: String) {
        appGraph.onPushTokenRotated(token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val graph = appGraph
        val payload = graph.pushMessageDecoder.decode(message.data) ?: return
        // In-app language (B-M5a): notification strings resolve from this
        // service context, which per-app locales miss on API < 33.
        graph.scope.launch {
            graph.awaitReady()
            val source = withTimeoutOrNull(5_000) { graph.pushHubAccess.resolveSessionSource(payload.sessionId) }
            if (source != null && graph.activeHubGraph.value?.hubUrl == source &&
                shouldSuppressPush(graph.foreground, graph.openChatSessionId.value, payload.sessionId)) return@launch
            PushNotifications.show(localizedForAppLanguage(graph.appLanguage.value), payload.copy(sourceHubUrl = source))
        }
    }
}
