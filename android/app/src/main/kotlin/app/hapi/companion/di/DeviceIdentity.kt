package app.hapi.companion.di

import android.os.Build
import app.hapi.companion.BuildConfig

/**
 * Formats a human-readable device model and User-Agent so the desktop Hub
 * never falls back to raw HTTP client UAs such as `okhttp/4.12.0`.
 */
object DeviceIdentity {
    fun deviceModel(): String {
        val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
        val model = Build.MODEL?.trim().orEmpty()
        val combined = when {
            model.isBlank() && manufacturer.isBlank() -> "Android Device"
            model.isBlank() -> manufacturer
            manufacturer.isBlank() -> model
            model.startsWith(manufacturer, ignoreCase = true) -> model
            else -> "$manufacturer $model"
        }
        return combined.take(80)
    }

    fun userAgent(): String = "AnyHarness-Android/${BuildConfig.VERSION_NAME} (${deviceModel()})"
}
