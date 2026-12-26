package app.hapi.companion.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import app.hapi.protocol.chat.ToolCallBlock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class AgentRunPage(val tools: List<ToolCallBlock>, val rows: List<AgentRunRow>)

@Composable
internal fun AgentRunBrowser(
    inspection: ChatInspectionState,
    reset: Long,
    actions: ChatInspectionActions,
    onDismiss: () -> Unit,
) {
    var page by remember(inspection, reset) { mutableStateOf(AgentRunPage(emptyList(), emptyList())) }
    var notice by remember(inspection, reset) { mutableStateOf<String?>(null) }
    LaunchedEffect(inspection, reset) {
        inspection.revision.collect {
            if (inspection.reset.value != reset) return@collect
            val source = inspection.currentAgentTools()
            val rows = withContext(Dispatchers.Default) { agentRunList(source) }
            if (inspection.reset.value == reset) page = AgentRunPage(source, rows)
        }
    }
    val shown = page
    AgentRunSheet(
        rows = shown.rows,
        onOpenTool = { id ->
            if (inspection.retainCurrentAgent(id, shown.tools, reset)) {
                onDismiss()
                actions.openTool(id)
            } else {
                notice = "记录已更新，请重新选择"
            }
        },
        onDismiss = onDismiss,
        notice = notice,
    )
}
