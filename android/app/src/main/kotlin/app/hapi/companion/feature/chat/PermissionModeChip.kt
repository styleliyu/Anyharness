package app.hapi.companion.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.ui.approvalLabel
import app.hapi.protocol.catalog.PermissionMode
import app.hapi.protocol.catalog.PermissionModeTone
import app.hapi.protocol.catalog.PermissionModes

internal val SessionConfigUi.canChoosePermissionMode: Boolean
    get() = permissionModes.isNotEmpty() && !usesRequestScopedPermissions(flavor) &&
        !(flavor == "copilot" && controlledByUser)

object PermissionModeChipRule {
    fun currentMode(rawMode: String?, flavor: String?): PermissionMode? = when {
        usesRequestScopedPermissions(flavor) -> null
        flavor == "agy" && (rawMode.isNullOrBlank() || rawMode == "default") -> PermissionMode.RequestReview
        rawMode.isNullOrBlank() -> PermissionMode.Default
        else -> PermissionMode.fromWireId(rawMode)
    }

    /** The persistent chip only highlights explicit, supported overrides. */
    fun displayMode(rawMode: String?, flavor: String?): PermissionMode? {
        if (usesRequestScopedPermissions(flavor)) return null
        val mode = PermissionMode.fromWireId(rawMode) ?: return null
        if (!PermissionModes.isAllowedForFlavor(mode, flavor)) return null
        if (mode == PermissionMode.Default) return null
        return mode
    }
}

@Composable
internal fun PermissionModeChip(
    config: SessionConfigUi,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val mode = PermissionModeChipRule.displayMode(config.permissionMode, config.flavor) ?: return
    val sectionTitle = stringResource(R.string.chat_config_permission_mode)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.End,
    ) {
        Text(
            text = mode.approvalLabel,
            style = MaterialTheme.typography.labelMedium,
            color = when (mode.tone) {
                PermissionModeTone.Neutral -> MaterialTheme.colorScheme.onSurfaceVariant
                PermissionModeTone.Info -> MaterialTheme.colorScheme.primary
                PermissionModeTone.Warning -> MaterialTheme.colorScheme.tertiary
                PermissionModeTone.Danger -> MaterialTheme.colorScheme.error
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.semantics { contentDescription = "$sectionTitle，${mode.approvalLabel}" },
        )
    }
}
