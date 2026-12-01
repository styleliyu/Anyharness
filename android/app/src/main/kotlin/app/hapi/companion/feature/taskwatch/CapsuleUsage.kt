package app.hapi.companion.feature.taskwatch

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.UsageSummaryResponse
import kotlinx.coroutines.CancellationException

@Composable
internal fun CapsuleUsage(hub: HubGraph) {
    var summary by remember(hub) { mutableStateOf<UsageSummaryResponse?>(null) }
    var error by remember(hub) { mutableStateOf<String?>(null) }
    LaunchedEffect(hub) {
        try { summary = hub.session.api.getUsageSummary("7d", java.util.TimeZone.getDefault().id) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.message ?: "Usage unavailable" }
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text(stringResource(R.string.harness_usage_heading))
        val data = summary
        if (data == null) Text(error ?: stringResource(R.string.harness_loading))
        else {
            Text(stringResource(R.string.harness_usage_tokens, data.totals.inputTokens, data.totals.outputTokens))
            Text(stringResource(R.string.harness_usage_cache, data.totals.cacheReadTokens, data.totals.totalTokens))
            data.byModel.forEach { Text("${it.key}: ${it.totalTokens} tokens") }
        }
        Text(stringResource(R.string.harness_usage_note))
    }
}
