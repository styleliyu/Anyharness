package app.hapi.companion.feature.chat.attachments

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.composer.CameraGlyph
import app.hapi.companion.feature.chat.composer.DocumentGlyph
import app.hapi.companion.feature.chat.composer.PhotoGlyph
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.companion.ui.theme.hapi

/**
 * Legacy fallback sheet (kept compiled for previews/external callers, upgraded
 * to linear vector icons with zero color emojis). Primary chat uses the compact
 * inline `+` popover anchored directly inside [ChatComposer].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AttachmentPickerSheet(
    onDismiss: () -> Unit,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
) {
    app.hapi.companion.ui.components.HapiModalBottomSheet(onDismissRequest = onDismiss) {
        Column(modifier = Modifier.padding(bottom = 20.dp)) {
            Text(
                text = stringResource(R.string.chat_picker_title),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.hapi.hint,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
            )
            PickerRow(icon = PhotoGlyph, label = stringResource(R.string.chat_picker_photos), onClick = { onDismiss(); onPickPhotos() })
            PickerRow(icon = CameraGlyph, label = stringResource(R.string.chat_picker_camera), onClick = { onDismiss(); onTakePhoto() })
            PickerRow(icon = DocumentGlyph, label = stringResource(R.string.chat_picker_files), onClick = { onDismiss(); onPickFiles() })
        }
    }
}

@Composable
private fun PickerRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
        Spacer(modifier = Modifier.width(14.dp))
        Text(text = label, style = MaterialTheme.typography.bodyLarge)
    }
}

@Preview(showBackground = true)
@Composable
private fun AttachmentPickerRowsPreview() {
    HapiTheme {
        Surface {
            Column {
                PickerRow(icon = PhotoGlyph, label = "Photo library", onClick = {})
                PickerRow(icon = CameraGlyph, label = "Camera", onClick = {})
                PickerRow(icon = DocumentGlyph, label = "Files", onClick = {})
            }
        }
    }
}
