package app.hapi.companion.feature.diff

import androidx.compose.runtime.mutableStateMapOf
import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.ui.components.CLIPBOARD_TEXT_LIMIT
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.protocol.git.GitFileStatus
import java.util.UUID

internal fun DiffAnnotationAnchor.reviewDraft(
    staged: Boolean,
    snapshotId: String,
    sourceFingerprint: String? = null,
): DiffReviewComment =
    DiffReviewComment(
        id = UUID.randomUUID().toString(),
        path = path,
        startLine = startLine,
        endLine = endLine,
        snippet = snippet.takeIf { it.length <= 8_192 }.orEmpty(),
        comment = "",
        staged = staged,
        snapshotId = snapshotId,
        sourceFingerprint = sourceFingerprint,
    )

internal fun DiffReviewComment.checkSource(
    file: GitFileStatus,
    currentSnapshot: String,
    fingerprint: String?,
): DiffReviewComment {
    if (staged != file.isStaged || path != file.fullPath || snapshotId != currentSnapshot) return this
    val unverified = fingerprint == null || sourceFingerprint != fingerprint
    return if (unverified == sourceUnverified) this else copy(sourceUnverified = unverified)
}

/** Deleted lines use old-side coordinates. A staged blob can differ from the working file. */
internal fun DiffReviewComment.currentFileLine(currentSnapshot: String): Int? {
    if (staged || needsRecheck(currentSnapshot) || startLine < 1 || snippet.isEmpty()) return null
    return startLine.takeIf { snippet.lineSequence().all { it.startsWith('+') || it.startsWith(' ') } }
}

internal fun reviewInsertWarning(items: List<DiffReviewComment>, snapshotId: String): String? {
    val old = items.count { it.needsRecheck(snapshotId) }
    val repeat = items.count { it.inserted }
    if (old == 0 && repeat == 0) return null
    return buildString {
        if (old > 0) append("其中 $old 条取自上次查看的改动，行号或内容可能已变化。")
        if (repeat > 0) append("其中 $repeat 条已插入过，请检查是否重复。")
        append("插入后请在聊天中核对。")
    }
}

/** Owned by one HubGraph. Only the UI thread modifies these in-memory lists. */
internal class DiffReviewDrafts {
    private val windows = mutableStateMapOf<FileWorkspace, List<DiffReviewComment>>()

    fun comments(window: FileWorkspace): List<DiffReviewComment> = windows[window].orEmpty()

    fun checkSource(window: FileWorkspace, file: GitFileStatus, snapshotId: String, fingerprint: String?) {
        val current = windows[window] ?: return
        val updated = current.map { it.checkSource(file, snapshotId, fingerprint) }
        if (current != updated) windows[window] = updated
    }

    fun add(
        window: FileWorkspace,
        item: DiffReviewComment,
        insert: ((String) -> Boolean)? = null,
    ): String? {
        val current = comments(window)
        if (current.any { it.id == item.id }) return CHANGED
        if (current.size >= WINDOW_LIMIT) return "这个窗口最多保留 $WINDOW_LIMIT 条批注，请先移除部分批注。"
        if (windows.values.sumOf { it.size } >= TOTAL_LIMIT) {
            return "这台电脑最多暂存 $TOTAL_LIMIT 条批注，请先在其他窗口移除部分批注。"
        }
        val next = current + item.copy(inserted = insert != null)
        validate(next, item)?.let { return it }
        if (insert != null && !insert(DiffReviewFormatter.formatSingle(item))) return INSERT_FAILED
        windows[window] = next
        return null
    }

    fun edit(window: FileWorkspace, original: DiffReviewComment, text: String): String? {
        val current = comments(window)
        val latest = current.firstOrNull { it.id == original.id } ?: return CHANGED
        // An asynchronous patch check can finish while the editor is open. Keep its latest result.
        if (latest != original.copy(sourceUnverified = latest.sourceUnverified)) return CHANGED
        val note = text.trim()
        val updated = latest.copy(comment = note, inserted = latest.inserted && latest.comment == note)
        val next = current.map { if (it.id == original.id) updated else it }
        validate(next, updated)?.let { return it }
        windows[window] = next
        return null
    }

    fun remove(window: FileWorkspace, items: List<DiffReviewComment>): String? {
        val current = comments(window)
        if (items.isEmpty() || !current.containsAll(items)) return CHANGED
        val next = current - items.toSet()
        if (next.isEmpty()) windows.remove(window) else windows[window] = next
        return null
    }

    fun insert(
        window: FileWorkspace,
        items: List<DiffReviewComment>,
        onInsert: (String) -> Boolean,
    ): String? {
        val current = comments(window)
        if (items.isEmpty() || !current.containsAll(items)) return CHANGED
        if (!onInsert(DiffReviewFormatter.formatBatch(items))) return INSERT_FAILED
        windows[window] = current.map { if (it in items) it.copy(inserted = true) else it }
        return null
    }

    private fun validate(next: List<DiffReviewComment>, item: DiffReviewComment): String? = when {
        item.comment.isBlank() -> "请填写批注。"
        item.comment.length > NOTE_LIMIT -> "每条批注最多 $NOTE_LIMIT 个字符。"
        DiffReviewFormatter.formatBatch(next).length > CLIPBOARD_TEXT_LIMIT -> "清单内容过长，请缩短批注或移除部分条目。"
        else -> null
    }

    companion object {
        const val WINDOW_LIMIT = 32
        const val TOTAL_LIMIT = 128
        const val NOTE_LIMIT = 4_000
        private const val CHANGED = "清单已变化，请重新核对。"
        private const val INSERT_FAILED = "暂时无法插入，请核对当前窗口和聊天草稿后重试。"
    }
}
