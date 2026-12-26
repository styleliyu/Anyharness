package app.hapi.companion.feature.diff

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.files.RENAME_CHANGED
import app.hapi.companion.feature.files.matchesRename
import app.hapi.companion.ui.components.DiffAnnotationAnchor
import app.hapi.companion.ui.components.DiffView
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.DiffGapExpander
import app.hapi.protocol.git.DiffLineKind
import app.hapi.protocol.git.GitFileChange
import app.hapi.protocol.git.GitFileStatus

internal sealed interface DiffSection {
    data class Notice(val text: String) : DiffSection
    data class Patch(val diff: DiffFile) : DiffSection
}

internal fun reviewSections(file: GitFileStatus, diffs: List<DiffFile>): List<DiffSection> {
    val original = file.renameSource
    if (diffs.isEmpty()) {
        return listOf(DiffSection.Notice(when {
            original != null -> "没有可用的重命名差异，暂时无法确认内容变化。"
            file.status == GitFileChange.UNTRACKED -> "未跟踪文件没有可对比的版本。点「查看」可读当前文件。"
            else -> "当前没有可显示的文本改动。"
        }))
    }
    if (!diffs.matchesRename(file.fullPath, original)) return listOf(DiffSection.Notice(RENAME_CHANGED))
    return buildList {
        for (diff in diffs) {
            val modeChanged = diff.oldMode != null && diff.newMode != null && diff.oldMode != diff.newMode
            if (modeChanged) add(DiffSection.Notice("文件模式 ${diff.oldMode} → ${diff.newMode}"))
            when {
                diff.isBinary -> add(DiffSection.Notice("二进制文件有改动，无法逐行审阅。"))
                diff.hunks.any { hunk -> hunk.lines.any { it.kind != DiffLineKind.CONTEXT } } ->
                    add(DiffSection.Patch(diff))
                original != null && diff.similarity == 100 && diff.hunks.isEmpty() ->
                    add(DiffSection.Notice("内容未变"))
                original != null || diff.hunks.isNotEmpty() ->
                    add(DiffSection.Notice("缺少可核对的改动行，请刷新改动。"))
                !modeChanged -> add(DiffSection.Notice("当前没有可显示的文本改动。"))
            }
        }
    }
}

@Composable
internal fun DiffFileDetails(
    file: GitFileStatus,
    diffs: List<DiffFile>,
    error: String?,
    mixed: Boolean,
    softWrap: Boolean,
    onRetry: () -> Unit,
    onReadLines: suspend () -> List<String>?,
    onAnnotate: ((DiffAnnotationAnchor) -> Unit)?,
) {
    file.renameSource?.let { source ->
        RenamePath("重命名前", source)
        RenamePath("重命名后", file.fullPath)
    }
    if (error != null) {
        Text(
            text = when {
                diffs.isNotEmpty() -> "暂时无法更新，以下是上次缓存的改动。当前仅供查看。"
                error == RENAME_CHANGED -> RENAME_CHANGED
                file.renameSource != null -> "重命名差异暂不可用，请刷新改动后重试。"
                else -> error.ifBlank { "暂时无法读取文件改动。" }
            },
            color = MaterialTheme.colorScheme.error,
            style = MaterialTheme.typography.bodySmall,
        )
        TextButton(onClick = onRetry) { Text("重试") }
        if (diffs.isEmpty()) return
    }
    // The file endpoint reads working-tree contents, which can differ from a staged blob.
    if (mixed && diffs.isNotEmpty()) {
        Text("此文件还有未暂存的改动，这里只显示已暂存的差异。", style = MaterialTheme.typography.bodySmall)
    }
    val sections = remember(file, diffs) { reviewSections(file, diffs) }
    for (section in sections) {
        when (section) {
            is DiffSection.Notice -> Text(
                section.text, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            is DiffSection.Patch -> {
                val review = onAnnotate.takeIf { error == null && section.diff.displayPath == file.fullPath }
                if (review != null) {
                    Text(
                        "点代码行添加批注", style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                DiffView(
                    file = section.diff,
                    compact = false,
                    showHeader = false,
                    softWrap = softWrap,
                    modifier = Modifier.fillMaxWidth(),
                    onExpandGap = if (mixed || error != null) null else { gap ->
                        onReadLines()?.let { DiffGapExpander.expandGap(it, gap) }
                    },
                    onAnnotateSelection = if (review == null) null else { anchor ->
                        if (anchor.snippet.isNotBlank() && anchor.path == file.fullPath) review(anchor)
                    },
                )
            }
        }
    }
}

@Composable
private fun RenamePath(label: String, path: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(path, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
    }
}
