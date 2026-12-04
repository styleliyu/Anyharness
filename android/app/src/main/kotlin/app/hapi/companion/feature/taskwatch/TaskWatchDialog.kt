package app.hapi.companion.feature.taskwatch

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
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
import androidx.core.app.NotificationManagerCompat
import app.hapi.companion.R

@Composable
internal fun TaskWatchDialog(hubUrl: String, sessionId: String, taskId: String? = null, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val target by TaskWatchRuntime.target.collectAsState()
    val watching = target?.let { it.hubUrl == hubUrl && (if (taskId != null) it.taskId == taskId else it.sessionId == sessionId) } == true
    var overlay by remember { mutableStateOf(if (watching) target?.overlay == true else Settings.canDrawOverlays(context)) }
    var error by remember { mutableStateOf<Int?>(null) }
    fun start() {
        try {
            TaskWatchService.start(context, hubUrl, sessionId, overlay, taskId)
            if (overlay) {
                Toast.makeText(context, "灵动岛已开启，切到后台自动浮现", Toast.LENGTH_SHORT).show()
            }
            onDismiss()
        } catch (_: IllegalStateException) { error = R.string.watch_start_failed }
        catch (_: SecurityException) { error = R.string.watch_start_failed }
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
                if (taskId != null) Text("结束应用进程后，提醒取决于电脑和手机的推送配置。")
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
                } else if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                    if (Build.VERSION.SDK_INT >= 33) notificationRequest.launch(Manifest.permission.POST_NOTIFICATIONS)
                    else error = R.string.watch_notification_required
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
