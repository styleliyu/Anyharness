package app.hapi.companion.fcm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.provider.Settings
import app.hapi.companion.R
import app.hapi.companion.feature.settings.AlertStyle
import app.hapi.data.push.PushPayload

/**
 * Registers notification channels idempotently on app start.
 *
 * v0.9.0 Stage 0 (FR-0.2 / RL-4): adds 5 semantic presentation channels so each
 * local alert category (approval / completed / error) dynamically routes to the
 * exact sound/vibration/banner behavior chosen by the user, defaulting to
 * [CHANNEL_LOCAL_BANNER_MUTED] (gentle visual banner, zero sound, zero vibration).
 */
object NotificationChannels {

    const val CHANNEL_LOCAL_SILENT = "anyharness_alert_silent"
    const val CHANNEL_LOCAL_BANNER_MUTED = "anyharness_alert_banner_muted"
    const val CHANNEL_LOCAL_SOUND = "anyharness_alert_sound"
    const val CHANNEL_LOCAL_VIBRATE = "anyharness_alert_vibrate"
    const val CHANNEL_LOCAL_SOUND_VIBRATE = "anyharness_alert_sound_vibrate"

    fun channelIdFor(style: AlertStyle): String? = when (style) {
        AlertStyle.OFF -> null
        AlertStyle.SILENT -> CHANNEL_LOCAL_SILENT
        AlertStyle.BANNER_MUTED -> CHANNEL_LOCAL_BANNER_MUTED
        AlertStyle.SOUND -> CHANNEL_LOCAL_SOUND
        AlertStyle.VIBRATE -> CHANNEL_LOCAL_VIBRATE
        AlertStyle.SOUND_AND_VIBRATE -> CHANNEL_LOCAL_SOUND_VIBRATE
    }

    fun channelSettingsIntent(context: Context, style: AlertStyle): Intent {
        val channelId = channelIdFor(style) ?: CHANNEL_LOCAL_BANNER_MUTED
        return Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    fun ensureCreated(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val soundAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        manager.createNotificationChannels(
            listOf(
                // Semantic local alert channels (v0.9.0 Stage 0, default zero vibration)
                NotificationChannel(
                    CHANNEL_LOCAL_SILENT,
                    "静默提醒（仅通知栏）",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "仅在状态栏静默展示，不弹横幅、无声无震动"
                    setSound(null, null)
                    enableVibration(false)
                },
                NotificationChannel(
                    CHANNEL_LOCAL_BANNER_MUTED,
                    "温和横幅（无声无震动）",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "默认提醒级别：顶部温和展示横幅，关闭提示音与震动"
                    setSound(null, null)
                    enableVibration(false)
                },
                NotificationChannel(
                    CHANNEL_LOCAL_SOUND,
                    "提示音提醒（无震动）",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "横幅展示并播放系统提示音，关闭震动"
                    setSound(defaultSound, soundAttrs)
                    enableVibration(false)
                },
                NotificationChannel(
                    CHANNEL_LOCAL_VIBRATE,
                    "仅震动提醒",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "横幅展示并轻震提醒，关闭提示音"
                    setSound(null, null)
                    enableVibration(true)
                },
                NotificationChannel(
                    CHANNEL_LOCAL_SOUND_VIBRATE,
                    "声音与震动提醒",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "横幅展示并同时开启提示音与震动"
                    setSound(defaultSound, soundAttrs)
                    enableVibration(true)
                },
                // Legacy fallback channels (quiet defaults to honor RL-4)
                NotificationChannel(
                    PushPayload.CHANNEL_PERMISSION_REQUESTS,
                    context.getString(R.string.channel_permission_requests),
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = context.getString(R.string.channel_permission_requests_desc)
                    setSound(null, null)
                    enableVibration(false)
                },
                NotificationChannel(
                    PushPayload.CHANNEL_INPUT_REQUESTS,
                    context.getString(R.string.channel_input_requests),
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = context.getString(R.string.channel_input_requests_desc)
                    setSound(null, null)
                    enableVibration(false)
                },
                NotificationChannel(
                    PushPayload.CHANNEL_READY,
                    context.getString(R.string.channel_ready),
                    NotificationManager.IMPORTANCE_DEFAULT,
                ).apply {
                    description = context.getString(R.string.channel_ready_desc)
                    setSound(null, null)
                    enableVibration(false)
                },
                NotificationChannel(
                    PushPayload.CHANNEL_TASK_NOTIFICATIONS,
                    context.getString(R.string.channel_task_notifications),
                    NotificationManager.IMPORTANCE_DEFAULT,
                ).apply {
                    description = context.getString(R.string.channel_task_notifications_desc)
                    setSound(null, null)
                    enableVibration(false)
                },
            ),
        )
    }
}
