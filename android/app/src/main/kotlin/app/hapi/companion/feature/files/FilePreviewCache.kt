package app.hapi.companion.feature.files

import android.content.Context
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.HapiJson
import java.io.File
import java.security.MessageDigest

/**
 * Shared LRU memory + disk cache for read-only file previews and git diffs.
 * Eliminates redundant hub fetches when reopening recently inspected files
 * (PRD.md #fr-4 & DESIGN.md #arch-mobile-chat §6.4), and exposes cache stats
 * and 1-tap eviction to Global Settings (PRD.md #fr-3 §4.3).
 */
object FilePreviewCache {
    private const val DIR_NAME = "file_preview_cache"
    private const val MAX_MEMORY_ENTRIES = 64
    private const val MAX_DISK_BYTES = 24L * 1024L * 1024L

    data class CachedEntry(
        val content: String,
        val cachedAtMs: Long,
    )

    data class CacheStats(
        val fileCount: Int,
        val totalBytes: Long,
    )

    private val lock = Any()
    private val memory = object : LinkedHashMap<String, CachedEntry>(MAX_MEMORY_ENTRIES, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedEntry>?): Boolean =
            size > MAX_MEMORY_ENTRIES
    }

    private fun resolveDir(context: Context?, overrideDir: File? = null): File? {
        if (overrideDir != null) return File(overrideDir, DIR_NAME).apply { mkdirs() }
        val ctx = context ?: return null
        return File(ctx.applicationContext.cacheDir, DIR_NAME).apply { mkdirs() }
    }

    private fun keyHash(key: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun buildKey(hubUrl: String, sessionId: String, path: String, mode: String, staged: Boolean?): String =
        "$hubUrl|$sessionId|$mode|${staged ?: "auto"}|$path"

    fun get(context: Context?, key: String, overrideDir: File? = null): CachedEntry? {
        synchronized(lock) {
            memory[key]?.let { return it }
        }
        val dir = resolveDir(context, overrideDir) ?: return null
        val file = File(dir, "${keyHash(key)}.cache")
        if (!file.isFile) return null
        return runCatching {
            val text = file.readText(Charsets.UTF_8)
            val entry = CachedEntry(text, file.lastModified())
            synchronized(lock) {
                memory[key] = entry
            }
            entry
        }.getOrNull()
    }

    fun put(context: Context?, key: String, content: String, overrideDir: File? = null) {
        val now = System.currentTimeMillis()
        synchronized(lock) {
            memory[key] = CachedEntry(content, now)
        }
        val dir = resolveDir(context, overrideDir) ?: return
        runCatching {
            val file = File(dir, "${keyHash(key)}.cache")
            file.writeText(content, Charsets.UTF_8)
            trimDiskIfNeeded(dir)
        }
    }

    fun getFileResponse(context: Context?, key: String, overrideDir: File? = null): FileReadResponse? {
        val raw = get(context, key, overrideDir)?.content ?: return null
        return runCatching { HapiJson.decodeFromString(FileReadResponse.serializer(), raw) }.getOrNull()
    }

    fun putFileResponse(context: Context?, key: String, response: FileReadResponse, overrideDir: File? = null) {
        if (!response.success) return
        val encoded = runCatching { HapiJson.encodeToString(FileReadResponse.serializer(), response) }.getOrNull()
            ?: return
        put(context, key, encoded, overrideDir)
    }

    fun stats(context: Context): CacheStats = stats(File(context.applicationContext.cacheDir, DIR_NAME))

    fun stats(dir: File): CacheStats {
        val files = dir.listFiles()?.filter { it.isFile }.orEmpty()
        return CacheStats(
            fileCount = files.size,
            totalBytes = files.sumOf { it.length() },
        )
    }

    fun clear(context: Context?, overrideDir: File? = null) {
        synchronized(lock) {
            memory.clear()
        }
        val dir = when {
            overrideDir != null -> File(overrideDir, DIR_NAME)
            context != null -> File(context.applicationContext.cacheDir, DIR_NAME)
            else -> null
        } ?: return
        runCatching {
            dir.listFiles()?.forEach { it.delete() }
        }
    }

    private fun trimDiskIfNeeded(dir: File) {
        val files = dir.listFiles()?.filter { it.isFile }?.sortedBy { it.lastModified() }.orEmpty()
        var total = files.sumOf { it.length() }
        for (file in files) {
            if (total <= MAX_DISK_BYTES) break
            val len = file.length()
            if (file.delete()) total -= len
        }
    }
}
