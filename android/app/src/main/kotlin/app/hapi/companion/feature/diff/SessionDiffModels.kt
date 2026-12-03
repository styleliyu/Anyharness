package app.hapi.companion.feature.diff

import app.hapi.companion.di.HubGraph
import app.hapi.protocol.git.GitStatusFiles
import app.hapi.protocol.git.GitStatusParser
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

data class SessionDiffSnapshot(
    val status: GitStatusFiles? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

/** Loads git status + numstat counts once on demand for the `[改动 (N)]` badge & pane. */
internal suspend fun fetchSessionGitChanges(hub: HubGraph, sessionId: String): Pair<GitStatusFiles?, String?> {
    val statusResult = try {
        hub.session.api.getGitStatus(sessionId)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        return null to (failure.message ?: "无法读取 Git 状态")
    }
    if (!statusResult.success) {
        return null to (statusResult.error ?: statusResult.stderr ?: "当前目录不是 Git 仓库")
    }
    val (unstaged, staged) = coroutineScope {
        val u = async { runCatching { hub.session.api.getGitDiffNumstat(sessionId, staged = false) }.getOrNull() }
        val s = async { runCatching { hub.session.api.getGitDiffNumstat(sessionId, staged = true) }.getOrNull() }
        u.await() to s.await()
    }
    val parsed = GitStatusParser.buildGitStatusFiles(
        statusOutput = statusResult.stdout.orEmpty(),
        unstagedDiffOutput = if (unstaged?.success == true) unstaged.stdout.orEmpty() else "",
        stagedDiffOutput = if (staged?.success == true) staged.stdout.orEmpty() else "",
    )
    return parsed to null
}
