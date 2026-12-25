package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.theme.hapi
import app.hapi.protocol.catalog.PermissionModeTone

@Composable
internal fun ComposerSelectors(
    model: String?,
    onModel: (() -> Unit)?,
    permission: String?,
    permissionTone: PermissionModeTone?,
    onPermission: (() -> Unit)?,
    modifier: Modifier,
) {
    val colors = MaterialTheme.colorScheme
    val tone = when (permissionTone) {
        PermissionModeTone.Danger -> colors.error
        PermissionModeTone.Warning -> MaterialTheme.hapi.warning
        PermissionModeTone.Info -> colors.primary
        else -> colors.onSurfaceVariant
    }
    val style = MaterialTheme.typography.labelSmall
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    fun width(label: String) = with(density) { measurer.measure("$label ▾", style).size.width.toDp() } + 14.dp
    val hasModel = model != null && onModel != null
    val hasPermission = permission != null && onPermission != null
    BoxWithConstraints(modifier, contentAlignment = Alignment.CenterStart) {
        val permissionWidth = if (hasPermission) width(permission) else 0.dp
        val modelSpace = if (hasPermission) maxWidth - permissionWidth - 6.dp else maxWidth
        if (hasModel && hasPermission && modelSpace < width("模型")) {
            val showPermission = maxWidth >= permissionWidth + 27.dp
            var open by remember { mutableStateOf(false) }
            Surface(
                onClick = { open = true },
                shape = RoundedCornerShape(50),
                color = colors.surfaceContainerHigh,
                modifier = Modifier.semantics { contentDescription = "模型 $model，审批 $permission" },
            ) {
                Row(
                    Modifier.padding(horizontal = 9.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(WindowStatusGlyph, contentDescription = null, tint = tone, modifier = Modifier.size(18.dp))
                    if (showPermission) {
                        Text(permission, style = style, color = tone, maxLines = 1)
                    }
                }
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                DropdownMenuItem(text = { Text("模型 · $model") }, onClick = { open = false; onModel() })
                DropdownMenuItem(text = { Text("审批 · $permission", color = tone) }, onClick = { open = false; onPermission() })
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (hasModel) {
                    val label = if (model == "默认模型" && modelSpace < width(model)) "模型" else model
                    SelectorPill(label, onModel, colors.onSurfaceVariant, Modifier.weight(1f, fill = false)
                        .semantics { contentDescription = "模型 $model" })
                }
                if (hasPermission) SelectorPill(permission, onPermission, tone)
            }
        }
    }
}

@Composable
private fun SelectorPill(label: String, onClick: () -> Unit, color: Color, modifier: Modifier = Modifier) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
        modifier = modifier,
    ) {
        Text(
            text = "$label ▾",
            style = MaterialTheme.typography.labelSmall,
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 5.dp),
        )
    }
}

@Composable
internal fun SteerButton(onClick: () -> Unit) {
    val narrow = LocalConfiguration.current.screenWidthDp < 360 || LocalDensity.current.fontScale >= 1.2f
    val colors = MaterialTheme.colorScheme
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(50),
        color = colors.primaryContainer,
        border = BorderStroke(0.75.dp, colors.tertiary.copy(alpha = 0.5f)),
        modifier = Modifier.semantics { contentDescription = "插队发送" },
    ) {
        Text(
            text = if (narrow) "插队" else "插队发送",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = colors.tertiary,
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 6.dp),
        )
    }
}
