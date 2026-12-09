package app.hapi.data.sse

import app.hapi.protocol.wire.SyncEvent

/**
 * Where routed events land. Every callback receives the subscription
 * [SseSubscriptionKey] the event arrived on.
 */
interface SyncTargets {
    fun onHarnessEvent(scope: SseSubscriptionKey, event: SyncEvent.HarnessChanged) {}

    /** `session-added` / `session-updated` / `session-removed` / `session-ended`. */
    fun onSessionEvent(scope: SseSubscriptionKey, event: SyncEvent)

    /** `machine-updated` (full `Machine`, patch, `null` = removed, absent = refetch). */
    fun onMachineEvent(scope: SseSubscriptionKey, event: SyncEvent.MachineUpdated)

    /** `machine-agy-models-updated` (Antigravity model catalog refresh signal). */
    fun onMachineAgyModelsUpdated(scope: SseSubscriptionKey, event: SyncEvent.MachineAgyModelsUpdated) {}

    /**
     * The message-stream family: `message-received`, `messages-consumed`,
     * `message-cancelled`, `scheduled-matured`, plus the structural
     * `messages-invalidated` (discard the window, fresh tail sync).
     */
    fun onMessageEvent(scope: SseSubscriptionKey, event: SyncEvent)

    /** `toast` — visibility-targeted in-app banner; never replayed, no id. */
    fun onToast(event: SyncEvent.Toast)

    /** Full refetch after a `resume: gap` handshake. */
    fun requestFullResync(scope: SseSubscriptionKey)

    /** Every `connection-changed {status: connected}` handshake. */
    fun onHandshake(scope: SseSubscriptionKey, subscriptionId: String?) {}
}

class SyncEventRouter(private val targets: SyncTargets) {

    fun route(scope: SseSubscriptionKey, event: EngineEvent) {
        when (event) {
            is EngineEvent.Handshake -> {
                targets.onHandshake(scope, event.subscriptionId)
                if (event.resume == EngineEvent.Resume.Gap) {
                    targets.requestFullResync(scope)
                }
            }
            is EngineEvent.Sync -> routeSync(scope, event.event)
        }
    }

    private fun routeSync(scope: SseSubscriptionKey, event: SyncEvent) {
        when (event) {
            is SyncEvent.HarnessChanged -> targets.onHarnessEvent(scope, event)
            is SyncEvent.SessionAdded,
            is SyncEvent.SessionUpdated,
            is SyncEvent.SessionRemoved,
            is SyncEvent.SessionEnded,
            -> targets.onSessionEvent(scope, event)

            is SyncEvent.MessageReceived,
            is SyncEvent.MessagesConsumed,
            is SyncEvent.MessagesIndeterminate,
            is SyncEvent.MessagesRequeued,
            is SyncEvent.MessageCancelled,
            is SyncEvent.ScheduledMatured,
            is SyncEvent.MessagesInvalidated,
            -> targets.onMessageEvent(scope, event)

            is SyncEvent.MachineUpdated -> targets.onMachineEvent(scope, event)
            is SyncEvent.MachineAgyModelsUpdated -> targets.onMachineAgyModelsUpdated(scope, event)

            is SyncEvent.Toast -> targets.onToast(event)

            is SyncEvent.Heartbeat,
            is SyncEvent.ConnectionChanged,
            is SyncEvent.Unknown,
            -> Unit
        }
    }
}
