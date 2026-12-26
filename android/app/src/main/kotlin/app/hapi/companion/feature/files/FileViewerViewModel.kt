package app.hapi.companion.feature.files

import android.content.Context
import app.hapi.data.api.ApiError
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.UnifiedDiffParser
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.objOrNull
import java.io.File
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ------------------------------------------------------------- UI models --

enum class ViewerMode { DIFF, FILE }

private const val MAX_SAVE_BYTES = 10 * 1024 * 1024

/**
 * Production passes resource-resolved labels from the Navigation holder.
 */
class FileViewerStrings(
    val loadDiffFailed: String = "加载 Diff 失败",
    val readFileFailed: String = "读取文件失败",
)

sealed interface DiffUiState {
    data object Loading : DiffUiState

    /** Diff succeeded but printed nothing (no changes on this side). */
    data object Empty : DiffUiState
    data class Failed(val message: String) : DiffUiState
    data class Ready(val files: List<DiffFile>) : DiffUiState
}

sealed interface FileContentUiState {
    data object Loading : FileContentUiState
    data class Failed(val message: String) : FileContentUiState
    data object Empty : FileContentUiState

    /** Undecodable or heuristically binary (web `isBinaryContent`). */
    data object Binary : FileContentUiState

    // Identity distinguishes snapshots without comparing or hashing megabytes on the UI thread.
    class Text(
        val text: String,
        /** Lowercased extension, fed to the `CodeBlock` highlighter. */
        val language: String?,
        val isMarkdown: Boolean,
    ) : FileContentUiState {
        val preferReader = text.length > 128 * 1024 || exceedsLineBudget(text)

        private fun exceedsLineBudget(text: String): Boolean {
            var lines = 1
            var start = 0
            for (i in text.indices) {
                if (text[i] == '\r' || text[i] == '\n') {
                    if (text[i] != '\n' || i == 0 || text[i - 1] != '\r') lines++
                    if (lines > 2_000) return true
                    start = i + 1
                } else if (i - start >= 8_192) {
                    return true
                }
            }
            return false
        }
    }

    /** Raw image bytes for `BitmapFactory` (identity equality is fine here). */
    class Image(val bytes: ByteArray, val mimeType: String) : FileContentUiState
}

data class FileViewerUiState(
    val path: String,
    val fileName: String,
    val mode: ViewerMode,
    /** Which diff side is showing (the staged/unstaged toggle). */
    val staged: Boolean,
    val diff: DiffUiState = DiffUiState.Loading,
    val content: FileContentUiState = FileContentUiState.Loading,
    /** Markdown files: render preview instead of source (web default: preview). */
    val markdownPreview: Boolean = true,
    val sizeBytes: Long? = null,
    val modifiedAt: Long? = null,
    /** One-based source location from a chat citation. */
    val focusLine: Int? = null,
    /** Decoded file bytes (≤10 MiB) available for on-demand save via ACTION_CREATE_DOCUMENT (FR-5.2, RL-6). */
    val rawBytes: ByteArray? = null,
) {
    val canSave: Boolean
        get() = rawBytes != null && rawBytes.size <= MAX_SAVE_BYTES &&
            (sizeBytes == null || sizeBytes <= MAX_SAVE_BYTES)
}

/**
 * One file, two modes (web `file.tsx`): **diff** — `git-diff-file` stdout
 * through `UnifiedDiffParser` into `DiffView`, with a staged/unstaged toggle —
 * and **full** — `file` read, base64-decoded into highlighted text, markdown
 * preview, or an image. Both loads run in parallel; like the web page, the
 * viewer auto-falls to full mode when the diff is empty/failed or the file is
 * an image, until the user picks a mode explicitly.
 */
class FileViewerViewModel(
    private val sessionId: String,
    private val path: String,
    private val initialStaged: Boolean?,
    initialMode: ViewerMode?,
    focusLine: Int?,
    private val gateway: FilesGateway,
    private val scope: CoroutineScope,
    private val strings: FileViewerStrings = FileViewerStrings(),
    private val cacheContext: Context? = null,
    private val cacheHubUrl: String? = null,
    private val cacheDirOverride: File? = null,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val computeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val originalPath: String? = null,
) {
    private val stateFlow = MutableStateFlow(
        FileViewerUiState(
            path = path,
            fileName = path.substringAfterLast('/').ifEmpty { path },
            mode = initialMode ?: if (focusLine != null) ViewerMode.FILE else ViewerMode.DIFF,
            staged = initialStaged ?: false,
            focusLine = focusLine,
        ),
    )
    val state: StateFlow<FileViewerUiState> = stateFlow.asStateFlow()

    /** Explicit mode choice (initial `mode` arg or a chip tap) disables auto-fallback. */
    private var modeChosen = initialMode != null || originalPath != null
    private var previewChoice: Boolean? = null
    private var started = false
    private var diffJob: Job? = null
    private var contentJob: Job? = null
    private var pendingSave: ByteArray? = null

    /** The picker can outlive both a cache refresh and an Activity recreation. */
    @Synchronized
    internal fun beginSave(displayed: FileViewerUiState): Boolean {
        if (pendingSave != null || !displayed.canSave || displayed.rawBytes !== state.value.rawBytes) return false
        pendingSave = displayed.rawBytes
        return true
    }

    @Synchronized
    internal fun takeSaveBytes(): ByteArray? = pendingSave.also { pendingSave = null }

    private fun fileCacheKey(): String? = cacheHubUrl?.let { hub ->
        FilePreviewCache.buildKey(hub, sessionId, path, mode = "file", staged = null)
    }

    fun start() {
        if (started) return
        started = true
        loadDiff(forceRefresh = false)
        loadContent(forceRefresh = false)
    }

    fun refresh() {
        loadDiff(forceRefresh = true)
        loadContent(forceRefresh = true)
    }

    @Synchronized
    fun setMode(mode: ViewerMode) {
        modeChosen = true
        stateFlow.update { it.copy(mode = mode) }
    }

    /** Staged/unstaged toggle: reloads the diff for the other side. */
    @Synchronized
    fun setStaged(staged: Boolean) {
        if (stateFlow.value.staged == staged) return
        if (stateFlow.value.mode == ViewerMode.DIFF) modeChosen = true
        stateFlow.update { it.copy(staged = staged, diff = DiffUiState.Loading) }
        loadDiff(forceRefresh = false)
    }

    @Synchronized
    fun setMarkdownPreview(preview: Boolean) {
        previewChoice = preview
        stateFlow.update { it.copy(markdownPreview = preview) }
    }

    // ---------------------------------------------------------------- diff --

    @Synchronized
    private fun loadDiff(forceRefresh: Boolean = false) {
        diffJob?.cancel()
        val staged = stateFlow.value.staged
        val source = originalPath.takeIf { initialStaged == staged }
        val cacheKey = cacheHubUrl?.let { FilePreviewCache.diffKey(it, sessionId, path, staged, source) }
        diffJob = scope.launch {
            fun publish(diff: DiffUiState) = synchronized(this@FileViewerViewModel) {
                ensureActive()
                stateFlow.update { it.copy(diff = diff) }
                autoSelectMode()
            }
            val cachedDiffStdout = if (!forceRefresh && cacheKey != null) {
                withContext(ioDispatcher) { FilePreviewCache.get(cacheContext, cacheKey, cacheDirOverride)?.content }
            } else {
                null
            }
            val hadCache = cachedDiffStdout != null
            if (cachedDiffStdout != null) {
                val cachedState = withContext(computeDispatcher) {
                    if (cachedDiffStdout.isEmpty()) DiffUiState.Empty
                    else UnifiedDiffParser.parse(cachedDiffStdout).let { if (it.isEmpty()) DiffUiState.Empty else DiffUiState.Ready(it) }
                }
                publish(cachedState)
            } else {
                publish(DiffUiState.Loading)
            }
            val diff = try {
                val response = gateway.gitDiffFile(sessionId, path, staged, source)
                ensureActive()
                when {
                    !response.success ->
                        if (source != null) DiffUiState.Failed(RENAME_CHANGED)
                        else if (hadCache) return@launch
                        else DiffUiState.Failed(fileFailureMessage(strings.loadDiffFailed, response.error ?: response.stderr))
                    source != null && response.stdout.isNullOrEmpty() -> DiffUiState.Failed(RENAME_CHANGED)
                    response.stdout.isNullOrEmpty() -> {
                        if (cacheKey != null) withContext(ioDispatcher) { FilePreviewCache.put(cacheContext, cacheKey, "", cacheDirOverride) }
                        DiffUiState.Empty
                    }
                    else -> {
                        val stdout = response.stdout.orEmpty()
                        val files = withContext(computeDispatcher) { UnifiedDiffParser.parse(stdout) }
                        if (!files.matchesRename(path, source)) {
                            DiffUiState.Failed(RENAME_CHANGED)
                        } else {
                            if (cacheKey != null) withContext(ioDispatcher) {
                                FilePreviewCache.put(cacheContext, cacheKey, stdout, cacheDirOverride)
                            }
                            if (files.isEmpty()) DiffUiState.Empty else DiffUiState.Ready(files)
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (hadCache) return@launch
                DiffUiState.Failed(fileFailureMessage(strings.loadDiffFailed, cause = e))
            }
            publish(diff)
        }
    }

    // ------------------------------------------------------------- content --

    @Synchronized
    private fun loadContent(forceRefresh: Boolean = false) {
        contentJob?.cancel()
        val cacheKey = fileCacheKey()
        contentJob = scope.launch {
            fun publish(decoded: DecodedContent) = synchronized(this@FileViewerViewModel) {
                ensureActive()
                val text = decoded.state as? FileContentUiState.Text
                stateFlow.update {
                    it.copy(
                        content = decoded.state,
                        sizeBytes = decoded.size,
                        modifiedAt = decoded.modified,
                        rawBytes = decoded.rawBytes,
                        markdownPreview = previewChoice ?: (text?.preferReader != true),
                    )
                }
                autoSelectMode()
            }
            val cachedResponse = if (!forceRefresh && cacheKey != null) {
                withContext(ioDispatcher) { FilePreviewCache.getFileResponse(cacheContext, cacheKey, cacheDirOverride) }
            } else {
                null
            }
            val hadCache = cachedResponse != null
            if (cachedResponse != null) {
                publish(withContext(computeDispatcher) { decodeContent(cachedResponse) })
            }
            val response = try {
                gateway.readFile(sessionId, path)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (hadCache) return@launch
                val (message, size) = formatReadApiError(e)
                publish(DecodedContent(FileContentUiState.Failed(message), size, null))
                return@launch
            } catch (e: Exception) {
                if (hadCache) return@launch
                val message = fileFailureMessage(strings.readFileFailed, cause = e)
                publish(DecodedContent(FileContentUiState.Failed(message), null, null))
                return@launch
            }
            ensureActive()
            if (response.success && cacheKey != null) {
                withContext(ioDispatcher) { FilePreviewCache.putFileResponse(cacheContext, cacheKey, response, cacheDirOverride) }
            }
            val unchanged = cachedResponse != null &&
                response.success &&
                response.modified != null &&
                response.modified == cachedResponse.modified &&
                response.size == cachedResponse.size &&
                response.content == cachedResponse.content
            if (!unchanged) {
                publish(withContext(computeDispatcher) { decodeContent(response) })
            }
        }
    }

    private fun formatReadApiError(error: ApiError): Pair<String, Long?> {
        if (error.code == "outside_workspace" || error.status == 403) return OUTSIDE_WORKSPACE to null
        if (error.status != 413 && error.code != "file_too_large") {
            return fileFailureMessage(strings.readFileFailed, cause = error) to null
        }
        val size = error.body?.takeIf { it.length <= 4096 && it.count { ch -> ch == '[' || ch == '{' } <= 16 }?.let { body ->
            runCatching { Json.parseToJsonElement(body).objOrNull?.get("size")?.jsonPrimitive?.longOrNull }
                .getOrNull()?.takeIf { it >= 0L }
        }
        return fileSizeWarning(size) to size
    }

    private fun fileSizeWarning(size: Long?): String {
        val label = size?.let { String.format(java.util.Locale.US, "%.1f MiB", it / (1024.0 * 1024.0)) }
        val prefix = if (label == null) "文件" else "文件大小约 $label，"
        return "${prefix}超过手机端 10 MiB 轻量传输上限，已拦截以节省流量与内存。"
    }

    private class DecodedContent(
        val state: FileContentUiState,
        val size: Long?,
        val modified: Long?,
        val rawBytes: ByteArray? = null,
    )

    private fun decodeContent(response: FileReadResponse): DecodedContent {
        if (!response.success) {
            val message = when {
                response.code == "outside_workspace" -> OUTSIDE_WORKSPACE
                response.code == "file_too_large" || response.error?.take(512)?.contains("too large", ignoreCase = true) == true ->
                    fileSizeWarning(response.size)
                else -> fileFailureMessage(strings.readFileFailed, response.error)
            }
            return DecodedContent(
                FileContentUiState.Failed(message),
                response.size,
                response.modified,
                rawBytes = null,
            )
        }
        val base64 = response.content
        if (base64.isNullOrEmpty()) {
            return DecodedContent(FileContentUiState.Empty, response.size, response.modified, rawBytes = ByteArray(0))
        }

        val bytes = try {
            Base64.getMimeDecoder().decode(base64)
        } catch (_: IllegalArgumentException) {
            // Undecodable payload — treat like the web's failed decode: binary.
            return DecodedContent(FileContentUiState.Binary, response.size, response.modified, rawBytes = null)
        }

        val mime = imageMimeType(path)
        if (mime != null) {
            return DecodedContent(FileContentUiState.Image(bytes, mime), response.size ?: bytes.size.toLong(), response.modified, rawBytes = bytes)
        }

        val text = String(bytes, Charsets.UTF_8)
        if (isBinaryContent(text)) {
            return DecodedContent(FileContentUiState.Binary, response.size ?: bytes.size.toLong(), response.modified, rawBytes = bytes)
        }
        if (text.isEmpty()) {
            return DecodedContent(FileContentUiState.Empty, response.size ?: 0L, response.modified, rawBytes = bytes)
        }
        return DecodedContent(
            FileContentUiState.Text(
                text = text,
                language = fileExtension(path),
                isMarkdown = isMarkdownFile(path),
            ),
            response.size ?: bytes.size.toLong(),
            response.modified,
            rawBytes = bytes,
        )
    }

    // ---------------------------------------------------------------- mode --

    /**
     * Web `file.tsx` effect: images always open full; an empty or failed diff
     * falls back to full. Skipped once the user (or the route) chose a mode.
     */
    private fun autoSelectMode() {
        if (modeChosen) {
            // Images have no text diff worth showing even when explicitly
            // requested via mode=diff from a stale link.
            return
        }
        val current = stateFlow.value
        val shouldShowFile = current.content is FileContentUiState.Image ||
            current.diff is DiffUiState.Empty ||
            current.diff is DiffUiState.Failed
        if (shouldShowFile && current.mode == ViewerMode.DIFF) {
            stateFlow.update { it.copy(mode = ViewerMode.FILE) }
        }
    }

    companion object {
        /** Web `IMAGE_MIME_BY_EXTENSION` (`file.tsx`). */
        private val IMAGE_MIME_BY_EXTENSION = mapOf(
            "apng" to "image/apng",
            "avif" to "image/avif",
            "bmp" to "image/bmp",
            "gif" to "image/gif",
            "ico" to "image/x-icon",
            "jpeg" to "image/jpeg",
            "jpg" to "image/jpeg",
            "png" to "image/png",
            "svg" to "image/svg+xml",
            "tif" to "image/tiff",
            "tiff" to "image/tiff",
            "webp" to "image/webp",
        )

        fun fileExtension(path: String): String? {
            val parts = path.split(".")
            if (parts.size <= 1) return null
            return parts.last().lowercase().ifEmpty { null }
        }

        fun imageMimeType(path: String): String? =
            fileExtension(path)?.let { IMAGE_MIME_BY_EXTENSION[it] }

        /** Web `isMarkdownFile` (`file-markdown-preview.ts`): md / mdx only. */
        fun isMarkdownFile(path: String): Boolean {
            val ext = fileExtension(path)
            return ext == "md" || ext == "mdx"
        }

        /** Web `isBinaryContent`: NUL, or > 10% control chars (excluding \t \n \r). */
        fun isBinaryContent(content: String): Boolean {
            if (content.isEmpty()) return false
            if ('\u0000' in content) return true
            val nonPrintable = content.count { it.code < 32 && it.code != 9 && it.code != 10 && it.code != 13 }
            return nonPrintable.toDouble() / content.length > 0.1
        }
    }
}
