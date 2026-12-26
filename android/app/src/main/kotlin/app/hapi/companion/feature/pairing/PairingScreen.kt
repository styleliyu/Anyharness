package app.hapi.companion.feature.pairing

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.settings.MobileUpdateEntry
import app.hapi.data.auth.HubUrls

/**
 * Pairing landing: explains the self-hosted model, offers Scan QR / Manual
 * entry, renders the deep-link confirm card ([prefill]) and the "why am I
 * here" [notice] banner (auth-terminal sign-outs, bad links).
 */
@Composable
fun PairingScreen(
    state: PairingUiState,
    prefill: BindPrefill?,
    notice: String?,
    onDismissNotice: () -> Unit,
    onScanQr: () -> Unit,
    onManualEntry: () -> Unit,
    onPairPrefill: () -> Unit,
    onSwitchToPrefilledHub: () -> Unit,
    onDismissPrefill: () -> Unit,
    onDismissError: () -> Unit,
) {
    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.Center,
        ) {
            if (notice != null) {
                NoticeCard(text = notice, onDismiss = onDismissNotice)
                Spacer(modifier = Modifier.height(16.dp))
            }

            Text(
                "AnyHarness",
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.Bold,
            )
            Spacer(Modifier.height(12.dp))
            Text(
                text = stringResource(R.string.pairing_title),
                style = MaterialTheme.typography.headlineMedium,
                fontWeight = FontWeight.Bold,
            )
            Spacer(modifier = Modifier.height(12.dp))
            Text(
                text = stringResource(R.string.pairing_intro),
                style = MaterialTheme.typography.bodyLarge,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(R.string.pairing_hint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(24.dp))

            if (prefill != null) {
                PrefillConfirmCard(
                    prefill = prefill,
                    validating = state is PairingUiState.Validating,
                    onPair = onPairPrefill,
                    onSwitch = onSwitchToPrefilledHub,
                    onDismiss = onDismissPrefill,
                )
                Spacer(modifier = Modifier.height(16.dp))
            }

            PairingStatus(state = state, onDismissError = onDismissError)
            if (prefill != null) MobileUpdateEntry(prefill.hubUrl)

            Button(
                onClick = onScanQr,
                shape = RoundedCornerShape(14.dp),
                enabled = state !is PairingUiState.Validating,
                modifier = Modifier.fillMaxWidth().height(54.dp),
            ) {
                Text(stringResource(R.string.pairing_scan_qr))
            }
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = onManualEntry,
                shape = RoundedCornerShape(14.dp),
                enabled = state !is PairingUiState.Validating,
                modifier = Modifier.fillMaxWidth().height(54.dp),
            ) {
                Text(stringResource(R.string.pairing_manual_entry))
            }
            app.hapi.companion.ui.components.PrivacyPolicyLink()
        }
    }
}

/** Shared "validating…" / error block used by all three pairing screens. */
@Composable
internal fun PairingStatus(
    state: PairingUiState,
    onDismissError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    when (state) {
        is PairingUiState.Validating -> {
            Row(
                modifier = modifier
                    .fillMaxWidth()
                    .padding(bottom = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(
                    text = stringResource(R.string.pairing_validating),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.padding(start = 12.dp),
                )
            }
        }
        is PairingUiState.Error -> {
            Card(
                modifier = modifier
                    .fillMaxWidth()
                    .padding(bottom = 16.dp),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(text = pairingErrorText(state.error), style = MaterialTheme.typography.bodyMedium)
                    val details = when (val error = state.error) {
                        is PairingError.Unreachable -> HubUrls.normalizeAllowedHubUrl(error.hubUrl)
                        is PairingError.NotAHub -> HubUrls.normalizeAllowedHubUrl(error.hubUrl)
                        is PairingError.ProtocolMismatch -> "连接协议  电脑 v${error.hubVersion} · 手机 v${error.supportedVersion}"
                        is PairingError.AuthFailed -> "HTTP ${error.httpStatus}"
                        else -> null
                    }
                    var expanded by remember(state.error) { mutableStateOf(false) }
                    if (expanded && details != null) {
                        Text(details, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
                    }
                    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        if (details != null) {
                            TextButton(onClick = { expanded = !expanded }) {
                                Text(if (expanded) "收起详情" else "查看详情")
                            }
                        }
                        Spacer(Modifier.weight(1f))
                        TextButton(onClick = onDismissError) {
                            Text(stringResource(R.string.pairing_error_dismiss))
                        }
                    }
                }
            }
        }
        else -> Unit
    }
}

@Composable
private fun NoticeCard(text: String, onDismiss: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.tertiaryContainer,
            contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
        ),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(text = text, style = MaterialTheme.typography.bodyMedium)
            TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.End)) {
                Text(stringResource(R.string.pairing_notice_dismiss))
            }
        }
    }
}

@Composable
private fun PrefillConfirmCard(
    prefill: BindPrefill,
    validating: Boolean,
    onPair: () -> Unit,
    onSwitch: () -> Unit,
    onDismiss: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                text = stringResource(R.string.pairing_confirm_title),
                style = MaterialTheme.typography.titleMedium,
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = prefill.hubUrl,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.primary,
            )
            prefill.lanUrl?.takeIf { it != prefill.hubUrl }?.let { lan ->
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "同一网络下可直连 $lan",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (prefill.alreadyPaired) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.pairing_confirm_already),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Spacer(modifier = Modifier.height(16.dp))
            if (prefill.alreadyPaired) {
                Button(onClick = onSwitch, enabled = !validating, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.pairing_confirm_switch))
                }
                Spacer(modifier = Modifier.height(8.dp))
                OutlinedButton(onClick = onPair, enabled = !validating, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.pairing_confirm_repair))
                }
            } else {
                Button(onClick = onPair, enabled = !validating, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.pairing_confirm_pair))
                }
            }
            TextButton(onClick = onDismiss, enabled = !validating, modifier = Modifier.align(Alignment.End)) {
                Text(stringResource(R.string.pairing_confirm_cancel))
            }
        }
    }
}

/** Localize a [PairingError] (B-M5a). */
@Composable
internal fun pairingErrorText(error: PairingError): String = when (error) {
    PairingError.InvalidUrl -> stringResource(R.string.pairing_error_invalid_url)
    PairingError.InvalidLanUrl -> "局域网地址无效，请从电脑上重新复制，或留空后重试。"
    PairingError.EmptyToken -> stringResource(R.string.pairing_error_empty_token)
    PairingError.TokenRejected -> stringResource(R.string.pairing_error_token_rejected)
    PairingError.SaveFailed -> "未能保存电脑连接。请检查手机存储空间后重试。"
    PairingError.HubGone -> stringResource(R.string.pairing_error_hub_gone)
    is PairingError.Unreachable -> stringResource(R.string.pairing_error_unreachable)
    is PairingError.NotAHub -> stringResource(R.string.pairing_error_not_a_hub)
    is PairingError.ProtocolMismatch -> stringResource(
        if (error.hubVersion > error.supportedVersion) {
            R.string.pairing_error_protocol_update_app
        } else {
            R.string.pairing_error_protocol_update_hub
        },
    )
    is PairingError.AuthFailed -> stringResource(R.string.pairing_error_auth_failed)
}
