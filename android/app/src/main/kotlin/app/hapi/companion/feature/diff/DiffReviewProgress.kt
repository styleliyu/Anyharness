package app.hapi.companion.feature.diff

import androidx.compose.runtime.mutableStateMapOf
import app.hapi.companion.feature.files.RENAME_CHANGED
import app.hapi.companion.feature.files.matchesRename
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.DiffLineKind
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.UnifiedDiffParser
import java.security.MessageDigest
import java.util.Base64

internal data class SessionFileDiff(
    val diffs: List<DiffFile>?,
    val error: String?,
    val fingerprint: String? = null,
    val estimatedBytes: Long = 0L,
)

/** Called on the parser dispatcher. Include index, modes and paths, even when the displayed lines match. */
internal fun parseLiveDiff(path: String, originalPath: String?, raw: String): SessionFileDiff {
    val files = UnifiedDiffParser.parse(raw)
    if (!files.matchesRename(path, originalPath)) return SessionFileDiff(null, RENAME_CHANGED)
    val file = files.singleOrNull()
    val reviewable = file != null && file.displayPath == path && !file.isBinary &&
        (originalPath != null || file.oldPath == null || file.oldPath == path) &&
        file.hasReviewableChanges(originalPath != null)
    val bytes = raw.length * 2L + files.sumOf { diff -> diff.hunks.sumOf { 128L + it.lines.size * 128L } }
    return SessionFileDiff(files, null, if (reviewable) patchFingerprint(raw) else null, bytes)
}

private fun DiffFile.hasReviewableChanges(renamed: Boolean): Boolean {
    if (hunks.isEmpty()) {
        if (renamed) return similarity == 100
        return oldMode != null && newMode != null && oldMode != newMode
    }
    // The renderer tolerates incomplete hunks. They cannot establish a complete review.
    return hunks.all { hunk ->
        var oldLines = 0
        var newLines = 0
        var changed = false
        for (line in hunk.lines) {
            if (line.kind != DiffLineKind.ADD) oldLines++
            if (line.kind != DiffLineKind.REMOVE) newLines++
            if (line.kind != DiffLineKind.CONTEXT) changed = true
        }
        changed && oldLines == hunk.oldCount && newLines == hunk.newCount
    }
}

private fun patchFingerprint(raw: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
    // Feed UTF-16 code units in bounded chunks instead of allocating a second full patch.
    val buffer = ByteArray(minOf(4096, raw.length) * 2)
    var size = 0
    for (char in raw) {
        buffer[size++] = (char.code ushr 8).toByte()
        buffer[size++] = char.code.toByte()
        if (size == buffer.size) {
            digest.update(buffer)
            size = 0
        }
    }
    digest.update(buffer, 0, size)
    return Base64.getEncoder().encodeToString(digest.digest())
}

/** Only visible cards own a read. The check list keeps the file side and a digest, never the patch. */
internal class DiffReviewProgress {
    private val checked = mutableStateMapOf<GitFileStatus, String>()
    private val active = mutableMapOf<GitFileStatus, Read>()

    val reviewed: Set<GitFileStatus> get() = checked.toMap().keys

    inner class Read(private val file: GitFileStatus) {
        private var signature: String? = null
        private var settled = false

        fun attach() { active[file] = this }

        fun detach() {
            if (active[file] === this) active.remove(file)
        }

        fun accept(fingerprint: String?): Boolean {
            if (active[file] !== this || settled) return false
            settled = true
            signature = fingerprint
            val previous = checked[file]
            if (previous != null && previous != fingerprint) checked.remove(file)
            return true
        }

        fun setReviewed(value: Boolean): Boolean {
            val fingerprint = signature ?: return false
            if (active[file] !== this) return false
            if (value) checked[file] = fingerprint else checked.remove(file)
            return true
        }
    }
}

/** Small parsed previews avoid repeated RPCs when scrolling back. Visible rows own their own reference. */
internal class RecentDiffPreviews(
    private val maxEntries: Int = 8,
    private val byteBudget: Long = 2L * 1024 * 1024,
) {
    private val recent = LinkedHashMap<GitFileStatus, SessionFileDiff>(maxEntries, 0.75f, true)
    private var bytes = 0L

    operator fun get(file: GitFileStatus): SessionFileDiff? = recent[file]

    fun remove(file: GitFileStatus) {
        bytes -= recent.remove(file)?.estimatedBytes ?: 0L
    }

    fun put(file: GitFileStatus, result: SessionFileDiff) {
        remove(file)
        if (result.error != null || result.estimatedBytes > byteBudget) return
        bytes += result.estimatedBytes
        recent[file] = result
        val iterator = recent.values.iterator()
        while (recent.size > maxEntries || bytes > byteBudget) {
            bytes -= iterator.next().estimatedBytes
            iterator.remove()
        }
    }
}

/** Walk the panel order once, wrapping at the bottom without selecting the current file again. */
internal fun nextPendingIndex(files: List<GitFileStatus>, reviewed: Set<GitFileStatus>, current: Int): Int? {
    if (current !in files.indices) return null
    for (offset in 1 until files.size) {
        val index = (current + offset) % files.size
        if (files[index] !in reviewed) return index
    }
    return null
}
