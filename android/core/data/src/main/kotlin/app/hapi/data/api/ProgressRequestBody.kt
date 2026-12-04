package app.hapi.data.api

import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.isActive
import okhttp3.MediaType
import okhttp3.RequestBody
import okio.BufferedSink

/**
 * Streaming OkHttp [RequestBody] for binary attachment uploads (`v0.8.0` Stage 2).
 * Streams in 64 KiB chunks without Base64 expansion, reports throttled byte progress
 * (~100ms / 4–10 Hz), and aborts immediately when the owning coroutine is cancelled.
 */
class ProgressRequestBody(
    private val bytes: ByteArray,
    private val contentType: MediaType?,
    private val isCancelled: () -> Boolean = { false },
    private val onProgress: (bytesTransferred: Long, totalBytes: Long) -> Unit = { _, _ -> },
) : RequestBody() {
    override fun contentType(): MediaType? = contentType

    override fun contentLength(): Long = bytes.size.toLong()

    override fun writeTo(sink: BufferedSink) {
        val total = bytes.size.toLong()
        if (total == 0L) {
            onProgress(0L, 0L)
            return
        }
        var offset = 0
        var lastReportAt = 0L
        while (offset < bytes.size) {
            if (isCancelled()) {
                throw java.io.IOException("Upload cancelled")
            }
            val chunk = minOf(CHUNK_BYTES, bytes.size - offset)
            sink.write(bytes, offset, chunk)
            offset += chunk
            val now = System.currentTimeMillis()
            if (offset >= bytes.size || now - lastReportAt >= PROGRESS_THROTTLE_MS) {
                lastReportAt = now
                onProgress(offset.toLong(), total)
            }
        }
    }

    private companion object {
        const val CHUNK_BYTES = 64 * 1024
        const val PROGRESS_THROTTLE_MS = 100L
    }
}
