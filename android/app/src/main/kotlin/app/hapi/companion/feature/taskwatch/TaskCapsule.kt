package app.hapi.companion.feature.taskwatch

import android.app.Dialog
import android.app.KeyguardManager
import android.content.*
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.*
import androidx.savedstate.*
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.components.LocalOverlaySurface
import kotlinx.coroutines.*

/** One focusable window; background blur is confined to its rounded bounds. */
internal class TaskCapsule(
    private val context: Context,
    private val hub: HubGraph,
    private val target: WatchTarget,
    private val onOpen: () -> Unit,
    private val onStop: () -> Unit,
    private val onSelect: (String, Boolean) -> Unit,
    private val onError: () -> Unit,
) {
    private class Owner : LifecycleOwner, SavedStateRegistryOwner {
        val registry = LifecycleRegistry(this)
        private val saved = SavedStateRegistryController.create(this)
        override val lifecycle: Lifecycle get() = registry
        override val savedStateRegistry get() = saved.savedStateRegistry
        init { saved.performAttach(); saved.performRestore(null); registry.currentState = Lifecycle.State.CREATED }
    }
    private val owner = Owner()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val model = ChatViewModel(target.sessionId, hub.session.api, hub.sessionStore, hub.machineStore,
        hub.lastSeenStore, hub.messageWindows, hub.sseEngine, hub.syncTargets, scope,
        drafts = hub.chatDrafts, scratchlist = hub.scratchlistStore)
    private val dialog = Dialog(context)
    private var closed = false
    private var hidden = false
    private var permissionError = false
    private var panelBack: () -> Boolean = { false }
    private var expanded by mutableStateOf(target.expandImmediately)
    private var state by mutableStateOf(TaskWatchState())
    private var status by mutableStateOf("")
    private var sync by mutableStateOf("")
    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) { visibility() }
    }
    private val window: Window get() = dialog.window!!

    init {
        window.setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY)
        window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL)
        window.setGravity(Gravity.TOP or Gravity.CENTER_HORIZONTAL)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        updateWindowBackground(expanded)
        dialog.setCancelable(false)
        dialog.setOnKeyListener { _, code, event ->
            if (code == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                back(); true
            } else false
        }
        val view = ComposeView(context)
        view.setViewTreeLifecycleOwner(owner)
        view.setViewTreeSavedStateRegistryOwner(owner)
        view.setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        dialog.setContentView(view)
        window.decorView.setViewTreeLifecycleOwner(owner)
        window.decorView.setViewTreeSavedStateRegistryOwner(owner)
        view.setContent {
            CompositionLocalProvider(LocalOverlaySurface provides true) {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                CapsulePanel(
                    hub = hub,
                    model = model,
                    watch = state,
                    status = status,
                    sync = sync,
                    expanded = expanded,
                    onExpand = { updateExpanded(it) },
                    onOpen = onOpen,
                    onHide = { hidden = true; dialog.hide(); visibility(); scope.launch { model.persistComposerDraft() } },
                    onStop = onStop,
                    onSelect = onSelect,
                    onBackHandler = { panelBack = it },
                    onDrag = { dx, dy ->
                        val attrs = window.attributes
                        val bounds = context.resources.displayMetrics
                        attrs.x = (attrs.x + dx).coerceIn(-bounds.widthPixels / 3, bounds.widthPixels / 3)
                        attrs.y = (attrs.y + dy).coerceIn(0, (bounds.heightPixels - window.decorView.height - dp(24)).coerceAtLeast(0))
                        window.attributes = attrs
                    },
                )
            }
            }
        }
        ContextCompat.registerReceiver(context, screen, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_USER_PRESENT)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
        if (Build.VERSION.SDK_INT >= 33) window.onBackInvokedDispatcher.registerOnBackInvokedCallback(
            android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::back)
        model.start()
        updateExpanded(target.expandImmediately)
        visibility()
    }

    private fun updateWindowBackground(isExpanded: Boolean) {
        val alpha = if (Build.VERSION.SDK_INT >= 31) 214 else 235
        window.setBackgroundDrawable(GradientDrawable().apply {
            setColor(Color.argb(alpha, 20, 23, 28))
            cornerRadius = (if (isExpanded) 24 else 28) * context.resources.displayMetrics.density
        })
    }

    private fun updateExpanded(value: Boolean) {
        expanded = value
        updateWindowBackground(value)
        val width = context.resources.displayMetrics.widthPixels
        val pillMax = if (state.otherPendingCount > 0) dp(320) else dp(276)
        window.setLayout(if (value) width - dp(20) else minOf(width - dp(24), pillMax), WindowManager.LayoutParams.WRAP_CONTENT)
        val attrs = window.attributes
        attrs.y = attrs.y.coerceIn(0, (context.resources.displayMetrics.heightPixels * if (value) .28f else .85f).toInt())
        window.attributes = attrs
        if (value) window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
        else window.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
        if (Build.VERSION.SDK_INT >= 31) window.setBackgroundBlurRadius(dp(22))
        model.setTranscriptVisible(value && !hidden && dialog.isShowing)
        scope.launch { model.persistComposerDraft() }
    }

    fun render(state: TaskWatchState, status: String, syncLabel: String) {
        val badgeChanged = (this.state.otherPendingCount > 0) != (state.otherPendingCount > 0)
        this.state = state; this.status = status; this.sync = syncLabel
        if (!expanded && badgeChanged) updateExpanded(false)
        visibility()
    }

    private fun visibility() {
        if (closed || hidden) {
            model.setTranscriptVisible(false)
            if (!closed) owner.registry.currentState = Lifecycle.State.CREATED
            return
        }
        if (!Settings.canDrawOverlays(context)) {
            dialog.hide(); model.setTranscriptVisible(false)
            if (!permissionError) { permissionError = true; onError() }
            return
        }
        permissionError = false
        if (!context.getSystemService(PowerManager::class.java).isInteractive ||
            context.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            dialog.hide(); model.setTranscriptVisible(false); owner.registry.currentState = Lifecycle.State.CREATED
            return
        }
        try {
            if (!dialog.isShowing) { dialog.show(); updateExpanded(expanded) }
            owner.registry.currentState = Lifecycle.State.RESUMED
            model.setTranscriptVisible(expanded)
        } catch (_: SecurityException) { onError() }
        catch (_: WindowManager.BadTokenException) { onError() }
    }

    fun show() { hidden = false; visibility() }

    private fun back() {
        if (ViewCompat.getRootWindowInsets(window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
            WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.ime())
        } else if (!panelBack()) updateExpanded(false)
    }

    fun close() {
        if (closed) return
        closed = true
        context.unregisterReceiver(screen)
        model.stop()
        owner.registry.currentState = Lifecycle.State.DESTROYED
        dialog.dismiss()
        scope.cancel()
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
}
