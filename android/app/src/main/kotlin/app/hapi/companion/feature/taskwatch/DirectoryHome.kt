package app.hapi.companion.feature.taskwatch

import app.hapi.companion.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.protocol.wire.SpawnSessionRequest
import kotlinx.coroutines.launch

@Composable
internal fun DirectoryHome(hub: HubGraph, onOpenSession: (String) -> Unit, onNewSession: (() -> Unit)? = null, onAllTasks: () -> Unit) {
    val sessions by hub.sessionStore.sessions.collectAsState()
    val machines by hub.machineStore.machines.collectAsState()
    val context = LocalContext.current
    val prefs = remember { HarnessPrefs(context) }
    val scope = rememberCoroutineScope()
    var choice by remember { mutableStateOf<NewTaskChoice?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var restore by remember { mutableStateOf<WatchTarget?>(null) }
    restore?.let { target -> TaskWatchDialog(target.hubUrl, target.sessionId, target.taskId) { restore = null } }
    choice?.let { selected -> NewTaskDialog(selected, prefs, { choice = null }) { agent ->
        choice = null
        scope.launch {
            try {
                val id = createDirectoryTask(context, hub, prefs, selected, agent)
                onOpenSession(id)
            } catch (failure: Exception) { error = failure.message }
        }
    } }
    Column(Modifier.fillMaxSize()) {
        onNewSession?.let { create -> Button(onClick = create, modifier = Modifier.fillMaxWidth().padding(12.dp)) {
            Text(stringResource(R.string.workbench_new_task))
        } }
        if (machines.none { it.active }) Text(stringResource(R.string.workbench_computer_offline), Modifier.padding(12.dp))
        TextButton(onClick = onAllTasks) { Text(stringResource(R.string.harness_all_tasks)) }
        prefs.lastTarget()?.takeIf { it.hubUrl == hub.hubUrl }?.let { target ->
            TextButton(onClick = { restore = target }) { Text(stringResource(R.string.harness_recover)) }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        TaskSelector(hub, sessions, machines, prefs, onOpenSession, onAllTasks) { machine, path ->
            scope.launch {
                try { choice = NewTaskChoice(machine, path, hub.session.api.getMachineAgentAvailability(machine).agents.filter { it.available }.map { it.agent }) }
                catch (failure: Exception) { error = failure.message }
            }
        }
    }
}
