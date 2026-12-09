package app.hapi.companion.feature.chat.attachments

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Async decode outcome for a wire `previewUrl` thumbnail. */
sealed interface PreviewImage {
    /** Decode still running — render a neutral placeholder. */
    data object Loading : PreviewImage

    data class Ready(val bitmap: ImageBitmap) : PreviewImage

    /** Not a data URL / undecodable — fall back to the filename chip. */
    data object Unavailable : PreviewImage
}

private val decodedBitmapCache = object : LruCache<String, ImageBitmap>(24) {}

private fun cacheKeyForBytes(bytes: ByteArray, maxDimension: Int): String {
    val head = if (bytes.size >= 16) bytes.copyOfRange(0, 16).contentHashCode() else bytes.contentHashCode()
    val tail = if (bytes.size >= 16) bytes.copyOfRange(bytes.size - 16, bytes.size).contentHashCode() else 0
    return "b:${bytes.size}:$head:$tail:$maxDimension"
}

private fun cacheKeyForUrl(previewUrl: String, maxDimension: Int): String =
    "u:${previewUrl.length}:${previewUrl.hashCode()}:$maxDimension"

/**
 * Decode an `AttachmentMetadata.previewUrl` data URL into a bubble thumbnail.
 * Offloaded to [Dispatchers.Default] with an in-memory [LruCache].
 */
@Composable
fun rememberPreviewImage(previewUrl: String?, maxDimension: Int = 512): State<PreviewImage> =
    produceState<PreviewImage>(initialValue = PreviewImage.Loading, previewUrl, maxDimension) {
        if (previewUrl == null) {
            value = PreviewImage.Unavailable
            return@produceState
        }
        val key = cacheKeyForUrl(previewUrl, maxDimension)
        decodedBitmapCache.get(key)?.let { cached ->
            value = PreviewImage.Ready(cached)
            return@produceState
        }
        value = withContext(Dispatchers.Default) {
            val bytes = AttachmentPolicy.bytesFromDataUrl(previewUrl)
            val bitmap = bytes?.let { decodeDownsampled(it, maxDimension) }
            if (bitmap != null) {
                decodedBitmapCache.put(key, bitmap)
                PreviewImage.Ready(bitmap)
            } else {
                PreviewImage.Unavailable
            }
        }
    }

/**
 * Off-main-thread decode for composer chip thumbs with [LruCache] reuse.
 */
@Composable
fun rememberChipThumbnail(previewBytes: ByteArray?): ImageBitmap? {
    val state by produceState<ImageBitmap?>(initialValue = null, previewBytes) {
        if (previewBytes == null) {
            value = null
            return@produceState
        }
        val key = cacheKeyForBytes(previewBytes, AttachmentPolicy.PREVIEW_MAX_DIMENSION)
        decodedBitmapCache.get(key)?.let { cached ->
            value = cached
            return@produceState
        }
        value = withContext(Dispatchers.Default) {
            decodeDownsampled(previewBytes, AttachmentPolicy.PREVIEW_MAX_DIMENSION)?.also {
                decodedBitmapCache.put(key, it)
            }
        }
    }
    return state
}

/**
 * Off-main-thread decode for the 1440px non-blocking image preview panel (B19).
 * Prefers local in-memory [highResBytes] when available and falls back to [previewUrl].
 */
@Composable
fun rememberHighResPreviewImage(
    highResBytes: ByteArray?,
    previewUrl: String?,
    maxDimension: Int = AttachmentPolicy.HIGH_RES_PREVIEW_MAX_DIMENSION,
): State<PreviewImage> = produceState<PreviewImage>(
    initialValue = PreviewImage.Loading,
    highResBytes,
    previewUrl,
    maxDimension,
) {
    if (highResBytes == null && previewUrl == null) {
        value = PreviewImage.Unavailable
        return@produceState
    }
    val key = when {
        highResBytes != null -> cacheKeyForBytes(highResBytes, maxDimension)
        previewUrl != null -> cacheKeyForUrl(previewUrl, maxDimension)
        else -> null
    }
    if (key != null) {
        decodedBitmapCache.get(key)?.let { cached ->
            value = PreviewImage.Ready(cached)
            return@produceState
        }
    }
    value = withContext(Dispatchers.Default) {
        val bytes = highResBytes ?: previewUrl?.let(AttachmentPolicy::bytesFromDataUrl)
        val bitmap = bytes?.let { decodeDownsampled(it, maxDimension) }
        if (bitmap != null) {
            if (key != null) decodedBitmapCache.put(key, bitmap)
            PreviewImage.Ready(bitmap)
        } else {
            PreviewImage.Unavailable
        }
    }
}

internal fun decodeDownsampled(bytes: ByteArray, maxDimension: Int): ImageBitmap? {
    return try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val options = BitmapFactory.Options().apply {
            inSampleSize = AttachmentPolicy.sampleSizeFor(bounds.outWidth, bounds.outHeight, maxDimension)
        }
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
        val longest = maxOf(decoded.width, decoded.height)
        val finalBitmap = if (maxDimension > 0 && longest > maxDimension) {
            val scale = maxDimension.toFloat() / longest.toFloat()
            val targetW = (decoded.width * scale).toInt().coerceAtLeast(1)
            val targetH = (decoded.height * scale).toInt().coerceAtLeast(1)
            val scaled = Bitmap.createScaledBitmap(decoded, targetW, targetH, true)
            if (scaled !== decoded) decoded.recycle()
            scaled
        } else {
            decoded
        }
        finalBitmap.asImageBitmap()
    } catch (_: Exception) {
        null
    } catch (_: OutOfMemoryError) {
        null
    }
}
