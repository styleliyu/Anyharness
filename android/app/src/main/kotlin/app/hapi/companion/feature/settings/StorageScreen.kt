package app.hapi.companion.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.protocol.wire.SqliteStorageUsageResponse

/**
 * Storage & cache dashboard (v0.11.0 native-first):
 * - Removes upstream SQLite db/wal/shm pie chart
 * - Surfaces phone preview cache policy + PC legacy history cache purge action
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StorageScreen(
    viewModel: StorageViewModel,
    onBack: () -> Unit,
) {
    LaunchedEffect(viewModel) { viewModel.start() }
    val state by viewModel.state.collectAsState()

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.settings_storage)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.settings_back),
                        )
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                text = "对话与用量均以电脑原生 Agent 文件为准；此页面仅管理控制面数据库与旧版冗余历史缓存。",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            when (val current = state) {
                is StorageUiState.Loading -> Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 48.dp),
                    contentAlignment = Alignment.Center,
                ) { CircularProgressIndicator() }

                is StorageUiState.Error -> DashboardError(
                    isForbidden = current.isForbidden,
                    message = current.message,
                    onRetry = viewModel::refresh,
                )

                is StorageUiState.Data -> {
                    PhonePreviewCacheCard()
                    StorageUsageCard(
                        usage = current.usage,
                        isPurging = current.isPurging,
                        purgeNotice = current.purgeNotice,
                        onPurgeLegacy = viewModel::purgeLegacyMessages,
                    )
                    OutlinedButton(
                        onClick = viewModel::refresh,
                        enabled = !current.isRefreshing && !current.isPurging,
                        modifier = Modifier.align(Alignment.End),
                    ) {
                        Text(
                            stringResource(
                                if (current.isRefreshing) R.string.settings_storage_refreshing
                                else R.string.settings_storage_refresh
                            ),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PhonePreviewCacheCard() {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "手机本地预览缓存",
                style = MaterialTheme.typography.titleSmall,
            )
            Text(
                text = "手机端仅保留最近打开会话的轻量窗口预览，用于断网回看与秒开；完整会话记录始终留在电脑原生目录中。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            LabeledValueRow(
                label = "存储模式",
                value = "原生文件优先（Native-First）",
            )
        }
    }
}

/** Shared owner-gate/error body for both dashboards (usage + storage). */
@Composable
internal fun DashboardError(
    isForbidden: Boolean,
    message: String?,
    onRetry: () -> Unit,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = stringResource(
                    if (isForbidden) R.string.settings_owner_only else R.string.settings_load_error
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (!isForbidden && !message.isNullOrBlank()) {
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (!isForbidden) {
                Button(onClick = onRetry) { Text(stringResource(R.string.settings_retry)) }
            }
        }
    }
}

/** PC control-plane storage + legacy redundant message cache purge card. */
@Composable
internal fun StorageUsageCard(
    usage: SqliteStorageUsageResponse,
    modifier: Modifier = Modifier,
    isPurging: Boolean = false,
    purgeNotice: String? = null,
    onPurgeLegacy: (() -> Unit)? = null,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "电脑控制面与旧版冗余历史缓存",
                style = MaterialTheme.typography.titleSmall,
            )
            LabeledValueRow(
                label = "控制面数据库总占用",
                value = UsageMath.formatBytes(usage.totalBytes),
            )
            LabeledValueRow(
                label = "旧版冗余历史消息",
                value = "${usage.legacyMessageCount} 条",
            )
            Text(
                text = "一键清理会移除旧版本复制进控制面数据库的历史对话，但严格保留所有待发送排队消息与 5 小时定时恢复任务。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (onPurgeLegacy != null) {
                Button(
                    onClick = onPurgeLegacy,
                    enabled = !isPurging && usage.legacyMessageCount > 0L,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        when {
                            isPurging -> "正在清理旧版冗余历史…"
                            usage.legacyMessageCount > 0L -> "清理旧版冗余历史缓存（${usage.legacyMessageCount} 条）"
                            else -> "旧版冗余历史已清空"
                        },
                    )
                }
            }
            if (!purgeNotice.isNullOrBlank()) {
                Text(
                    text = purgeNotice,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Column {
                Text(
                    text = "控制面数据文件",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = usage.path,
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }
    }
}

@Composable
private fun LabeledValueRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.weight(1f))
        Text(text = value, style = MaterialTheme.typography.bodyMedium)
    }
}
