package app.hapi.companion.feature.files

import app.hapi.data.api.HapiApi
import app.hapi.protocol.git.DiffChangeKind
import app.hapi.protocol.git.DiffFile
import app.hapi.protocol.wire.FileReadResponse
import app.hapi.protocol.wire.FileSearchResponse
import app.hapi.protocol.wire.GitCommandResponse
import app.hapi.protocol.wire.ListDirectoryResponse

internal const val RENAME_CHANGED = "重命名信息已变化，请刷新改动列表或更新电脑端。"

internal fun List<DiffFile>.matchesRename(path: String, originalPath: String?): Boolean {
    if (originalPath == null) return true
    val file = singleOrNull() ?: return false
    return file.changeKind == DiffChangeKind.RENAME && file.oldPath == originalPath && file.newPath == path
}

/**
 * The git/files REST surface the files feature consumes — a seam over
 * [HapiApi] so [FilesViewModel]/[FileViewerViewModel] tests run against fakes
 * (same pattern as `NewSessionGateway`). All six endpoints are RPC-wrapped:
 * check `success` on the body; transport failures throw.
 */
interface FilesGateway {
    suspend fun gitStatus(sessionId: String): GitCommandResponse
    suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse
    suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse
    suspend fun readFile(sessionId: String, path: String): FileReadResponse
    suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse

    /** [path] is relative to the session root; null lists the root itself. */
    suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse
}

class ApiFilesGateway(private val api: HapiApi) : FilesGateway {
    override suspend fun gitStatus(sessionId: String): GitCommandResponse =
        api.getGitStatus(sessionId)

    override suspend fun gitDiffNumstat(sessionId: String, staged: Boolean): GitCommandResponse =
        api.getGitDiffNumstat(sessionId, staged)

    override suspend fun gitDiffFile(sessionId: String, path: String, staged: Boolean?, originalPath: String?): GitCommandResponse =
        api.getGitDiffFile(sessionId, path, staged, originalPath)

    override suspend fun readFile(sessionId: String, path: String): FileReadResponse =
        api.readSessionFile(sessionId, path)

    override suspend fun searchFiles(sessionId: String, query: String, limit: Int): FileSearchResponse =
        api.searchSessionFiles(sessionId, query, limit)

    override suspend fun listDirectory(sessionId: String, path: String?): ListDirectoryResponse =
        api.listSessionDirectory(sessionId, path)
}
