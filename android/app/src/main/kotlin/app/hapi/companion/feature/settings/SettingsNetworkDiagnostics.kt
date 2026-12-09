package app.hapi.companion.feature.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.home.AnyHarnessColors
import app.hapi.data.net.EndpointChannel
import app.hapi.data.net.EndpointProbeResult
import app.hapi.data.net.EndpointRouter
import kotlinx.coroutines.launch

@Composable
internal fun NetworkDiagnosticsDialog(
    router: EndpointRouter,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val currentRoute by router.state.collectAsState()
    var probing by remember { mutableStateOf(true) }
    var lanResult by remember { mutableStateOf<EndpointProbeResult?>(null) }
    var publicResult by remember { mutableStateOf<EndpointProbeResult?>(null) }
    var switchNote by remember { mutableStateOf<String?>(null) }

    fun runProbe() {
        probing = true
        switchNote = null
        scope.launch {
            val (lan, pub) = router.probeBoth()
            lanResult = lan
            publicResult = pub
            // Keep active route state synchronized with live probe truth so top channel label
            // never contradicts an unreachable LAN card (#45).
            val activeChan = router.state.value.channel
            if (activeChan == EndpointChannel.LAN && lan?.ok != true && pub.ok) {
                router.selectBestEndpoint(isWifi = false)
            } else if (activeChan != EndpointChannel.LAN && lan?.ok == true) {
                router.selectBestEndpoint(isWifi = true)
            }
            probing = false
            AppDiagnosticsLog.record(
                "INFO",
                "NetDiag",
                "probe lan=${lan?.ok}/${lan?.rttMs}ms pub=${pub.ok}/${pub.rttMs}ms active=${router.state.value.channel}",
            )
        }
    }

    LaunchedEffect(router) { runProbe() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("双通道网络诊断", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "当前通道：${if (currentRoute.channel == EndpointChannel.LAN) "局域网直连" else "公网中继"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.tertiary,
                    fontWeight = FontWeight.SemiBold,
                )
                if (probing) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(vertical = 8.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        Text("正在并行探测局域网与公网延迟…", style = MaterialTheme.typography.bodySmall)
                    }
                } else {
                    if (router.lanUrl != null) {
                        ProbeResultRow(
                            label = "局域网直连",
                            endpoint = router.lanUrl.orEmpty(),
                            result = lanResult,
                        )
                    } else {
                        Text(
                            text = "局域网直连：未配置局域网地址",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    ProbeResultRow(
                        label = "主连接 / 公网中继",
                        endpoint = router.primaryUrl,
                        result = publicResult,
                    )
                }
                switchNote?.let { note ->
                    Text(
                        text = note,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !probing,
                onClick = {
                    scope.launch {
                        probing = true
                        val next = router.selectBestEndpoint(isWifi = router.lanUrl != null)
                        val (lan, pub) = router.probeBoth()
                        lanResult = lan
                        publicResult = pub
                        probing = false
                        switchNote = "已切换至 ${if (next.channel == EndpointChannel.LAN) "局域网直连" else "公网中继"}"
                    }
                },
            ) {
                Text("重新竞速切换")
            }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(enabled = !probing, onClick = { runProbe() }) { Text("重新测速") }
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
        },
    )
}

@Composable
private fun ProbeResultRow(
    label: String,
    endpoint: String,
    result: EndpointProbeResult?,
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                Text(
                    text = endpoint,
                    style = MaterialTheme.typography.labelSmall,
                    fontFamily = FontFamily.Monospace,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            val rtt = result?.rttMs
            val statusText = when {
                result == null -> "—"
                result.ok && rtt != null -> "${rtt}ms · ${rttQualityLabel(rtt)}"
                result.ok -> "可达"
                else -> "不可达"
            }
            Text(
                text = statusText,
                style = MaterialTheme.typography.labelSmall,
                color = if (result?.ok == true) AnyHarnessColors.Sage else MaterialTheme.colorScheme.error,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

internal fun rttQualityLabel(rttMs: Long): String = when {
    rttMs <= 80L -> "极佳"
    rttMs <= 200L -> "良好"
    rttMs <= 450L -> "一般"
    else -> "偏慢"
}
