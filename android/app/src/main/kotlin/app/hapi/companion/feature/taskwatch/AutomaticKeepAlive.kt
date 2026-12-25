package app.hapi.companion.feature.taskwatch

/**
 * Serializes automatic service requests on the main thread. A cached session can
 * request keep-alive while the first frame is still blocking service callbacks.
 */
internal class AutomaticKeepAlive(
    private val isRequested: () -> Boolean,
    private val serviceRunning: () -> Boolean,
    private val start: () -> Boolean,
    private val release: () -> Unit,
) {
    private enum class State { Idle, Starting, Active }

    private var state = State.Idle
    private var window: Any? = null
    private var drawn = false

    fun windowStarted(owner: Any) {
        window = owner
        drawn = false
    }

    fun windowDrawn(owner: Any) {
        if (window !== owner) return
        drawn = true
        reconcile()
    }

    fun windowStopped(owner: Any) {
        if (window !== owner) return
        window = null
        drawn = false
    }

    fun reconcile() {
        if (!isRequested()) {
            // An in-flight start still has to be promoted and acknowledged by Android.
            if (state == State.Active) {
                state = State.Idle
                release()
            }
            return
        }
        if (state == State.Idle && (drawn || serviceRunning()) && start()) {
            state = State.Starting
        }
    }

    fun acceptStart(notificationsEnabled: Boolean): Boolean {
        val wanted = notificationsEnabled && isRequested()
        state = if (wanted) State.Active else State.Idle
        return wanted
    }

    fun serviceStopped() {
        state = State.Idle
    }
}
