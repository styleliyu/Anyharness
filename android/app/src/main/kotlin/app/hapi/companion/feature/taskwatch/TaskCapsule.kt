package app.hapi.companion.feature.taskwatch

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color as AndroidColor
import android.graphics.PixelFormat
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.ui.components.LocalOverlaySurface
import app.hapi.companion.ui.theme.HapiTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Frameless translucent WindowManager Dynamic Island overlay (DESIGN.md #arch-island §7.1–7.2):
 * - Directly mounts a zero-padding transparent ComposeView on WindowManager (no Dialog decor/double background).
 * - Automatically yields (detaches) while the main AnyHarness app is in the foreground (when preference enabled),
 *   and re-emerges seamlessly when switching to home screen or other apps.
 * - Shows a bottom drag-to-dismiss zone on long-press drag so users can always remove the island cleanly.
 */
internal class TaskCapsule(
    private val context: Context,
    private val hub: HubGraph,
    private val target: WatchTarget,
    private val onOpen: () -> Unit,
    private val onStop: () -> Unit,
    private val onSelect: (String, Boolean) -> Unit,
    private val onError: () -> Unit,
) {
    private class Owner : LifecycleOwner, SavedStateRegistryOwner, ViewModelStoreOwner {
        val registry = LifecycleRegistry(this)
        private val saved = SavedStateRegistryController.create(this)
        override val viewModelStore = ViewModelStore()
        override val lifecycle: Lifecycle get() = registry
        override val savedStateRegistry: SavedStateRegistry get() = saved.savedStateRegistry
        init {
            saved.performAttach()
            saved.performRestore(null)
            registry.currentState = Lifecycle.State.CREATED
        }
    }

    private inner class OverlayRootLayout(ctx: Context) : FrameLayout(ctx) {
        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
            if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                back()
                return true
            }
            return super.dispatchKeyEvent(event)
        }
    }

    private val owner = Owner()
    private val windowManager = context.getSystemService(WindowManager::class.java)
    private val prefs = HarnessPrefs(context)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val mainScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val model = ChatViewModel(
        target.sessionId,
        hub.session.api,
        hub.sessionStore,
        hub.machineStore,
        hub.lastSeenStore,
        hub.messageWindows,
        hub.sseEngine,
        hub.syncTargets,
        scope,
        drafts = hub.chatDrafts,
    )

    private var closed = false
    private var hidden = false
    private var attached = false
    private var dismissAttached = false
    private var permissionError = false
    private var panelBack: () -> Boolean = { false }
    private var expanded by mutableStateOf(target.expandImmediately)
    val isExpanded: Boolean get() = expanded
    private var state by mutableStateOf(TaskWatchState())
    private var status by mutableStateOf("")
    private var sync by mutableStateOf("")
    private var inDismissZone by mutableStateOf(false)

    private val layoutParams = WindowManager.LayoutParams().apply {
        type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        format = PixelFormat.TRANSLUCENT
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        width = WindowManager.LayoutParams.WRAP_CONTENT
        height = WindowManager.LayoutParams.WRAP_CONTENT
        flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        @Suppress("DEPRECATION")
        softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
        val saved = prefs.capsulePosition()
        x = saved?.first ?: 0
        y = saved?.second ?: dp(10)
    }

    private val dismissParams = WindowManager.LayoutParams().apply {
        type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        format = PixelFormat.TRANSLUCENT
        gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        width = WindowManager.LayoutParams.WRAP_CONTENT
        height = WindowManager.LayoutParams.WRAP_CONTENT
        flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        y = dp(44)
    }

    private val rootView = OverlayRootLayout(context).apply {
        setBackgroundColor(AndroidColor.TRANSPARENT)
        setViewTreeLifecycleOwner(owner)
        setViewTreeSavedStateRegistryOwner(owner)
        setViewTreeViewModelStoreOwner(owner)
    }

    private val composeView = ComposeView(context).apply {
        setBackgroundColor(AndroidColor.TRANSPARENT)
        setViewTreeLifecycleOwner(owner)
        setViewTreeSavedStateRegistryOwner(owner)
        setViewTreeViewModelStoreOwner(owner)
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
    }

    private val dismissComposeView = ComposeView(context).apply {
        setBackgroundColor(AndroidColor.TRANSPARENT)
        setViewTreeLifecycleOwner(owner)
        setViewTreeSavedStateRegistryOwner(owner)
        setViewTreeViewModelStoreOwner(owner)
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
    }

    private val screen = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            visibility()
        }
    }

    init {
        rootView.addView(
            composeView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
            ),
        )
        composeView.setContent {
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
                        onHide = {
                            hidden = true
                            detachOverlay()
                            visibility()
                            scope.launch { model.persistComposerDraft() }
                        },
                        onStop = onStop,
                        onSelect = onSelect,
                        onBackHandler = { panelBack = it },
                        onDragStart = { showDismissZone() },
                        onDrag = { dx, dy ->
                            val metrics = context.resources.displayMetrics
                            layoutParams.x = (layoutParams.x + dx).coerceIn(-metrics.widthPixels / 3, metrics.widthPixels / 3)
                            val maxY = (metrics.heightPixels - rootView.height - dp(24)).coerceAtLeast(0)
                            layoutParams.y = (layoutParams.y + dy).coerceIn(dp(6), maxY)
                            if (attached) {
                                runCatching { windowManager.updateViewLayout(rootView, layoutParams) }
                            }
                            inDismissZone = layoutParams.y >= (metrics.heightPixels * 0.70f).toInt()
                        },
                        onDragEnd = {
                            val shouldDismiss = inDismissZone
                            hideDismissZone()
                            if (shouldDismiss) {
                                onStop()
                            } else {
                                prefs.saveCapsulePosition(layoutParams.x, layoutParams.y)
                            }
                        },
                    )
                }
            }
        }
        dismissComposeView.setContent {
            HapiTheme(darkTheme = true, dynamicColor = false) {
                val active = inDismissZone
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (active) Color(0xEB9E3B2E) else Color(0xDF1A1816),
                    border = BorderStroke(
                        1.dp,
                        if (active) Color(0xFFF6C2B5) else Color(0x40EFE9DD),
                    ),
                    shadowElevation = 6.dp,
                ) {
                    Box(
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = if (active) "松手移除灵动岛" else "✕ 拖入此处移除灵动岛",
                            color = Color(0xFFF5F0E6),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
        ContextCompat.registerReceiver(
            context,
            screen,
            IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            },
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        mainScope.launch {
            TaskWatchRuntime.appForeground.collect {
                visibility()
            }
        }
        model.start()
        updateExpanded(target.expandImmediately)
        visibility()
    }

    private fun showDismissZone() {
        if (closed || dismissAttached || !Settings.canDrawOverlays(context)) return
        inDismissZone = false
        runCatching {
            windowManager.addView(dismissComposeView, dismissParams)
            dismissAttached = true
        }
    }

    private fun hideDismissZone() {
        inDismissZone = false
        if (!dismissAttached) return
        runCatching { windowManager.removeViewImmediate(dismissComposeView) }
        dismissAttached = false
    }

    private fun updateExpanded(value: Boolean) {
        expanded = value
        val metrics = context.resources.displayMetrics
        val width = metrics.widthPixels
        val pillMax = if (state.otherPendingCount > 0) dp(336) else dp(296)
        layoutParams.width = if (value) width - dp(20) else minOf(width - dp(24), pillMax)
        layoutParams.height = WindowManager.LayoutParams.WRAP_CONTENT
        layoutParams.y = layoutParams.y.coerceIn(dp(6), (metrics.heightPixels * if (value) 0.28f else 0.85f).toInt())
        layoutParams.flags = if (value) {
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        } else {
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        }
        if (attached) {
            runCatching { windowManager.updateViewLayout(rootView, layoutParams) }
        }
        model.setTranscriptVisible(value && !hidden && attached)
        scope.launch { model.persistComposerDraft() }
    }

    fun render(state: TaskWatchState, status: String, syncLabel: String) {
        val badgeChanged = (this.state.otherPendingCount > 0) != (state.otherPendingCount > 0)
        this.state = state
        this.status = status
        this.sync = syncLabel
        if (!expanded && badgeChanged) updateExpanded(false)
        visibility()
    }

    private fun attachOverlay() {
        if (attached || closed) return
        windowManager.addView(rootView, layoutParams)
        attached = true
    }

    private fun detachOverlay() {
        hideDismissZone()
        if (!attached) return
        runCatching { windowManager.removeViewImmediate(rootView) }
        attached = false
    }

    private fun visibility() {
        if (closed || hidden) {
            detachOverlay()
            model.setTranscriptVisible(false)
            if (!closed) owner.registry.currentState = Lifecycle.State.CREATED
            return
        }
        if (TaskWatchRuntime.appForeground.value && prefs.islandAutoHideInApp()) {
            detachOverlay()
            model.setTranscriptVisible(false)
            owner.registry.currentState = Lifecycle.State.CREATED
            return
        }
        if (!Settings.canDrawOverlays(context)) {
            detachOverlay()
            model.setTranscriptVisible(false)
            if (!permissionError) {
                permissionError = true
                onError()
            }
            return
        }
        permissionError = false
        if (!context.getSystemService(PowerManager::class.java).isInteractive ||
            context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        ) {
            detachOverlay()
            model.setTranscriptVisible(false)
            owner.registry.currentState = Lifecycle.State.CREATED
            return
        }
        try {
            if (!attached) {
                attachOverlay()
                updateExpanded(expanded)
            }
            owner.registry.currentState = Lifecycle.State.RESUMED
            model.setTranscriptVisible(expanded)
        } catch (_: SecurityException) {
            onError()
        } catch (_: WindowManager.BadTokenException) {
            onError()
        }
    }

    fun show() {
        hidden = false
        visibility()
    }

    private fun back() {
        if (ViewCompat.getRootWindowInsets(rootView)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
            val imm = context.getSystemService(android.view.inputmethod.InputMethodManager::class.java)
            imm?.hideSoftInputFromWindow(rootView.windowToken, 0)
        } else if (!panelBack()) {
            updateExpanded(false)
        }
    }

    fun close() {
        if (closed) return
        closed = true
        runCatching { context.unregisterReceiver(screen) }
        detachOverlay()
        model.stop()
        owner.registry.currentState = Lifecycle.State.DESTROYED
        owner.viewModelStore.clear()
        mainScope.cancel()
        scope.cancel()
    }

    private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
}
