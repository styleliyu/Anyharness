package app.hapi.companion.feature.pairing

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.settings.MobileUpdateEntry
import app.hapi.data.auth.HubUrls
import app.hapi.protocol.pairing.BindLink

/**
 * Manual pairing screen (upgraded in v0.9.0 Stage 1 · FR-1.3):
 * - Paste a complete `hapicompanion://bind?...` link into the first field to auto-fill
 *   primary URL, access token, and optional private LAN URL in one step.
 * - Or enter dual-channel addresses manually (public/primary URL + optional LAN URL).
 */
@Composable
fun ManualEntryScreen(
    state: PairingUiState,
    onPair: (hubUrl: String, accessToken: String, lanUrl: String?) -> Unit,
    onBack: () -> Unit,
    onDismissError: () -> Unit,
) {
    var hubUrl by rememberSaveable { mutableStateOf("") }
    var lanUrl by rememberSaveable { mutableStateOf("") }
    var showLan by rememberSaveable { mutableStateOf(false) }
    var accessToken by remember { mutableStateOf("") }
    var parsedBindHint by remember { mutableStateOf<String?>(null) }
    val validating = state is PairingUiState.Validating

    fun applyInput(raw: String) {
        val trimmed = raw.trim()
        val parsed = if (trimmed.startsWith("hapicompanion://", ignoreCase = true)) {
            BindLink.parse(trimmed)
        } else {
            null
        }
        val origin = parsed?.let { HubUrls.normalizeAllowedHubUrl(it.hubUrl) }
        if (parsed != null && origin != null) {
            hubUrl = origin
            accessToken = parsed.accessToken
            lanUrl = parsed.lanUrl.orEmpty()
            showLan = lanUrl.isNotBlank()
            parsedBindHint = if (parsed.lanUrl != null) {
                "已填入电脑地址和局域网地址"
            } else {
                "已填入配对信息"
            }
        } else if (trimmed.startsWith("hapicompanion://", ignoreCase = true)) {
            hubUrl = ""
            lanUrl = ""
            accessToken = ""
            showLan = false
            parsedBindHint = "链接不完整，请重新复制电脑上的配对链接。"
        } else {
            if (hubUrl != raw) {
                accessToken = ""
                lanUrl = ""
            }
            hubUrl = raw
            parsedBindHint = null
        }
    }

    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            Text(
                text = stringResource(R.string.pairing_manual_title),
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.primary,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.pairing_manual_hint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(20.dp))

            OutlinedTextField(
                value = hubUrl,
                onValueChange = ::applyInput,
                label = { Text(stringResource(R.string.pairing_hub_url_label)) },
                placeholder = { Text(stringResource(R.string.pairing_hub_url_placeholder)) },
                singleLine = true,
                enabled = !validating,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Uri,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            parsedBindHint?.let { hint ->
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = hint,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.tertiary,
                )
            }
            Spacer(modifier = Modifier.height(12.dp))
            OutlinedTextField(
                value = accessToken,
                visualTransformation = PasswordVisualTransformation(),
                onValueChange = {
                    accessToken = it
                    parsedBindHint = null
                },
                label = { Text(stringResource(R.string.pairing_token_label)) },
                placeholder = { Text(stringResource(R.string.pairing_token_placeholder)) },
                singleLine = true,
                enabled = !validating,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Password,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            if (showLan) {
                Spacer(modifier = Modifier.height(12.dp))
                OutlinedTextField(
                    value = lanUrl,
                    onValueChange = {
                        lanUrl = it
                        parsedBindHint = null
                    },
                    label = { Text("局域网地址（可选）") },
                    placeholder = { Text("手机和电脑连接同一网络时使用") },
                    singleLine = true,
                    enabled = !validating,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                        keyboardType = KeyboardType.Uri,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            TextButton(
                onClick = {
                    if (showLan) {
                        lanUrl = ""
                        parsedBindHint = null
                    }
                    showLan = !showLan
                },
                modifier = Modifier.semantics { stateDescription = if (showLan) "已展开" else "已收起" },
                enabled = !validating,
            ) {
                Text(if (showLan) "移除局域网地址" else "添加局域网地址")
            }
            Spacer(modifier = Modifier.height(8.dp))

            PairingStatus(state = state, onDismissError = onDismissError)

            Button(
                onClick = { onPair(hubUrl, accessToken, lanUrl.trim().takeIf { it.isNotEmpty() }) },
                enabled = !validating && hubUrl.isNotBlank() && accessToken.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(stringResource(R.string.pairing_pair_button))
            }
            Spacer(modifier = Modifier.height(8.dp))
            MobileUpdateEntry(hubUrl)
            TextButton(onClick = onBack, enabled = !validating, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.pairing_back))
            }
        }
    }
}
