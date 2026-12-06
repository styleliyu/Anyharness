package app.hapi.companion

import android.app.Activity
import android.app.Application
import android.os.Bundle
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.work.Configuration
import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.HapiWorkerFactory
import app.hapi.companion.fcm.NotificationChannels
import app.hapi.companion.feature.settings.AppDiagnosticsLog
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchRuntime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Owns the process-singleton [AppGraph]. Compose reads it through
 * [app.hapi.companion.di.LocalAppGraph]; non-Compose entry points (FCM
 * service, WorkManager workers) reach it via `(context.applicationContext as
 * HapiApp).appGraph`.
 *
 * Also bridges [ProcessLifecycleOwner] into the graph (B-M3ab): foreground /
 * background drives `SseEngine.setLifecycleForeground` (retry deferral,
 * stale-socket rebuild on resume) and `POST /api/visibility` reporting so the
 * hub can suppress redundant push while the app is visibly connected.
 *
 * Push (B-M4a): notification channels are created here so they exist before
 * the first FCM message, and WorkManager is switched to on-demand
 * initialization (manifest removes the default initializer) with
 * [HapiWorkerFactory] — the push workers need [AppGraph], which this class
 * guarantees exists first even when WorkManager cold-starts the process.
 */
class HapiApp : Application(), Configuration.Provider {

    lateinit var appGraph: AppGraph
        private set

    override fun onCreate() {
        super.onCreate()
        AppDiagnosticsLog.installCrashHandler(this)
        appGraph = AppGraph(this)
        appGraph.start()
        // Offload SharedPreferences, safe-mode disk checks, and notification channel registration
        // off the main thread so cold start never stalls Choreographer (#9).
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            val safeMode = AppDiagnosticsLog.evaluateSafeModeOnLaunch(this@HapiApp)
            if (safeMode) {
                runCatching { app.hapi.companion.feature.taskwatch.TaskWatchService.stop(this@HapiApp) }
            }
            HarnessPrefsRuntime.syncFrom(this@HapiApp)
            NotificationChannels.ensureCreated(this@HapiApp)
        }
        var startedActivities = 0
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) {
                startedActivities++
                TaskWatchRuntime.setAppForeground(startedActivities > 0)
            }
            override fun onActivityStopped(activity: Activity) {
                startedActivities = (startedActivities - 1).coerceAtLeast(0)
                TaskWatchRuntime.setAppForeground(startedActivities > 0)
            }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                appGraph.setForeground(true)
            }

            override fun onStop(owner: LifecycleOwner) {
                appGraph.setForeground(false)
                TaskWatchRuntime.setAppForeground(false)
            }
        })
    }

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(HapiWorkerFactory { appGraph })
            .build()
}
