package app.hapi.companion.feature.files

import android.content.Context
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.HapiJson
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

/**
 * Shared atomic LRU memory + disk cache for read-only file previews and git diffs (`v0.8.0` Stage 2):
 * - Memory LRU bounded by byte budget ([MAX_MEMORY_BYTES] = 16 MiB, `NFR-2.4`);
 * - Disk writes use `.tmp` + atomic `Files.move(..., ATOMIC_MOVE, REPLACE_EXISTING)` under [diskLock] (`RL-7`);
 * - Callers invoke from `Dispatchers.IO` so main-thread IO stays 0ms.
 */
object FilePreviewCache {
    private const val DIR_NAME = "file_preview_cache"
    const val MAX_MEMORY_BYTES = 16L * 1024L * 1024L
    private const val MAX_DISK_BYTES = 24L * 1024L * 1024L

    data class CachedEntry(
        val content: String,
        val cachedAtMs: Long,
        val byteSize: Long = content.length.toLong() * 2L,
    )

    data class CacheStats(
        val fileCount: Int,
        val totalBytes: Long,
    )

    private val lock = Any()
    private val diskLock = Any()
    private var memoryBytes = 0L
    private val memory = LinkedHashMap<String, CachedEntry>(32, 0.75f, true)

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

    fun diffKey(hubUrl: String, sessionId: String, path: String, staged: Boolean, originalPath: String?): String =
        if (originalPath == null) buildKey(hubUrl, sessionId, path, "diff", staged)
        else buildKey(hubUrl, sessionId, "${originalPath.length}:$originalPath$path", "rename", staged)

    internal fun currentMemoryBytes(): Long = synchronized(lock) { memoryBytes }

    private fun putMemoryLocked(key: String, entry: CachedEntry) {
        val prev = memory.remove(key)
        if (prev != null) memoryBytes -= prev.byteSize
        if (entry.byteSize > MAX_MEMORY_BYTES) return
        memory[key] = entry
        memoryBytes += entry.byteSize
        val iterator = memory.entries.iterator()
        while (memoryBytes > MAX_MEMORY_BYTES && iterator.hasNext()) {
            val eldest = iterator.next()
            memoryBytes -= eldest.value.byteSize
            iterator.remove()
        }
    }

    fun get(context: Context?, key: String, overrideDir: File? = null): CachedEntry? {
        synchronized(lock) {
            memory[key]?.let { return it }
        }
        val dir = resolveDir(context, overrideDir) ?: return null
        val file = File(dir, "${keyHash(key)}.cache")
        return synchronized(diskLock) {
            if (!file.isFile) return@synchronized null
            runCatching {
                val text = file.readText(Charsets.UTF_8)
                val entry = CachedEntry(text, file.lastModified())
                synchronized(lock) { putMemoryLocked(key, entry) }
                entry
            }.getOrNull()
        }
    }

    fun put(context: Context?, key: String, content: String, overrideDir: File? = null) {
        val now = System.currentTimeMillis()
        val entry = CachedEntry(content, now)
        synchronized(lock) { putMemoryLocked(key, entry) }
        val dir = resolveDir(context, overrideDir) ?: return
        synchronized(diskLock) {
            runCatching {
                val hash = keyHash(key)
                val target = File(dir, "$hash.cache")
                val tmp = File(dir, "$hash.${System.nanoTime()}.tmp")
                try {
                    tmp.writeText(content, Charsets.UTF_8)
                    try {
                        Files.move(
                            tmp.toPath(),
                            target.toPath(),
                            StandardCopyOption.ATOMIC_MOVE,
                            StandardCopyOption.REPLACE_EXISTING,
                        )
                    } catch (_: Exception) {
                        Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
                    }
                } catch (t: Throwable) {
                    tmp.delete()
                    throw t
                }
                trimDiskIfNeeded(dir)
            }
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
        val files = dir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") }.orEmpty()
        return CacheStats(
            fileCount = files.size,
            totalBytes = files.sumOf { it.length() },
        )
    }

    fun clear(context: Context?, overrideDir: File? = null) {
        synchronized(lock) {
            memory.clear()
            memoryBytes = 0L
        }
        val dir = when {
            overrideDir != null -> File(overrideDir, DIR_NAME)
            context != null -> File(context.applicationContext.cacheDir, DIR_NAME)
            else -> null
        } ?: return
        synchronized(diskLock) {
            runCatching {
                dir.listFiles()?.forEach { it.delete() }
            }
        }
    }

    private fun trimDiskIfNeeded(dir: File) {
        val files = dir.listFiles()?.filter { it.isFile && !it.name.endsWith(".tmp") }?.sortedBy { it.lastModified() }.orEmpty()
        var total = files.sumOf { it.length() }
        for (file in files) {
            if (total <= MAX_DISK_BYTES) break
            val len = file.length()
            if (file.delete()) total -= len
        }
    }
}
