package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.List
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.sessions.SessionDateRangePickerDialog
import app.hapi.companion.feature.sessions.SessionFilterSheet
import app.hapi.companion.feature.sessions.SessionListScreen
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.taskwatch.TaskWatchDialog

private enum class FilterDestination { Closed, Filters, Dates }
private enum class HomeTab { Workbench, Directories }

/**
 * Unified mobile workbench home (DESIGN.md §4.2):
 * - Top bar: Host online status + 1-tap Dynamic Island launch + Search + Settings
 * - Two clean bottom tabs: 「工作台」 (approvals + active windows) & 「工作目录」 (shared directories)
 * - Thumb-zone 「＋ 新窗口」 FAB launching batch-default native multi-CLI creation
 *
 * When `hubGraph == null` (legacy preview/instrumentation tests), falls back cleanly
 * to [SessionListScreen].
 */
@Composable
fun HomeScreen(
    viewModel: SessionListViewModel,
    activeHubUrl: String,
    pairedHubs: List<String>,
    onSwitchHub: (String) -> Unit,
    onPairAnotherHub: () -> Unit,
    onSignOut: () -> Unit,
    onOpenSession: (sessionId: String) -> Unit,
    /** "+" FAB on the session list → advanced new-session form. */
    onNewSession: (() -> Unit)? = null,
    /** Hub menu → settings scaffold. */
    onOpenSettings: (() -> Unit)? = null,
    /** Global connection banner state; null hides the banner. */
    connectionChrome: ConnectionChrome? = null,
    /** Runner version-skew banner state; null hides the banner. */
    runnerSkewChrome: RunnerSkewChrome? = null,
    hubGraph: HubGraph? = null,
    onNewProjectTask: ((app.hapi.protocol.wire.HarnessProject) -> Unit)? = null,
    onOpenTask: ((app.hapi.protocol.wire.HarnessTask) -> Unit)? = null,
) {
    val state by viewModel.uiState.collectAsState()
    var searchExpanded by rememberSaveable(activeHubUrl) { mutableStateOf(state.searchQuery.isNotEmpty()) }
    var filterDestination by rememberSaveable(activeHubUrl) { mutableStateOf(FilterDestination.Closed) }
    var showSignOutConfirm by rememberSaveable(activeHubUrl) { mutableStateOf(false) }
    var currentTab by rememberSaveable(activeHubUrl) { mutableStateOf(HomeTab.Workbench) }
    var selectedDirectoryKey by rememberSaveable(activeHubUrl) { mutableStateOf<String?>(null) }
    var homeSearchQuery by rememberSaveable(activeHubUrl) { mutableStateOf("") }
    var watchSessionId by remember { mutableStateOf<String?>(null) }
    var newWindowRequest by remember { mutableStateOf<DirectoryCandidate?>(null) }
    var showQuickNewWindow by remember { mutableStateOf(false) }

    val unifiedMode = hubGraph != null
    val sessions = hubGraph?.sessionStore?.sessions?.collectAsState()?.value.orEmpty()
    val machines = hubGraph?.machineStore?.machines?.collectAsState()?.value.orEmpty()
    val projectState = hubGraph?.projectStore?.state?.collectAsState()?.value
    val pendingTotal = remember(sessions) {
        sessions.filter { it.active && it.metadata?.lifecycleState != "archived" }.sumOf { it.pendingRequestsCount }
    }
    val primaryMachine = remember(machines) { machines.firstOrNull { it.active } ?: machines.firstOrNull() }
    val hostLabel = remember(primaryMachine, machines) {
        if (!unifiedMode) null
        else primaryMachine?.metadata?.displayName?.takeIf { it.isNotBlank() }
            ?: primaryMachine?.metadata?.host?.takeIf { it.isNotBlank() }
            ?: "工作电脑"
    }
    val hostOnline = remember(machines) {
        if (!unifiedMode) null
        else machines.any { it.active }
    }

    val bestWatchCandidate = remember(sessions) {
        val visible = sessions.filter { it.metadata?.lifecycleState != "archived" }
        visible.firstOrNull { it.active && it.pendingRequestsCount > 0 }
            ?: visible.firstOrNull { it.active && it.thinking }
            ?: visible.firstOrNull { it.active }
            ?: visible.maxByOrNull { it.updatedAt }
    }

    Scaffold(
        topBar = {
            HomeTopBar(
                activeHubUrl = activeHubUrl,
                pairedHubs = pairedHubs,
                hasActiveFilters = state.hasActiveFilters,
                connectionStatus = state.connectionStatus,
                searchExpanded = searchExpanded,
                searchQuery = if (unifiedMode) homeSearchQuery else state.searchQuery,
                onOpenSearch = { searchExpanded = true },
                onSearchQueryChange = { q ->
                    if (unifiedMode) homeSearchQuery = q else viewModel.setSearchQuery(q)
                },
                onCloseSearch = {
                    if (unifiedMode) homeSearchQuery = "" else viewModel.setSearchQuery("")
                    searchExpanded = false
                },
                onOpenFilters = { filterDestination = FilterDestination.Filters },
                onSwitchHub = onSwitchHub,
                onPairAnotherHub = onPairAnotherHub,
                onOpenSettings = onOpenSettings,
                onSignOut = { showSignOutConfirm = true },
                projectMode = unifiedMode,
                hostLabel = hostLabel,
                hostOnline = hostOnline,
                onLaunchIsland = if (unifiedMode && bestWatchCandidate != null) {
                    { watchSessionId = bestWatchCandidate.id }
                } else null,
            )
        },
        bottomBar = {
            if (unifiedMode) {
                NavigationBar {
                    NavigationBarItem(
                        selected = currentTab == HomeTab.Workbench,
                        onClick = { currentTab = HomeTab.Workbench },
                        icon = {
                            BadgedBox(
                                badge = {
                                    if (pendingTotal > 0) {
                                        Badge(containerColor = AnyHarnessColors.Amber) {
                                            Text("$pendingTotal")
                                        }
                                    }
                                },
                            ) {
                                Icon(Icons.Default.Home, contentDescription = "工作台")
                            }
                        },
                        label = { Text("工作台") },
                    )
                    NavigationBarItem(
                        selected = currentTab == HomeTab.Directories,
                        onClick = { currentTab = HomeTab.Directories },
                        icon = { Icon(Icons.Default.List, contentDescription = "工作目录") },
                        label = { Text("工作目录") },
                    )
                }
            }
        },
        floatingActionButton = {
            if (unifiedMode) {
                ExtendedFloatingActionButton(
                    onClick = {
                        // Pre-fill with currently open directory if user is inside one.
                        val openDir = selectedDirectoryKey?.let { key ->
                            projectState?.snapshot?.projects?.find {
                                "${it.machineId}::${it.path.replace('\\', '/').trimEnd('/').lowercase()}" == key
                            }?.let { DirectoryCandidate(it.machineId, it.path, it.displayName, hostLabel ?: "") }
                        }
                        newWindowRequest = openDir
                        showQuickNewWindow = true
                    },
                    icon = { Icon(Icons.Default.Add, contentDescription = null) },
                    text = { Text("新窗口") },
                )
            }
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            connectionChrome?.let { GlobalConnectionBanner(it) }
            runnerSkewChrome?.let { RunnerSkewBanner(it) }
            if (unifiedMode && hubGraph != null) {
                when (currentTab) {
                    HomeTab.Workbench -> WorkbenchTab(
                        hub = hubGraph,
                        searchQuery = homeSearchQuery,
                        onOpenSession = onOpenSession,
                        onWatchSession = { id -> watchSessionId = id },
                        modifier = Modifier.fillMaxSize(),
                    )
                    HomeTab.Directories -> DirectoriesTab(
                        hub = hubGraph,
                        searchQuery = homeSearchQuery,
                        selectedDirectoryKey = selectedDirectoryKey,
                        onSelectDirectoryKey = { selectedDirectoryKey = it },
                        onOpenSession = onOpenSession,
                        onWatchSession = { id -> watchSessionId = id },
                        onNewWindowInDirectory = { machineId, path, displayName ->
                            newWindowRequest = DirectoryCandidate(machineId, path, displayName, hostLabel ?: "")
                            showQuickNewWindow = true
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            } else {
                SessionListScreen(
                    viewModel = viewModel,
                    onOpenSession = onOpenSession,
                    modifier = Modifier.fillMaxSize(),
                    onNewSession = onNewSession,
                )
            }
        }
    }

    if (unifiedMode && hubGraph != null && showQuickNewWindow) {
        QuickNewWindowSheet(
            hub = hubGraph,
            initialMachineId = newWindowRequest?.machineId,
            initialDirectory = newWindowRequest?.path,
            initialDisplayName = newWindowRequest?.displayName,
            onDismiss = { showQuickNewWindow = false; newWindowRequest = null },
            onCreated = onOpenSession,
            onOpenAdvancedForm = onNewSession,
        )
    }

    if (unifiedMode && hubGraph != null) {
        watchSessionId?.let { id ->
            TaskWatchDialog(hubGraph.hubUrl, id, null) { watchSessionId = null }
        }
    }

    if (filterDestination == FilterDestination.Filters) {
        SessionFilterSheet(
            state = state,
            onSelectMachine = viewModel::setMachineFilter,
            onOpenDates = { filterDestination = FilterDestination.Dates },
            onClearDates = viewModel::clearDateRange,
            onReset = viewModel::clearFilters,
            onDismiss = { filterDestination = FilterDestination.Closed },
        )
    }
    if (filterDestination == FilterDestination.Dates) {
        SessionDateRangePickerDialog(
            current = state.dateRange,
            activityEpochDays = state.dateActivityEpochDays,
            onApply = { startEpochDay, endEpochDay ->
                viewModel.setDateRange(startEpochDay, endEpochDay)
                filterDestination = FilterDestination.Filters
            },
            onClear = { viewModel.clearDateRange() },
            onDismiss = { filterDestination = FilterDestination.Filters },
        )
    }
    if (showSignOutConfirm) {
        AlertDialog(
            onDismissRequest = { showSignOutConfirm = false },
            title = { Text(stringResource(R.string.home_sign_out)) },
            text = { Text(stringResource(R.string.home_sign_out_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showSignOutConfirm = false
                        onSignOut()
                    },
                ) {
                    Text(stringResource(R.string.home_sign_out), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showSignOutConfirm = false }) {
                    Text(stringResource(R.string.home_cancel))
                }
            },
        )
    }
}
