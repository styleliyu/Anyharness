package app.hapi.companion

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.fcm.PushNotifications
import app.hapi.companion.feature.settings.ThemeMode
import app.hapi.companion.feature.settings.ThemeSettings
import app.hapi.companion.feature.share.parseSharedIntent
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.ui.markdown.LocalCodeWrapEnabled
import app.hapi.companion.ui.components.LocalDiffSoftWrapEnabled
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.pairing.BindLink
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * Single-activity entry point (`launchMode="singleTask"`). Hosts the
 * Navigation Compose graph under the persisted theme choice
 * ([AppGraph.themePrefs], B-M4e) and feeds two intent routes — cold start and
 * [onNewIntent] — into [AppGraph] flows the navigation layer consumes:
 *
 *  - `hapicompanion://bind?hub=…&code=…` pairing deep links (parsing stays in
 *    [BindLink]) → [AppGraph.pendingBindLink];
 *  - the **internal** notification-tap route ([PushNotifications.ACTION_OPEN_SESSION]
 *    + session-id extra, B-M4a — explicit intent, deliberately no public URI)
 *    → [AppGraph.pendingOpenSession].
 */
// AppCompatActivity (not ComponentActivity) since B-M5a: the appcompat base
// class is what applies AppCompatDelegate.setApplicationLocales on API < 33
// (per-app language switching); on API 33+ the framework handles it.
class MainActivity : AppCompatActivity() {

    private val appGraph: AppGraph get() = (application as HapiApp).appGraph

    private var openSessionJob: Job? = null

    private val notificationPermissionRequest =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) {
            // Denial is respected silently: pushes still arrive and update in-app
            // state via SSE; only the OS notification surface stays quiet.
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= 30) {
            // Compose's imePadding is the single keyboard-inset owner. With the
            // default adjust mode, the AppCompat subdecor ALSO resizes the
            // window for the IME (device-observed: a keyboard-sized gap above
            // the keyboard). ADJUST_NOTHING kills the legacy resize; IME
            // insets are always delivered on 30+ regardless of soft-input
            // mode. On 26–29 the ime() backport requires adjustResize, so
            // those keep the default (and tolerate the legacy behavior).
            @Suppress("DEPRECATION")
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
        }
        if (savedInstanceState == null) {
            lifecycleScope.launch(kotlinx.coroutines.Dispatchers.IO) {
                app.hapi.companion.feature.chat.attachments.AttachmentPreparer.sweepOrphanTempFiles(applicationContext)
            }
            // Only a fresh launch consumes the launching intent — after a
            // config change / process restore the same (already-consumed)
            // intent is redelivered and must not resurrect the confirm card
            // (or re-trigger a notification navigation).
            handleBindIntent(intent)
            handleOpenSessionIntent(intent)
            handleShareIntent(intent)
        }
        setContent {
            // Follow-system default renders for the first frames while the
            // DataStore read completes; the persisted choice then applies.
            val theme by appGraph.themePrefs.settings.collectAsState(initial = ThemeSettings())
            val codeWrapEnabled by HarnessPrefsRuntime.codeWrapEnabled.collectAsState()
            val diffSoftWrapEnabled by HarnessPrefsRuntime.diffSoftWrapEnabled.collectAsState()
            val darkTheme = when (theme.mode) {
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
                ThemeMode.LIGHT -> false
                ThemeMode.DARK, ThemeMode.OLED -> true
            }
            val view = LocalView.current
            SideEffect {
                val controller = WindowCompat.getInsetsController(window, view)
                controller.isAppearanceLightStatusBars = !darkTheme
                controller.isAppearanceLightNavigationBars = !darkTheme
            }
            HapiTheme(
                darkTheme = darkTheme,
                dynamicColor = theme.dynamicColor,
                oled = theme.mode == ThemeMode.OLED,
                preset = theme.preset,
            ) {
                CompositionLocalProvider(
                    LocalAppGraph provides appGraph,
                    LocalCodeWrapEnabled provides codeWrapEnabled,
                    LocalDiffSoftWrapEnabled provides diffSoftWrapEnabled,
                ) {
                    HapiNavigation()
                }
            }
        }
        maybeRequestNotificationPermission()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleBindIntent(intent)
        handleOpenSessionIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        val input = intent?.let(::parseSharedIntent) ?: return
        appGraph.receiveShare(input)
        // The inbox owns the handoff now. Do not replay external extras if
        // Android later recreates this activity from its current Intent.
        setIntent(Intent(intent).apply {
            removeExtra(Intent.EXTRA_STREAM)
            removeExtra(Intent.EXTRA_TEXT)
            removeExtra(Intent.EXTRA_HTML_TEXT)
            clipData = null
        })
    }

    private fun handleBindIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_VIEW) return
        val data = intent.data ?: return
        val link = BindLink.parse(data.toString())
        if (link != null) {
            appGraph.pendingBindLink.value = link
        } else if (BindLink.SCHEME.equals(data.scheme, ignoreCase = true)) {
            // Ours but malformed (truncated QR, mangled copy/paste).
            appGraph.pairingNotice.value = getString(R.string.pairing_invalid_link)
        }
    }

    /** Notification tap: stash the target session for `HapiNavigation`. */
    private fun handleOpenSessionIntent(intent: Intent?) {
        if (intent?.action != PushNotifications.ACTION_OPEN_SESSION) return
        val sessionId = intent.getStringExtra(PushNotifications.EXTRA_SESSION_ID) ?: return
        val hub = intent.getStringExtra(app.hapi.companion.fcm.NotificationActionReceiver.EXTRA_HUB_URL)
            ?: intent.getStringExtra(app.hapi.companion.feature.taskwatch.TaskWatchService.EXTRA_HUB)
            ?: return
        openSessionJob?.cancel()
        openSessionJob = lifecycleScope.launch {
            appGraph.awaitReady()
            if (appGraph.hubRegistry.setActiveHub(hub)) {
                appGraph.activeHubGraph.first { it?.hubUrl == hub }
                if (appGraph.hubRegistry.activeHubUrl == hub) appGraph.pendingOpenSession.value = AppGraph.OpenSessionTarget(
                    hub, sessionId, intent.getStringExtra(app.hapi.companion.feature.taskwatch.TaskWatchService.EXTRA_TASK))
            }
        }
    }

    /**
     * POST_NOTIFICATIONS (API 33+) — asked once a hub is paired so local SSE
     * alerts and TaskWatch notifications can be shown without FCM.
     */
    private fun maybeRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return
        lifecycleScope.launch {
            appGraph.hubRegistry.state.first { it.hubs.isNotEmpty() }
            val granted = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionRequest.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}
