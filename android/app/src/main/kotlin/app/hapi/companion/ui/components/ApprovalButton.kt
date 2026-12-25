package app.hapi.companion.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/** Keep the full touch target around the smaller visible label. */
@Composable
internal fun ApprovalButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(8.dp)
    TextButton(
        onClick = onClick,
        enabled = enabled,
        shape = shape,
        modifier = modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
        contentPadding = PaddingValues(0.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (enabled) colors.onPrimary else colors.onSurface.copy(alpha = 0.38f),
            modifier = Modifier
                .background(if (enabled) colors.primary else colors.onSurface.copy(alpha = 0.12f), shape)
                .padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}
