package app.hapi.companion.feature.diff

import android.content.Context
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.files.FilePreviewCache
import app.hapi.companion.feature.files.FilesGateway
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.protocol.git.GitStatusParser
import app.hapi.protocol.git.UnifiedDiffParser
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

data class SessionDiffSnapshot(
    val status: GitStatusFiles? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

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
