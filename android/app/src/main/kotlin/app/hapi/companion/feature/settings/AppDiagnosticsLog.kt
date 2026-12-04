package app.hapi.companion.feature.settings

import android.content.Context
import android.os.Build
import app.hapi.companion.BuildConfig
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Lightweight 200-entry in-memory ring buffer + local redacted crash/error file
 * for 1-tap diagnostic export from UnifiedSettingsTab (FR-2.1, RL-2).
 */
object AppDiagnosticsLog {
    private const val MAX_ENTRIES = 200
    private const val CRASH_FILE_NAME = "anyharness_diagnostics_crash.log"
    private const val MAX_CRASH_FILE_BYTES = 64 * 1024

    private val JWT_RE = Regex("eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")
    private val BEARER_RE = Regex("Bearer\\s+[A-Za-z0-9._~+/-]+=*", RegexOption.IGNORE_CASE)
    private val HAPI_TOKEN_RE = Regex("\\b(?:ahd|ahp)\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+")
    private val SK_KEY_RE = Regex("\\bsk-[A-Za-z0-9_-]{16,}\\b")
    private val QUERY_SECRET_RE = Regex("([?&](?:code|token|accessToken|managerToken)=)[^&\\s\"']+", RegexOption.IGNORE_CASE)

    data class Entry(
        val ts: Long,
        val level: String,
        val tag: String,
        val message: String,
    )

    private val lock = Any()
    private val ring = ArrayDeque<Entry>(MAX_ENTRIES)
    @Volatile
    private var crashHandlerInstalled = false

    fun redactSecrets(raw: String): String = raw
        .replace(JWT_RE, "[JWT]")
        .replace(BEARER_RE, "Bearer [REDACTED]")
        .replace(HAPI_TOKEN_RE, "[HAPI_TOKEN]")
        .replace(SK_KEY_RE, "[API_KEY]")
        .replace(QUERY_SECRET_RE, "$1[REDACTED]")

    fun record(level: String, tag: String, message: String) {
        val clean = redactSecrets(message).take(1200)
        val entry = Entry(System.currentTimeMillis(), level.uppercase(Locale.US), tag, clean)
        synchronized(lock) {
            if (ring.size >= MAX_ENTRIES) ring.removeFirst()
            ring.addLast(entry)
        }
    }

    fun snapshot(): List<Entry> = synchronized(lock) { ring.toList() }

    fun clear() {
        synchronized(lock) { ring.clear() }
    }

    fun installCrashHandler(context: Context) {
        if (crashHandlerInstalled) return
        crashHandlerInstalled = true
        val appContext = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching {
                val trace = redactSecrets(throwable.stackTraceToString())
                record("CRASH", thread.name, trace)
                appendCrashFile(appContext, "[${formatTs(System.currentTimeMillis())}] CRASH/${thread.name}\n$trace\n\n")
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    private fun appendCrashFile(context: Context, text: String) {
        val file = File(context.cacheDir, CRASH_FILE_NAME)
        val existing = if (file.isFile) runCatching { file.readText(Charsets.UTF_8) }.getOrDefault("") else ""
        val combined = existing + text
        val trimmed = if (combined.length > MAX_CRASH_FILE_BYTES) {
            combined.takeLast(MAX_CRASH_FILE_BYTES)
        } else combined
        file.writeText(trimmed, Charsets.UTF_8)
    }

    fun readSavedCrashLog(context: Context?): String {
        val ctx = context ?: return ""
        val file = File(ctx.applicationContext.cacheDir, CRASH_FILE_NAME)
        if (!file.isFile) return ""
        return runCatching { redactSecrets(file.readText(Charsets.UTF_8)) }.getOrDefault("")
    }

    fun exportRedactedBundle(context: Context?, extraSummary: Map<String, String> = emptyMap()): String {
        val sb = StringBuilder()
        sb.appendLine("=== AnyHarness Android Diagnostics ===")
        sb.appendLine("exportedAt: ${formatTs(System.currentTimeMillis())}")
        sb.appendLine("appVersion: ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
        sb.appendLine("device: ${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE} / SDK ${Build.VERSION.SDK_INT})")
        for ((k, v) in extraSummary) {
            sb.appendLine("$k: ${redactSecrets(v)}")
        }
        sb.appendLine()
        sb.appendLine("--- Recent In-Memory Logs (${snapshot().size}) ---")
        val entries = snapshot()
        if (entries.isEmpty()) {
            sb.appendLine("(none)")
        } else {
            for (e in entries.takeLast(80)) {
                sb.appendLine("${formatTs(e.ts)} [${e.level}/${e.tag}] ${e.message}")
            }
        }
        val crash = readSavedCrashLog(context)
        if (crash.isNotBlank()) {
            sb.appendLine()
            sb.appendLine("--- Saved Crash Log ---")
            sb.appendLine(crash.takeLast(8192))
        }
        return redactSecrets(sb.toString())
    }

    private fun formatTs(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))
}
