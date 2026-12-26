package app.hapi.companion.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.protocol.chat.AggregatedAssistantMeta
import app.hapi.protocol.chat.VisibleChatBlock
import java.util.Locale

@Composable
internal fun MessageInfoEntry(
    sessionId: String,
    block: VisibleChatBlock,
    aggregate: AggregatedAssistantMeta?,
) {
    val reports = remember(block, aggregate) { messageUsageReports(block, aggregate) }
    val first = reports.firstOrNull() ?: return
    var open by remember(sessionId, block.stableId) { mutableStateOf(false) }
    val model = first.totals?.model.takeIf { first.scope == ReportScope.MESSAGE }
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        modifier = Modifier
            .testTag("chat-message-info")
            .clickable(role = Role.Button, onClickLabel = stringResource(R.string.chat_message_details)) { open = true }
            .heightIn(min = 32.dp)
            .padding(horizontal = 4.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Filled.Info, contentDescription = null, modifier = Modifier.size(14.dp), tint = color)
        if (model != null) {
            Text(
                model, modifier = Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.labelSmall, color = color,
            )
        }
        Text(
            when {
                model != null -> "详情"
                first.scope == ReportScope.ROUND -> "本轮用量"
                first.scope == ReportScope.ASSOCIATED -> "关联用量"
                first.scope == ReportScope.CODEX_LAST -> "最近用量"
                first.scope == ReportScope.CODEX_TOTAL -> "累计用量"
                first.scope == ReportScope.CODEX -> "用量报告"
                else -> "用量详情"
            },
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
        )
    }
    if (open) MessageMetadataDialog(reports, onDismiss = { open = false })
}

@Composable
private fun MessageMetadataDialog(reports: List<UsageReport>, onDismiss: () -> Unit) {
    AlertDialog(
        modifier = Modifier.testTag("chat-message-details"),
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.chat_message_details)) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                reports.forEachIndexed { index, report ->
                    if (index > 0) HorizontalDivider()
                    val title = when (report.scope) {
                        ReportScope.MESSAGE -> "本条消息"
                        ReportScope.ASSOCIATED -> "关联消息"
                        ReportScope.ROUND -> "本轮汇总"
                        ReportScope.CODEX_LAST -> "Codex 最近用量"
                        ReportScope.CODEX_TOTAL -> "Codex 累计用量"
                        ReportScope.CODEX -> "Codex 用量报告"
                    }
                    Text(title, style = MaterialTheme.typography.titleSmall)
                    UsageHint(when (report.scope) {
                        ReportScope.MESSAGE -> "同一消息的多个内容块可能共用这份上报。"
                        ReportScope.ASSOCIATED -> "这是关联消息的上报，无法拆分到单个工具。"
                        ReportScope.ROUND -> "这份上报涵盖整轮回复，可能包含多条消息。"
                        ReportScope.CODEX_LAST -> "这里显示 Codex 上报的最近一次计数，可能只覆盖本轮的部分操作。"
                        ReportScope.CODEX_TOTAL -> "这里显示 Codex 上报的累计计数，可能包含更早的回复和其他模型。请勿跨消息相加。"
                        ReportScope.CODEX -> "上报可能是最近一轮或累计计数，无法确定单次请求用量。"
                    })
                    report.totals?.let { UsageFields(it, cumulative = report.scope == ReportScope.CODEX_TOTAL) }
                    if (report.byModel.isNotEmpty()) {
                        Text("按模型上报", style = MaterialTheme.typography.titleSmall)
                        if (report.totals != null) UsageHint("分项与上方汇总可能重叠，请勿相加。")
                        report.byModel.forEach { usage ->
                            HorizontalDivider()
                            UsageFields(usage, showTier = false)
                        }
                        if (report.omittedModels > 0) UsageHint("另有 ${report.omittedModels} 个模型未展开。")
                    }
                }
                if (reports.any { it.totals.hasCache || it.byModel.any { usage -> usage.hasCache } }) {
                    UsageHint("缓存可能已计入输入，以上数字按上报值分别列出。")
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.chat_message_details_close))
            }
        },
    )
}

private val ReportedUsage?.hasCache: Boolean get() = this?.cacheRead != null || this?.cacheWrite != null

@Composable
private fun UsageHint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun UsageFields(usage: ReportedUsage, showTier: Boolean = true, cumulative: Boolean = false) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        UsageField(if (cumulative) "上报时的模型" else "模型", usage.model)
        if (showTier) UsageField("服务档位", usage.serviceTier)
        if (usage.input == null && usage.output == null && !usage.hasCache) {
            UsageField("Token 用量", null)
        } else {
            UsageField("输入 token", usage.input.formatted())
            UsageField("输出 token", usage.output.formatted())
            UsageField("缓存读取", usage.cacheRead.formatted())
            UsageField("缓存写入", usage.cacheWrite.formatted())
        }
    }
}

private fun Long?.formatted(): String? = this?.let { String.format(Locale.US, "%,d", it) }

@Composable
internal fun AgentLaunchSettings(request: AgentLaunchRequest) {
    Column(
        modifier = Modifier.fillMaxWidth().testTag("agent-launch-settings").padding(vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("子代理启动请求", style = MaterialTheme.typography.titleSmall)
        UsageField("请求模型", request.model ?: "未指定")
        UsageField("推理强度", request.effort ?: "未指定")
        UsageField("服务档位", request.serviceTier ?: "未指定")
        request.context?.let { UsageField("上下文", it) }
        UsageHint("只显示本次启动参数。继承上下文不能证明子代理使用了相同的模型或 Fast 档位。")
    }
}

@Composable
private fun UsageField(label: String, value: String?) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(
            label, Modifier.weight(0.4f), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            value ?: "未上报", Modifier.weight(0.6f), style = MaterialTheme.typography.bodyMedium,
            color = if (value == null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        )
    }
}
