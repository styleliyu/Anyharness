package app.hapi.companion.feature.settings

import app.hapi.data.api.ApiError
import app.hapi.protocol.wire.PurgeLegacyMessagesResponse
import app.hapi.protocol.wire.SqliteStorageUsageResponse
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Transport seam (`HapiApi.getSqliteStorageUsage`) for JVM tests. */
fun interface StorageGateway {
    suspend fun sqliteUsage(): SqliteStorageUsageResponse
}

sealed interface StorageUiState {
    data object Loading : StorageUiState

    data class Error(
        val message: String?,
        /** 403: non-owner namespace (mirror of the usage screen). */
        val isForbidden: Boolean,
    ) : StorageUiState

    data class Data(
        val usage: SqliteStorageUsageResponse,
        val isRefreshing: Boolean = false,
        val isPurging: Boolean = false,
        val purgeNotice: String? = null,
    ) : StorageUiState
}

/** Storage-dashboard state: initial load + explicit refresh + legacy cache purge (v0.11.0). */
class StorageViewModel(
    private val gateway: StorageGateway,
    private val scope: CoroutineScope,
    private val purgeLegacyGateway: (suspend () -> PurgeLegacyMessagesResponse)? = null,
) {

    private val mutableState = MutableStateFlow<StorageUiState>(StorageUiState.Loading)

    val state: StateFlow<StorageUiState> = mutableState.asStateFlow()

    private var loadJob: Job? = null

    fun start() {
        if (loadJob == null) refresh()
    }

    fun refresh() {
        if ((mutableState.value as? StorageUiState.Data)?.isRefreshing == true) return
        loadJob?.cancel()
        mutableState.value = when (val current = mutableState.value) {
            is StorageUiState.Data -> current.copy(isRefreshing = true)
            else -> StorageUiState.Loading
        }
        loadJob = scope.launch {
            val prevNotice = (mutableState.value as? StorageUiState.Data)?.purgeNotice
            mutableState.value = try {
                StorageUiState.Data(gateway.sqliteUsage(), purgeNotice = prevNotice)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                StorageUiState.Error(
                    message = e.message,
                    isForbidden = (e as? ApiError)?.status == 403,
                )
            }
        }
    }

    fun purgeLegacyMessages() {
        val current = mutableState.value as? StorageUiState.Data ?: return
        val purger = purgeLegacyGateway ?: return
        if (current.isPurging) return
        mutableState.value = current.copy(isPurging = true, purgeNotice = null)
        scope.launch {
            try {
                val res = purger()
                val refreshed = runCatching { gateway.sqliteUsage() }.getOrDefault(current.usage)
                mutableState.value = StorageUiState.Data(
                    usage = refreshed,
                    isRefreshing = false,
                    isPurging = false,
                    purgeNotice = "已清理 ${res.deletedMessages} 条旧版冗余历史，释放 ${UsageMath.formatBytes(res.freedBytes)}（保留 ${res.remainingMessages} 条待发/定时任务）",
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                mutableState.value = current.copy(
                    isPurging = false,
                    purgeNotice = "清理失败：${e.message ?: "未知错误"}",
                )
            }
        }
    }
}
