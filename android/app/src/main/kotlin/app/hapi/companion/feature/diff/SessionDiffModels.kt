package app.hapi.companion.feature.diff

import android.content.Context
import android.util.Base64
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.companion.feature.files.RENAME_CHANGED
import app.hapi.companion.feature.files.fileFailureMessage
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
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
    val staged: Boolean = false,
    val snapshotId: String = "",
    val inserted: Boolean = false,
    val sourceFingerprint: String? = null,
    val sourceUnverified: Boolean = false,
) {
    fun needsRecheck(currentSnapshot: String): Boolean = snapshotId != currentSnapshot || sourceUnverified

    val side: String get() = if (staged) "已暂存" else "未暂存"
    val lines: String get() = if (startLine == endLine) "L$startLine" else "L$startLine-L$endLine"
}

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
        // Preserve path-component suffix matching for workers whose reported roots differ.
        // Build the reverse lookup only if exact lookup misses, never scan all paths per file.
        val suffixes by lazy(LazyThreadSafetyMode.NONE) {
            buildSet<String> {
                for (path in lastTurnPaths) {
                    for (offset in path.indices) if (path[offset] == '/') add(path.substring(offset + 1))
                }
            }
        }
        val filtered = allFiles.filter { file ->
            val norm = normalizeRelativePath(file.fullPath, basePath) ?: file.fullPath
            norm in lastTurnPaths || norm in suffixes ||
                norm.indices.any { norm[it] == '/' && norm.substring(it + 1) in lastTurnPaths }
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
    fun formatSingle(item: DiffReviewComment): String = "请修改 " + formatItem(item)

    fun formatBatch(items: List<DiffReviewComment>): String {
        if (items.isEmpty()) return ""
        if (items.size == 1) return formatSingle(items.first())
        return buildString {
            append("请按以下 ${items.size} 条代码审查意见统一修改：")
            items.forEachIndexed { idx, item ->
                append("\n\n${idx + 1}. ").append(formatItem(item))
            }
        }
    }

    private fun formatItem(item: DiffReviewComment): String = buildString {
        val ticks = delimiter(item.path, 1)
        append("$ticks${item.path}:${item.lines}$ticks（审阅时${item.side}）\n")
        if (item.snippet.isNotEmpty()) {
            val fence = delimiter(item.snippet, 3)
            append(fence).append("diff\n").append(item.snippet).append('\n').append(fence).append('\n')
        }
        append("意见：").append(item.comment.trim())
    }

    private fun delimiter(text: String, minimum: Int): String {
        var width = minimum
        var run = 0
        for (ch in text) {
            run = if (ch == '`') run + 1 else 0
            if (run >= width) width = run + 1
        }
        return "`".repeat(width)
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
        return null to fileFailureMessage("无法读取 Git 状态", cause = failure)
    }
    if (!statusResult.success) {
        return null to fileFailureMessage("无法读取 Git 状态", statusResult.error ?: statusResult.stderr)
    }
    val (unstaged, staged) = coroutineScope {
        val u = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = false) }.getOrNull() }
        val s = async { runCatching { gateway.gitDiffNumstat(sessionId, staged = true) }.getOrNull() }
        u.await() to s.await()
    }
    val parsed = withContext(Dispatchers.Default) {
        GitStatusParser.buildGitStatusFiles(
            statusOutput = statusResult.stdout.orEmpty(),
            unstagedDiffOutput = if (unstaged?.success == true) unstaged.stdout.orEmpty() else "",
            stagedDiffOutput = if (staged?.success == true) staged.stdout.orEmpty() else "",
        )
    }
    return parsed to null
}

/** Convenience entry for UI callers holding [HubGraph]. */
internal suspend fun fetchSessionGitChanges(
    hub: HubGraph,
    sessionId: String,
): Pair<GitStatusFiles?, String?> = fetchSessionGitChanges(ApiFilesGateway(hub.session.api), sessionId)

/** A failed live read can return a cached, read-only preview together with its error. */
internal suspend fun fetchSessionFileDiff(
    gateway: FilesGateway,
    hubUrl: String?,
    sessionId: String,
    path: String,
    staged: Boolean,
    cacheContext: Context? = null,
    forceRefresh: Boolean = false,
    cacheDirOverride: File? = null,
    originalPath: String? = null,
): SessionFileDiff {
    val cacheKey = hubUrl?.let { FilePreviewCache.diffKey(it, sessionId, path, staged, originalPath) }
    suspend fun readCache(): List<DiffFile>? {
        if (cacheKey == null) return null
        val cached = withContext(Dispatchers.IO) {
            FilePreviewCache.get(cacheContext, cacheKey, overrideDir = cacheDirOverride)?.content
        } ?: return null
        return withContext(Dispatchers.Default) { UnifiedDiffParser.parse(cached) }
    }
    if (!forceRefresh) readCache()?.let { return SessionFileDiff(it, null) }
    val response = try {
        gateway.gitDiffFile(sessionId, path, staged, originalPath)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        return SessionFileDiff(readCache(), fileFailureMessage("无法读取文件改动", cause = failure))
    }
    if (!response.success) {
        if (originalPath != null) return SessionFileDiff(readCache(), RENAME_CHANGED)
        return SessionFileDiff(readCache(), fileFailureMessage("无法读取文件改动", response.error ?: response.stderr))
    }
    val rawDiff = response.stdout.orEmpty()
    val result = withContext(Dispatchers.Default) { parseLiveDiff(path, originalPath, rawDiff) }
    if (result.error != null) return result
    if (cacheKey != null) withContext(Dispatchers.IO) {
        FilePreviewCache.put(cacheContext, cacheKey, rawDiff, overrideDir = cacheDirOverride)
    }
    return result
}

/**
 * Loads raw workspace file lines via [FilesGateway] + [FilePreviewCache] so `N unmodified lines`
 * gap expansion reuses the same unified preview cache without redundant RPCs.
 */
internal suspend fun fetchFileLinesForGap(
    gateway: FilesGateway,
    hubUrl: String?,
    sessionId: String,
    path: String,
    cacheContext: Context? = null,
    cacheDirOverride: File? = null,
    forceRefresh: Boolean = false,
): List<String>? {
    val cacheKey = hubUrl?.let { FilePreviewCache.buildKey(it, sessionId, path, mode = "file", staged = false) }
    val cached = if (cacheKey == null || forceRefresh) null else withContext(Dispatchers.IO) {
        FilePreviewCache.get(cacheContext, cacheKey, overrideDir = cacheDirOverride)?.content
    }
    if (cached != null) {
        return withContext(Dispatchers.Default) { cached.replace("\r\n", "\n").split('\n') }
    }
    val response = try {
        gateway.readFile(sessionId, path)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        return null
    }
    if (!response.success || response.content == null) return null
    return withContext(Dispatchers.IO) {
        val decoded = runCatching {
            String(Base64.decode(response.content, Base64.DEFAULT), Charsets.UTF_8)
        }.getOrNull() ?: return@withContext null
        if (cacheKey != null) FilePreviewCache.put(cacheContext, cacheKey, decoded, overrideDir = cacheDirOverride)
        decoded.replace("\r\n", "\n").split('\n')
    }
}
