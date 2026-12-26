package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.feature.diff.SessionDiffPanel
import app.hapi.companion.feature.files.FileWorkspace
import app.hapi.companion.feature.files.currentFileWorkspace
import app.hapi.protocol.git.GitStatusFiles
import androidx.compose.foundation.lazy.LazyListState

@Composable
internal fun ChatTranscriptPane(
    viewModel: ChatViewModel,
    state: ChatUiState,
    foreground: Boolean,
    transcriptList: LazyListState,
    readingState: TranscriptReadingState,
    diffHub: HubGraph?,
    workspace: FileWorkspace?,
    gitChanges: GitStatusFiles?,
    gitChangesLoading: Boolean,
    gitChangesError: String?,
    onRefreshChanges: () -> Unit,
    onCloseChanges: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenFile: (String, Int?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val historyPaging by viewModel.historyPaging.collectAsState()
    val jumpToken by viewModel.jumpToken.collectAsState()
    val jumpingLatest by viewModel.jumpingLatest.collectAsState()

    Box(modifier = modifier) {
        if (diffHub != null) {
            val graph = LocalAppGraph.current
            SessionDiffPanel(
                hub = diffHub,
                sessionId = viewModel.sessionId,
                workspace = workspace,
                status = gitChanges,
                loading = gitChangesLoading,
                error = gitChangesError,
                onRefresh = onRefreshChanges,
                onOpenAllFiles = onOpenFiles,
                onOpenFile = onOpenFile,
                blocks = state.blocks,
                basePath = state.basePath,
                onFillComposer = { text ->
                    val inserted = workspace != null && graph.activeHubGraph.value === diffHub &&
                        workspace == diffHub.currentFileWorkspace(viewModel.sessionId) &&
                        viewModel.insertReview(text)
                    if (inserted) onCloseChanges()
                    inserted
                },
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            when {
                state.isInitialLoading -> InitialLoading()
                state.loadFailed -> LoadFailed(onRetry = viewModel::retry)
                state.blocks.isEmpty() && !state.hasMore -> EmptyChat()
                else -> ChatTranscript(
                    state = state, paging = historyPaging, jumpToken = jumpToken,
                    jumpingLatest = jumpingLatest,
                    onViewport = viewModel::readingViewportChanged,
                    onLayout = viewModel::historyLaidOut,
                    foreground = foreground, onTailDisplayed = viewModel::markDisplayed,
                    onRetryHistory = viewModel::loadOlder,
                    onJumpToLatest = viewModel::jumpToLatest,
                    listState = transcriptList, readingState = readingState,
                )
            }
            if (!state.loadFailed) state.warning?.let { warning ->
                Box(Modifier.align(Alignment.TopCenter).padding(8.dp)) {
                    DegradedBanner(warning, viewModel::retry)
                }
            }
        }
    }
}

@Composable
private fun DegradedBanner(warning: String, onRetry: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = warning,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 6.dp, bottom = 6.dp),
            )
            TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
        }
    }
}


@Composable
private fun InitialLoading() {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CircularProgressIndicator()
        Spacer(modifier = Modifier.size(12.dp))
        Text(
            text = stringResource(R.string.chat_loading_messages),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun LoadFailed(onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_load_failed_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_load_failed_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(modifier = Modifier.size(12.dp))
        TextButton(onClick = onRetry) { Text(stringResource(R.string.chat_retry)) }
    }
}

@Composable
private fun EmptyChat() {
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = stringResource(R.string.chat_empty_title), style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.size(8.dp))
        Text(
            text = stringResource(R.string.chat_empty_hint),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
