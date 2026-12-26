package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.settings.UnifiedSettingsTab
import app.hapi.companion.feature.taskwatch.HarnessPrefsRuntime
import app.hapi.companion.feature.taskwatch.TaskWatchDialog
import app.hapi.data.auth.JwtPeek
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.SessionListStore
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class HomeTab { Workbench, Directories, Activity, Settings }

/** SSE resume can skip the REST snapshot. Refresh silently even during predictive back. */
@Composable
internal fun HomeEntryRefresh(sessionStore: SessionListStore, machineStore: MachineListStore) {
    LaunchedEffect(sessionStore, machineStore) {
        withContext(Dispatchers.Default) {
            try {
                sessionStore.refresh()
                ensureActive()
                machineStore.refresh()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // Each store keeps its latest rows, including sessions refreshed before a machine failure.
            }
        }
    }
}

@Composable
fun HomeScreen(
    activeHubUrl: String,
    pairedHubs: List<String>,
    onSwitchHub: (String) -> Unit,
    onPairAnotherHub: () -> Unit,
    onSignOut: () -> Unit,
    onOpenSession: (sessionId: String) -> Unit,
    onNewSession: (() -> Unit)? = null,
    onOpenSettings: (() -> Unit)? = null,
    onOpenUsage: (() -> Unit)? = null,
    onOpenStorage: (() -> Unit)? = null,
    connectionChrome: ConnectionChrome? = null,
    hubGraph: HubGraph? = null,
) {
    val namespace = hubGraph?.namespace?.collectAsState()?.value
    val accountKey = remember(hubGraph, namespace) {
        hubGraph?.let { app.hapi.companion.feature.newsession.launchAccount(it)?.key }
    }
    val identity = remember(activeHubUrl, hubGraph, namespace, accountKey) {
        listOf(activeHubUrl, hubGraph?.pairingRevision, namespace, accountKey)
    }
    var searchExpanded by rememberSaveable(identity) { mutableStateOf(false) }
    var showSignOutConfirm by rememberSaveable(identity) { mutableStateOf(false) }
    var currentTab by rememberSaveable(identity) { mutableStateOf(HomeTab.Workbench) }
    var selectedDirectoryKey by rememberSaveable(identity) { mutableStateOf<String?>(null) }
    var homeSearchQuery by rememberSaveable(identity) { mutableStateOf("") }
    var watchSessionId by remember(hubGraph, identity) { mutableStateOf<String?>(null) }
    var newWindowRequest by remember(hubGraph, identity) { mutableStateOf<DirectoryCandidate?>(null) }
    var showQuickNewWindow by remember(hubGraph, identity) { mutableStateOf(false) }
    var deviceId by remember(hubGraph, identity) { mutableStateOf<String?>(null) }

    fun selectTab(tab: HomeTab) {
        currentTab = tab
        searchExpanded = false
        homeSearchQuery = ""
        selectedDirectoryKey = null
    }

    val unifiedMode = hubGraph != null
    val sessions = hubGraph?.sessionStore?.sessions?.collectAsState()?.value.orEmpty()
    val machines = hubGraph?.machineStore?.machines?.collectAsState()?.value.orEmpty()

    if (hubGraph != null) {
        HomeEntryRefresh(hubGraph.sessionStore, hubGraph.machineStore)
    }

    LaunchedEffect(hubGraph, identity) {
        deviceId = hubGraph?.session?.ensureFreshToken()?.let { JwtPeek.peek(it)?.deviceId }
    }

    val seen = hubGraph?.lastSeenStore?.state?.collectAsState()?.value
    val unreadCount = remember(sessions, seen) {
        if (seen == null) 0 else sessions.count { isSubstantiveSession(it) && LastSeenStore.isUnread(it, seen) }
    }
    val pendingTotal = remember(sessions) {
        sessions.filter { it.active && it.metadata?.lifecycleState != "archived" }.sumOf { it.pendingRequestsCount }
    }
    val primaryMachine = remember(machines) { machines.firstOrNull { it.active } ?: machines.firstOrNull() }
    val hostLabel = remember(primaryMachine, machines) {
        primaryMachine?.let { machineLabel(it, machines) } ?: "工作电脑"
    }
    val globalSseState = hubGraph?.sseEngine?.connectionState(app.hapi.data.sse.SseSubscriptionKey.Global)?.collectAsState()?.value
    val sseConnected = globalSseState?.phase == app.hapi.data.sse.ConnectionState.Phase.Connected
    val hostOnline = remember(machines, sseConnected) { sseConnected && machines.any { it.active } }
    val islandEnabled by HarnessPrefsRuntime.islandEnabled.collectAsState()
    val selectedFlavors by HarnessPrefsRuntime.selectedAgentFlavors.collectAsState()
    val islandTarget by app.hapi.companion.feature.taskwatch.TaskWatchRuntime.target.collectAsState()
    val islandActive = islandEnabled && islandTarget != null
    val homeContext = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }
    val homeScope = rememberCoroutineScope()

    fun showUndoSnackbar(message: String, actionLabel: String?, onAction: (() -> Unit)?) {
        homeScope.launch {
            snackbarHostState.currentSnackbarData?.dismiss()
            val result = snackbarHostState.showSnackbar(
                message = message,
                actionLabel = actionLabel,
                duration = SnackbarDuration.Short,
            )
            if (result == SnackbarResult.ActionPerformed) {
                onAction?.invoke()
            }
        }
    }

    val bestWatchCandidate = remember(sessions) {
        val visible = sessions.filter { it.metadata?.lifecycleState != "archived" && (it.hasConversationContent || it.active) }
        visible.firstOrNull { it.active && it.pendingRequestsCount > 0 }
            ?: visible.firstOrNull { it.active && it.thinking }
            ?: visible.firstOrNull { it.active }
            ?: visible.maxByOrNull { it.updatedAt }
    }

    val inDirectoryDetail = currentTab == HomeTab.Directories && selectedDirectoryKey != null

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            if (!inDirectoryDetail) {
                HomeTopBar(
                    activeHubUrl = activeHubUrl,
                    pairedHubs = pairedHubs,
                    hasActiveFilters = false,
                    connectionStatus = null,
                    searchExpanded = searchExpanded && currentTab != HomeTab.Settings,
                    searchQuery = homeSearchQuery,
                    onOpenSearch = { searchExpanded = true },
                    onSearchQueryChange = { q -> homeSearchQuery = q },
                    onCloseSearch = {
                        homeSearchQuery = ""
                        searchExpanded = false
                    },
                    onOpenFilters = {},
                    onSwitchHub = onSwitchHub,
                    onPairAnotherHub = onPairAnotherHub,
                    onOpenSettings = onOpenSettings ?: if (unifiedMode) {
                        {
                            selectTab(HomeTab.Settings)
                        }
                    } else null,
                    onSignOut = { showSignOutConfirm = true },
                    projectMode = true,
                    editorialTitle = when (currentTab) {
                        HomeTab.Workbench -> "工作台"
                        HomeTab.Directories -> "工作目录"
                        HomeTab.Activity -> "动态"
                        HomeTab.Settings -> "设置"
                    },
                    showSearchAction = currentTab != HomeTab.Settings,
                    hostLabel = if (unifiedMode) hostLabel else null,
                    hostOnline = if (unifiedMode) hostOnline else null,
                    islandActive = islandActive,
                    onLaunchIsland = if (unifiedMode && islandEnabled && currentTab != HomeTab.Settings && (islandActive || bestWatchCandidate != null)) {
                        {
                            if (islandActive) {
                                app.hapi.companion.feature.taskwatch.TaskWatchService.stop(homeContext)
                            } else {
                                bestWatchCandidate?.let { watchSessionId = it.id }
                            }
                        }
                    } else null,
                )
            }
        },
        bottomBar = {
            if (unifiedMode) {
                Column {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    NavigationBar(
                        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                        tonalElevation = 0.dp,
                    ) {
                        val navColors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.tertiary,
                            selectedTextColor = MaterialTheme.colorScheme.onSurface,
                            indicatorColor = MaterialTheme.colorScheme.primaryContainer,
                            unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        NavigationBarItem(
                            selected = currentTab == HomeTab.Workbench,
                            onClick = { selectTab(HomeTab.Workbench) },
                            colors = navColors,
                            icon = {
                                BadgedBox(
                                    badge = {
                                        if (pendingTotal > 0) {
                                            Badge(containerColor = MaterialTheme.colorScheme.tertiary) {
                                                Text("$pendingTotal", color = MaterialTheme.colorScheme.onTertiary)
                                            }
                                        }
                                    },
                                ) {
                                    Icon(Icons.Outlined.Home, contentDescription = "工作台")
                                }
                            },
                            label = {
                                val width = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp
                                val scale = androidx.compose.ui.platform.LocalDensity.current.fontScale
                                Text(if (width / scale < 260) "首页" else "工作台", maxLines = 1)
                            },
                        )
                        NavigationBarItem(
                            selected = currentTab == HomeTab.Directories,
                            onClick = { selectTab(HomeTab.Directories) },
                            colors = navColors,
                            icon = { Icon(Icons.AutoMirrored.Outlined.List, contentDescription = "工作目录") },
                            label = { Text("目录") },
                        )
                        NavigationBarItem(
                            selected = currentTab == HomeTab.Activity,
                            onClick = { selectTab(HomeTab.Activity) },
                            colors = navColors,
                            icon = {
                                BadgedBox(badge = {
                                    if (unreadCount > 0) Badge(containerColor = MaterialTheme.colorScheme.secondary) {
                                        Text(if (unreadCount > 99) "99+" else "$unreadCount", color = MaterialTheme.colorScheme.onSecondary)
                                    }
                                }) {
                                    Icon(Icons.Outlined.Notifications, contentDescription = "动态")
                                }
                            },
                            label = { Text("动态") },
                        )
                        NavigationBarItem(
                            selected = currentTab == HomeTab.Settings,
                            onClick = { selectTab(HomeTab.Settings) },
                            colors = navColors,
                            icon = { Icon(Icons.Outlined.Settings, contentDescription = "设置") },
                            label = { Text("设置") },
                        )
                        if (!inDirectoryDetail) {
                            Button(
                                onClick = {
                                    newWindowRequest = null
                                    showQuickNewWindow = true
                                },
                                shape = RoundedCornerShape(14.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 12.dp),
                                modifier = Modifier.padding(end = 12.dp),
                            ) {
                                Icon(Icons.Default.Add, contentDescription = "新任务")
                                if (androidx.compose.ui.platform.LocalDensity.current.fontScale < 1.25f) Text("新任务")
                            }
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            val safeModeActive by app.hapi.companion.feature.settings.AppDiagnosticsLog.safeModeActive.collectAsState()
            val localAppGraph = app.hapi.companion.di.LocalAppGraph.current
            if (safeModeActive) {
                Surface(
                    color = MaterialTheme.colorScheme.errorContainer,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "应用多次意外退出，已进入安全模式并暂停后台运行和灵动岛。",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(
                                onClick = {
                                    val log = app.hapi.companion.feature.settings.AppDiagnosticsLog.readSavedCrashLog(homeContext)
                                        .ifBlank { "暂无崩溃记录" }
                                    val cm = homeContext.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                                    cm.setPrimaryClip(android.content.ClipData.newPlainText("AnyHarness Crash Log", log))
                                    android.widget.Toast.makeText(homeContext, "已复制崩溃日志", android.widget.Toast.LENGTH_SHORT).show()
                                },
                            ) {
                                Text("复制崩溃日志")
                            }
                            TextButton(
                                onClick = {
                                    localAppGraph.resumeFromSafeMode()
                                    android.widget.Toast.makeText(homeContext, "已退出安全模式", android.widget.Toast.LENGTH_SHORT).show()
                                },
                            ) {
                                Text("恢复正常")
                            }
                        }
                    }
                }
            }
            connectionChrome?.let { chrome ->
                GlobalConnectionBanner(
                    chrome = chrome,
                    onRetry = hubGraph?.let { hub -> { hub.reprobeNetworkAndReconnect() } },
                )
            }
            if (hubGraph != null) {
                KeepAliveHomeTabs(
                    currentTab = currentTab,
                    workbench = {
                        WorkbenchTab(
                            hub = hubGraph,
                            connectedEpoch = globalSseState?.connectedEpoch?.takeIf { hostOnline && currentTab == HomeTab.Workbench },
                            searchQuery = if (currentTab == HomeTab.Workbench) homeSearchQuery else "",
                            onOpenSession = onOpenSession,
                            onNewInDirectory = { row ->
                                val machineId = row.metadata?.machineId
                                val path = row.metadata?.path
                                if (!machineId.isNullOrBlank() && !path.isNullOrBlank()) {
                                    newWindowRequest = DirectoryCandidate(
                                        machineId, path, displayNameForPath(path), hostLabel, preferredAgent = row.metadata?.flavor,
                                    )
                                    showQuickNewWindow = true
                                }
                            },
                            onWatchSession = { id -> watchSessionId = id },
                            onShowSnackbar = ::showUndoSnackbar,
                            modifier = Modifier.fillMaxSize(),
                        )
                    },
                    directories = {
                        DirectoriesTab(
                            hub = hubGraph,
                            searchQuery = if (currentTab == HomeTab.Directories) homeSearchQuery else "",
                            selectedDirectoryKey = selectedDirectoryKey,
                            onSelectDirectoryKey = { selectedDirectoryKey = it },
                            onOpenSession = onOpenSession,
                            onWatchSession = { id -> watchSessionId = id },
                            onNewWindowInDirectory = { machineId, path, displayName ->
                                newWindowRequest = DirectoryCandidate(machineId, path, displayName, hostLabel)
                                showQuickNewWindow = true
                            },
                            onShowSnackbar = ::showUndoSnackbar,
                            modifier = Modifier.fillMaxSize(),
                        )
                    },
                    activity = {
                        SessionNavigator(
                            hubGraph, if (currentTab == HomeTab.Activity) homeSearchQuery else "", null, onOpenSession,
                            visible = currentTab == HomeTab.Activity,
                        )
                    },
                    settings = {
                        UnifiedSettingsTab(
                            activeHubUrl = activeHubUrl,
                            pairedHubs = pairedHubs,
                            hostLabel = hostLabel,
                            hostOnline = hostOnline,
                            deviceId = deviceId,
                            onSwitchHub = onSwitchHub,
                            onPairAnotherHub = onPairAnotherHub,
                            onSignOut = { showSignOutConfirm = true },
                            onOpenUsage = { onOpenUsage?.invoke() },
                            onOpenStorage = { onOpenStorage?.invoke() },
                            hubGraph = hubGraph,
                            modifier = Modifier.fillMaxSize(),
                        )
                    },
                )
            }
        }
    }

    if (hubGraph != null && showQuickNewWindow) {
        QuickNewWindowSheet(
            hub = hubGraph,
            initial = newWindowRequest,
            initialAgent = newWindowRequest?.preferredAgent ?: selectedFlavors.singleOrNull(),
            onDismiss = { showQuickNewWindow = false; newWindowRequest = null },
            onCreated = onOpenSession,
            onOpenAdvancedForm = onNewSession,
        )
    }

    if (hubGraph != null) {
        watchSessionId?.let { id ->
            TaskWatchDialog(hubGraph.hubUrl, id, null) { watchSessionId = null }
        }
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

/**
 * Lazy-mount keep-alive host for the primary home tabs:
 * Each tab composes once on first visit and stays alive in composition so switching tabs
 * never destroys subtrees or re-triggers disk cache / SharedPreferences / diagnostic scans.
 * Only the active tab is measured and placed on screen, eliminating offscreen draw & touch cost.
 */
@Composable
private fun KeepAliveHomeTabs(
    currentTab: HomeTab,
    workbench: @Composable () -> Unit,
    directories: @Composable () -> Unit,
    activity: @Composable () -> Unit,
    settings: @Composable () -> Unit,
) {
    var mountedWorkbench by remember { mutableStateOf(false) }
    var mountedDirectories by remember { mutableStateOf(false) }
    var mountedActivity by remember { mutableStateOf(false) }
    var mountedSettings by remember { mutableStateOf(false) }
    when (currentTab) {
        HomeTab.Workbench -> mountedWorkbench = true
        HomeTab.Directories -> mountedDirectories = true
        HomeTab.Activity -> mountedActivity = true
        HomeTab.Settings -> mountedSettings = true
    }

    val entries = buildList<Pair<HomeTab, @Composable () -> Unit>> {
        if (mountedWorkbench) add(HomeTab.Workbench to workbench)
        if (mountedDirectories) add(HomeTab.Directories to directories)
        if (mountedActivity) add(HomeTab.Activity to activity)
        if (mountedSettings) add(HomeTab.Settings to settings)
    }
    val activeIndex = entries.indexOfFirst { it.first == currentTab }.coerceAtLeast(0)

    androidx.compose.ui.layout.Layout(
        modifier = Modifier.fillMaxSize(),
        content = {
            entries.forEach { (tab, content) ->
                androidx.compose.runtime.key(tab) {
                    androidx.compose.foundation.layout.Box(modifier = Modifier.fillMaxSize()) {
                        content()
                    }
                }
            }
        },
    ) { measurables, constraints ->
        val placeable = measurables.getOrNull(activeIndex)?.measure(constraints)
        layout(constraints.maxWidth, constraints.maxHeight) {
            placeable?.placeRelative(0, 0)
        }
    }
}
