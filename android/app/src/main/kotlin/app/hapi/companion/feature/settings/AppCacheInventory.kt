package app.hapi.companion.feature.settings

import android.content.Context
import app.hapi.companion.feature.files.FilePreviewCache
import java.io.File

/**
 * Unified 6-directory local cache governance (`v0.8.0` Stage 2, `PRD#fr-stage2`):
 * scans and clears all 6 app cache roots so Settings displays accurate real disk usage:
 * `file_preview_cache`, `hub-images`, `generated-media`, `attachments`, `updates`, `text-exports`.
 */
object AppCacheInventory {
    data class CategorySpec(val dirName: String, val label: String)

    data class CategoryStats(
        val dirName: String,
        val label: String,
        val fileCount: Int,
        val totalBytes: Long,
    )

    data class Summary(
        val categories: List<CategoryStats>,
    ) {
        val totalFiles: Int get() = categories.sumOf { it.fileCount }
        val totalBytes: Long get() = categories.sumOf { it.totalBytes }
    }

    val CATEGORIES: List<CategorySpec> = listOf(
        CategorySpec("file_preview_cache", "文件预览与 Diff"),
        CategorySpec("hub-images", "聊天图片缓存"),
        CategorySpec("generated-media", "生成媒体下载"),
        CategorySpec("attachments", "附件临时文件"),
        CategorySpec("updates", "更新安装包"),
        CategorySpec("text-exports", "文本导出"),
    )

    fun scan(context: Context): Summary = scan(context.applicationContext.cacheDir)

    fun scan(cacheRoot: File): Summary {
        val list = CATEGORIES.map { spec ->
            val dir = File(cacheRoot, spec.dirName)
            var files = 0
            var bytes = 0L
            if (dir.isDirectory) {
                dir.walkTopDown().forEach { f ->
                    if (f.isFile) {
                        files += 1
                        bytes += f.length()
                    }
                }
            }
            CategoryStats(spec.dirName, spec.label, files, bytes)
        }
        return Summary(list)
    }

    private val TTL_CATEGORIES: Set<String> = setOf(
        "generated-media",
        "attachments",
        "updates",
        "text-exports",
    )

    const val DEFAULT_TTL_MS: Long = 7L * 24 * 60 * 60 * 1000L
    const val DEFAULT_CATEGORY_CAP_BYTES: Long = 128L * 1024 * 1024L

    fun clearAll(
        context: Context,
        onEvictImageCache: (() -> Unit)? = null,
    ) {
        FilePreviewCache.clear(context)
        if (onEvictImageCache != null) {
            runCatching { onEvictImageCache() }
            CATEGORIES.forEach { spec ->
                if (spec.dirName != "hub-images") {
                    clearCategory(context.applicationContext.cacheDir, spec.dirName)
                }
            }
        } else {
            clearAll(context.applicationContext.cacheDir)
        }
    }

    fun clearAll(cacheRoot: File) {
        CATEGORIES.forEach { spec ->
            clearCategory(cacheRoot, spec.dirName)
        }
    }

    fun clearCategory(cacheRoot: File, dirName: String) {
        val dir = File(cacheRoot, dirName)
        if (!dir.isDirectory) return
        runCatching {
            dir.listFiles()?.forEach { child -> child.deleteRecursively() }
        }
    }

    fun pruneExpired(context: Context) {
        pruneExpired(context.applicationContext.cacheDir)
    }

    fun pruneExpired(
        cacheRoot: File,
        nowMs: Long = System.currentTimeMillis(),
        maxAgeMs: Long = DEFAULT_TTL_MS,
        maxCategoryBytes: Long = DEFAULT_CATEGORY_CAP_BYTES,
    ) {
        val cutoff = nowMs - maxAgeMs
        TTL_CATEGORIES.forEach { dirName ->
            val dir = File(cacheRoot, dirName)
            if (!dir.isDirectory) return@forEach
            runCatching {
                val files = dir.walkTopDown().filter { it.isFile }.toMutableList()
                val kept = mutableListOf<File>()
                for (file in files) {
                    if (file.lastModified() in 1L..cutoff) {
                        file.delete()
                    } else {
                        kept += file
                    }
                }
                var totalBytes = kept.sumOf { it.length() }
                if (totalBytes > maxCategoryBytes) {
                    kept.sortBy { it.lastModified() }
                    for (file in kept) {
                        if (totalBytes <= maxCategoryBytes) break
                        val len = file.length()
                        if (file.delete()) {
                            totalBytes -= len
                        }
                    }
                }
            }
        }
    }
}
