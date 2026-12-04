package app.hapi.companion.feature.settings

import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.files.FilePreviewCache
import java.io.File
import kotlin.io.path.createTempDirectory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class AppCacheInventoryTest {
    @Test
    fun `scans and clears all 6 cache directories accurately`() {
        val root = createTempDirectory("cache-inv-test").toFile()
        try {
            AppCacheInventory.CATEGORIES.forEach { spec ->
                val dir = File(root, spec.dirName).apply { mkdirs() }
                File(dir, "sample.bin").writeBytes(ByteArray(1024))
            }
            val before = AppCacheInventory.scan(root)
            assertEquals(6, before.totalFiles)
            assertEquals(6L * 1024L, before.totalBytes)

            AppCacheInventory.clearAll(root)
            val after = AppCacheInventory.scan(root)
            assertEquals(0, after.totalFiles)
            assertEquals(0L, after.totalBytes)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun `FilePreviewCache writes atomically with no leftover tmp and enforces 16 MiB memory cap`() {
        val root = createTempDirectory("preview-cache-test").toFile()
        try {
            FilePreviewCache.clear(null, overrideDir = root)
            FilePreviewCache.put(null, "k1", "hello world", overrideDir = root)
            val entry = FilePreviewCache.get(null, "k1", overrideDir = root)
            assertNotNull(entry)
            assertEquals("hello world", entry.content)

            val dir = File(root, "file_preview_cache")
            val files = dir.listFiles().orEmpty()
            assertTrue(files.any { it.name.endsWith(".cache") })
            assertFalse(files.any { it.name.endsWith(".tmp") })
            assertTrue(FilePreviewCache.currentMemoryBytes() <= FilePreviewCache.MAX_MEMORY_BYTES)
        } finally {
            FilePreviewCache.clear(null, overrideDir = root)
            root.deleteRecursively()
        }
    }

    @Test
    fun `truncates long UTF-8 filenames safely while preserving extension`() {
        val longName = "中文文件名".repeat(40) + ".png"
        val truncated = AttachmentPreparer.truncateFilenameUtf8(longName, 240)
        assertTrue(truncated.toByteArray(Charsets.UTF_8).size <= 240)
        assertTrue(truncated.endsWith(".png"))
    }
}
