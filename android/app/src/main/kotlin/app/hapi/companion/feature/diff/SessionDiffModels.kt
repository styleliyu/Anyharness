package app.hapi.companion.feature.diff

import android.content.Context
import android.util.Base64
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolGroupBlock
import app.hapi.protocol.chat.UserTextBlock
import app.hapi.protocol.chat.VisibleChatBlock
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.GitFileStatus
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.protocol.git.GitStatusParser
import app.hapi.protocol.git.UnifiedDiffParser
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

enum class DiffScope {
    LAST_TURN,
    UNCOMMITTED,
}

data class SessionDiffSnapshot(
    val status: GitStatusFiles? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

/** One inline review comment attached to a line or line range in a diff file. */
data class DiffReviewComment(
    val id: String,
    val path: String,
    val startLine: Int,
    val endLine: Int,
    val snippet: String,
    val comment: String,
)

/**
 * Cross-agent `LAST_TURN` file path collector (`DESIGN#arch-stage1` §3.1):
 * 1. Native turn diff (`CodexDiff` `unified_diff`);
 * 2. File-modifying tool calls in the latest turn (`Edit`, `MultiEdit`, `Write`, `CodexPatch`,
 *    `replace_file_content`, `multi_replace_file_content`, `write_to_file`, etc.);
 * 3. Fallback to all uncommitted git status paths when the last turn has no extractable paths.
 */
object DiffScopeCollector {
    private val FILE_MUTATING_TOOLS = setOf(
        "edit", "multiedit", "write", "codexpatch", "codexdiff",
        "replace_file_content", "multi_replace_file_content", "write_to_file",
        "patch", "apply_patch", "file_edit", "str_replace", "notebook_edit",
    )

    fun collectLastTurnPaths(
        blocks: List<VisibleChatBlock>,
        basePath: String?,
        uncommitted: GitStatusFiles?,
    ): Set<String> {
        val lastUserIdx = blocks.indexOfLast { it is UserTextBlock }
        val turnBlocks = if (lastUserIdx >= 0) blocks.subList(lastUserIdx + 1, blocks.size) else blocks
        val toolCalls = buildList {
            for (block in turnBlocks) {
                when (block) {
                    is ToolCallBlock -> add(block)
                    is ToolGroupBlock -> addAll(block.tools)
                    else -> Unit
                }
            }
        }

        // Priority 1: native turn diff (`CodexDiff`)
        val nativeDiffPaths = linkedSetOf<String>()
        for (call in toolCalls) {
            if (call.tool.name.equals("CodexDiff", ignoreCase = true)) {
                val input = call.tool.input as? JsonObject ?: continue
                val unified = (input["unified_diff"] as? JsonPrimitive)?.content ?: continue
                for (file in UnifiedDiffParser.parse(unified)) {
                    normalizeRelativePath(file.displayPath, basePath)?.let(nativeDiffPaths::add)
                }
            }
        }
        if (nativeDiffPaths.isNotEmpty()) return nativeDiffPaths

        // Priority 2: file-modifying tool calls in the latest turn
        val toolPaths = linkedSetOf<String>()
        for (call in toolCalls) {
            val normalizedTool = call.tool.name.lowercase()
            if (normalizedTool !in FILE_MUTATING_TOOLS) continue
            val input = call.tool.input as? JsonObject ?: continue
            if (normalizedTool == "codexpatch") {
                val changes = input["changes"] as? JsonObject
                changes?.keys?.forEach { key ->
                    normalizeRelativePath(key, basePath)?.let(toolPaths::add)
                }
                continue
            }
            val rawPath = listOf("file_path", "path", "TargetFile", "target_file", "AbsolutePath", "file")
                .firstNotNullOfOrNull { key -> (input[key] as? JsonPrimitive)?.takeIf { it.isString }?.content }
            if (rawPath != null) {
                normalizeRelativePath(rawPath, basePath)?.let(toolPaths::add)
            }
        }
        if (toolPaths.isNotEmpty()) return toolPaths

        // Priority 3: fallback to uncommitted workspace files
        val fallback = linkedSetOf<String>()
        if (uncommitted != null) {
            (uncommitted.unstagedFiles + uncommitted.stagedFiles).forEach { file ->
                normalizeRelativePath(file.fullPath, basePath)?.let(fallback::add)
            }
        }
        return fallback
    }

    fun filterFilesForScope(
        allFiles: List<GitFileStatus>,
        scope: DiffScope,
        lastTurnPaths: Set<String>,
        basePath: String?,
    ): List<GitFileStatus> {
        if (scope == DiffScope.UNCOMMITTED || lastTurnPaths.isEmpty()) return allFiles
        val filtered = allFiles.filter { file ->
            val norm = normalizeRelativePath(file.fullPath, basePath) ?: file.fullPath
            norm in lastTurnPaths || lastTurnPaths.any { it.endsWith("/$norm") || norm.endsWith("/$it") }
        }
        return filtered.ifEmpty { allFiles }
    }

    internal fun normalizeRelativePath(raw: String, basePath: String?): String? {
        val cleaned = raw.trim().replace('\\', '/')
        if (cleaned.isEmpty()) return null
        val normBase = basePath?.trim()?.replace('\\', '/')?.trimEnd('/')
        val rel = if (!normBase.isNullOrEmpty() && cleaned.startsWith("$normBase/", ignoreCase = true)) {
            cleaned.substring(normBase.length + 1)
        } else {
            cleaned
        }
        return rel.removePrefix("./").removePrefix("a/").removePrefix("b/").trimStart('/').takeIf { it.isNotEmpty() }
    }
}

/** Formats single or multi-file diff review comments into structured Markdown for the Agent. */
object DiffReviewFormatter {
    fun formatSingle(item: DiffReviewComment): String = buildString {
        val lineRef = if (item.startLine == item.endLine) "L${item.startLine}" else "L${item.startLine}-L${item.endLine}"
        append("请修改 `${item.path}:$lineRef`：\n")
        if (item.snippet.isNotBlank()) {
            append("```diff\n")
            append(item.snippet.trimEnd())
            append("\n```\n")
        }
        append("意见：").append(item.comment.trim())
    }

    fun formatBatch(items: List<DiffReviewComment>): String {
        if (items.isEmpty()) return ""
        if (items.size == 1) return formatSingle(items.first())
        return buildString {
            append("请按以下 ${items.size} 条代码审查意见统一修改：\n\n")
            items.forEachIndexed { idx, item ->
                val lineRef = if (item.startLine == item.endLine) "L${item.startLine}" else "L${item.startLine}-L${item.endLine}"
                append("${idx + 1}. `${item.path}:$lineRef`\n")
                if (item.snippet.isNotBlank()) {
                    append("```diff\n")
                    append(item.snippet.trimEnd())
                    append("\n```\n")
                }
                append("   意见：").append(item.comment.trim()).append("\n\n")
            }
        }.trimEnd()
    }
}

/**
 * Loads git status + numstat counts once on demand via the unified [FilesGateway] seam
 * (shared with `feature/files/`, zero direct `HapiApi` coupling).
 */
internal suspend fun fetchSessionGitChanges(
    gateway: FilesGateway,
    sessionId: String,
): Pair<GitStatusFiles?, String?> {
    val statusResult = try {
        gateway.gitStatus(sessionId)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        return null to (failure.message ?: "无法读取 Git 状态")
    }
    if (!statusResult.success) {
        return null to (statusResult.error ?: statusResult.stderr ?: "当前目录不是 Git 仓库")
    }
    val (unstaged, staged) = coroutineScope {
        val u = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = false) }.getOrNull() }
        val s = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = true) }.getOrNull() }
        u.await() to s.await()
    }
    val parsed = GitStatusParser.buildGitStatusFiles(
        statusOutput = statusResult.stdout.orEmpty(),
        unstagedDiffOutput = if (unstaged?.success == true) unstaged.stdout.orEmpty() else "",
        stagedDiffOutput = if (staged?.success == true) staged.stdout.orEmpty() else "",
    )
    return parsed to null
}

/** Convenience entry for UI callers holding [HubGraph]. */
internal suspend fun fetchSessionGitChanges(
    hub: HubGraph,
    sessionId: String,
): Pair<GitStatusFiles?, String?> = fetchSessionGitChanges(ApiFilesGateway(hub.session.api), sessionId)

/**
 * Loads and parses a single file's unified diff via [FilesGateway], reusing the shared
 * [FilePreviewCache] (same cache key as [app.hapi.companion.feature.files.FileViewerViewModel])
 * so switching between `[改动]` and full-file Diff view avoids redundant Hub/CLI RPCs.
 */
internal suspend fun fetchSessionFileDiff(
    gateway: FilesGateway,
    hubUrl: String,
    sessionId: String,
    path: String,
    staged: Boolean,
    cacheContext: Context? = null,
    forceRefresh: Boolean = false,
    cacheDirOverride: File? = null,
): Pair<List<DiffFile>?, String?> {
    val cacheKey = FilePreviewCache.buildKey(hubUrl, sessionId, path, mode = "diff", staged = staged)
    if (!forceRefresh) {
        val cached = FilePreviewCache.get(cacheContext, cacheKey, overrideDir = cacheDirOverride)?.content
        if (cached != null) {
            return UnifiedDiffParser.parse(cached) to null
        }
    }
    val response = try {
        gateway.gitDiffFile(sessionId, path, staged)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        return null to (failure.message ?: "无法读取文件改动")
    }
    if (!response.success) {
        return null to (response.error ?: response.stderr ?: "无法读取文件改动")
    }
    val rawDiff = response.stdout.orEmpty()
    FilePreviewCache.put(cacheContext, cacheKey, rawDiff, overrideDir = cacheDirOverride)
    return UnifiedDiffParser.parse(rawDiff) to null
}

/**
 * Loads raw workspace file lines via [FilesGateway] + [FilePreviewCache] so `N unmodified lines`
 * gap expansion reuses the same unified preview cache without redundant RPCs.
 */
internal suspend fun fetchFileLinesForGap(
    gateway: FilesGateway,
    hubUrl: String,
    sessionId: String,
    path: String,
    cacheContext: Context? = null,
    cacheDirOverride: File? = null,
): List<String>? {
    val cacheKey = FilePreviewCache.buildKey(hubUrl, sessionId, path, mode = "file", staged = false)
    val cached = FilePreviewCache.get(cacheContext, cacheKey, overrideDir = cacheDirOverride)?.content
    if (cached != null) {
        return cached.replace("\r\n", "\n").split('\n')
    }
    val response = try {
        gateway.readFile(sessionId, path)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        return null
    }
    if (!response.success || response.content == null) return null
    val decoded = runCatching {
        String(Base64.decode(response.content, Base64.DEFAULT), Charsets.UTF_8)
    }.getOrNull() ?: return null
    FilePreviewCache.put(cacheContext, cacheKey, decoded, overrideDir = cacheDirOverride)
    return decoded.replace("\r\n", "\n").split('\n')
}
