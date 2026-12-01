package app.hapi.companion.feature.chat.composer

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.unit.dp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import app.hapi.companion.feature.chat.ChatViewModel

@Composable
internal fun QuotePicker(text: String, onDismiss: () -> Unit, onAdd: (String) -> Unit) {
    var value by remember(text) { mutableStateOf(TextFieldValue(text, TextRange(0, text.length))) }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(stringResource(R.string.harness_quote_select)) }, text = {
        app.hapi.companion.ui.components.OverlayDialogWindow()
        OutlinedTextField(value, { value = it }, readOnly = true, maxLines = 10)
    }, confirmButton = { TextButton(onClick = {
        val selection = value.selection
        val selected = if (selection.collapsed) text else text.substring(selection.min, selection.max)
        onAdd(selected); onDismiss()
    }) { Text(stringResource(R.string.harness_quote_add)) } }, dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.harness_cancel)) } })
}

@Composable
internal fun QuoteDraftBar(model: ChatViewModel) {
    val quotes by model.quotes.collectAsState()
    var detail by remember { mutableStateOf<DraftQuote?>(null) }
    if (quotes.isNotEmpty()) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        quotes.forEach { quote -> InputChip(selected = false, onClick = { detail = quote }, label = { Text(stringResource(R.string.harness_quote_chip, quote.text.take(22)), maxLines = 1) },
            trailingIcon = { TextButton(onClick = { model.removeQuote(quote.id) }) { Text("×") } }) }
    }
    detail?.let { quote -> AlertDialog(onDismissRequest = { detail = null }, text = {
        app.hapi.companion.ui.components.OverlayDialogWindow()
        Text(quote.text, Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) },
        confirmButton = { TextButton(onClick = { detail = null }) { Text(stringResource(R.string.harness_close)) } }) }
}
