package app.hapi.companion.feature.taskwatch

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.hapi.companion.R

@Composable
internal fun TaskWatchDialog(hubUrl: String, sessionId: String, taskId: String? = null, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val target by TaskWatchRuntime.target.collectAsState()
    val watching = target?.let {
        it.hubUrl == hubUrl && (it.sessionId == sessionId || (taskId != null && it.taskId == taskId))
    } == true
    var overlay by remember(hubUrl, sessionId, taskId) { mutableStateOf(if (watching) target?.overlay == true else Settings.canDrawOverlays(context)) }
    var error by remember(hubUrl, sessionId, taskId) { mutableStateOf(TaskWatchService.startProblem(context)) }
    fun start() {
        try {
            TaskWatchService.start(context, hubUrl, sessionId, overlay, taskId)
            onDismiss()
        } catch (_: IllegalStateException) {
            error = TaskWatchService.startProblem(context) ?: R.string.notif_tracking_failed
        }
    }
    val overlayRequest = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        // Permission return only updates the choice; starting still needs the explicit button.
        if (!Settings.canDrawOverlays(context)) {
            overlay = false
            error = R.string.watch_overlay_unavailable
        }
    }
    val notificationRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) start() else error = R.string.watch_notification_required
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.watch_title)) },
        text = {
            Column {
                Text(stringResource(R.string.watch_explanation))
                if (taskId != null) Text("系统停止后台运行后，提醒可能中断。")
                Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = overlay, onCheckedChange = { enabled ->
                        error = null
                        overlay = enabled
                        if (enabled && !Settings.canDrawOverlays(context)) {
                            try {
                                overlayRequest.launch(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}")))
                            } catch (_: android.content.ActivityNotFoundException) {
                                overlay = false
                                error = R.string.watch_overlay_unavailable
                            }
                        }
                    })
                    Text(stringResource(R.string.watch_overlay))
                }
                error?.let { Text(stringResource(it), color = androidx.compose.material3.MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                if (overlay && !Settings.canDrawOverlays(context)) {
                    overlay = false
                    error = R.string.watch_overlay_unavailable
                } else if (TaskWatchService.startProblem(context) == R.string.watch_notification_required) {
                    if (Build.VERSION.SDK_INT >= 33) {
                        runCatching { notificationRequest.launch(Manifest.permission.POST_NOTIFICATIONS) }
                            .onFailure { error = R.string.watch_notification_required }
                    } else error = R.string.watch_notification_required
                } else start()
            }) { Text(stringResource(if (watching) R.string.watch_update else R.string.watch_start)) }
        },
        dismissButton = {
            if (watching) TextButton(onClick = { TaskWatchService.stop(context); onDismiss() }) {
                Text(stringResource(R.string.watch_stop))
            } else TextButton(onClick = onDismiss) { Text(stringResource(android.R.string.cancel)) }
        },
    )
}
