package app.hapi.companion.feature.update

import androidx.core.content.FileProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Test

class UpdateFileProviderTest {
    @Test fun attachmentAndUpdateUrisBothExposeTheirOwnFiles() {
        assertReadable("attachments", ".txt", "attachment payload".toByteArray())
        assertReadable("updates", ".apk", "update payload".toByteArray())
    }

    private fun assertReadable(directoryName: String, suffix: String, expected: ByteArray) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.cacheDir, directoryName).apply { mkdirs() }
        val file = File.createTempFile("provider-test-", suffix, directory)
        try {
            file.writeBytes(expected)
            val authority = context.packageName + "." + directoryName
            val uri = FileProvider.getUriForFile(context, authority, file)
            val actual = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            assertArrayEquals("Content served by " + uri, expected, actual)
        } finally {
            file.delete()
        }
    }
}
