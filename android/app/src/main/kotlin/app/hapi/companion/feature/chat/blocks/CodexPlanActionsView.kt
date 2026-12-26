package app.hapi.companion.feature.chat.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.ChatInteractions

/** Client actions, not permissions. Folding the document never discards operation state. */
@Composable
internal fun CodexPlanActionsView(planId: String, interactions: ChatInteractions) {
    val state = interactions.codexPlanActions.forPlan(planId)
    if (!state.isVisible) return
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        state.error?.let { error ->
            Text(
                if (error.detail == "This plan is no longer actionable. Refresh the conversation.") {
                    "这份计划已失效，请刷新对话并查看最新计划。"
                } else {
                    "尚未确认计划是否开始执行。请先核对模式、队列和对话，避免重复提交。"
                },
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.testTag("plan-error-$planId").semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        if (state.available || state.pending) {
            val target = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            val padding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = { interactions.implementCodexPlan(planId) }, enabled = state.canAct,
                    modifier = target.testTag("plan-implement-$planId"), contentPadding = padding,
                ) {
                    if (state.pending) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(stringResource(R.string.chat_plan_implement))
                }
                OutlinedButton(
                    onClick = { interactions.continueCodexPlan(planId) }, enabled = state.canAct,
                    modifier = target.testTag("plan-continue-$planId"), contentPadding = padding,
                ) {
                    Text(stringResource(R.string.chat_plan_continue))
                }
            }
        }
    }
}
