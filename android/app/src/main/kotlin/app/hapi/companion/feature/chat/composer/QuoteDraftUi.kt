package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.ChatViewModel

@Composable
internal fun QuotePicker(text: String, onDismiss: () -> Unit, onAdd: (String) -> Unit) {
    var value by remember(text) { mutableStateOf(TextFieldValue(text, TextRange(0, text.length))) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.harness_quote_select)) },
        text = {
            app.hapi.companion.ui.components.OverlayDialogWindow()
            OutlinedTextField(value, { value = it }, readOnly = true, maxLines = 10)
        },
        confirmButton = {
            TextButton(onClick = {
                val selection = value.selection
                val selected = if (selection.collapsed) text else text.substring(selection.min, selection.max)
                onAdd(selected)
                onDismiss()
            }) { Text(stringResource(R.string.harness_quote_add)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.harness_cancel)) }
        },
    )
}

@Composable
internal fun QuoteDraftBar(model: ChatViewModel) {
    val quotes by model.quotes.collectAsState()
    var detail by remember { mutableStateOf<DraftQuote?>(null) }
    if (quotes.isNotEmpty()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 4.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            quotes.forEach { quote ->
                val snippet = quote.text.replace('\n', ' ').trim().take(28)
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(
                        modifier = Modifier
                            .clickable { detail = quote }
                            .padding(start = 10.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "“$snippet${if (quote.text.length > 28) "…" else ""}”",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 200.dp),
                        )
                        Text(
                            text = "×",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier
                                .clickable { model.removeQuote(quote.id) }
                                .padding(horizontal = 4.dp),
                        )
                    }
                }
            }
        }
    }
    detail?.let { quote ->
        AlertDialog(
            onDismissRequest = { detail = null },
            text = {
                app.hapi.companion.ui.components.OverlayDialogWindow()
                Text(quote.text, Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()))
            },
            confirmButton = {
                TextButton(onClick = { detail = null }) { Text(stringResource(R.string.harness_close)) }
            },
        )
    }
}
