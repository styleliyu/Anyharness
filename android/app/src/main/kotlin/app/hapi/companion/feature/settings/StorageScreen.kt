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
                text = "完整对话保存在电脑上。这里可以查看存储占用，清理旧版本留下的缓存。",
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
                text = "手机会保留最近打开的部分对话，方便离线查看。可以在设置中清理本地缓存。",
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
                text = "电脑存储空间",
                style = MaterialTheme.typography.titleSmall,
            )
            LabeledValueRow(
                label = "数据库占用",
                value = UsageMath.formatBytes(usage.totalBytes),
            )
            LabeledValueRow(
                label = "旧版消息缓存",
                value = "${usage.legacyMessageCount} 条",
            )
            Text(
                text = "仅清理旧版本保存的消息副本，保留原始对话、待发送消息和定时任务。",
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
                            isPurging -> "正在清理…"
                            usage.legacyMessageCount > 0L -> "清理旧版缓存（${usage.legacyMessageCount} 条）"
                            else -> "没有旧版缓存"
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
            if (usage.path.isNotBlank()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                SettingsDisclosure(title = "存储详情", subtitle = "查看电脑上的文件位置", resetKey = usage.path) {
                    Text(
                        text = usage.path,
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                    )
                }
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
