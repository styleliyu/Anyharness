package app.hapi.companion

import android.content.Context
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.view.OneShotPreDrawListener
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.navigation
import androidx.navigation.compose.rememberNavController
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.navArgument
import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.HubGraph
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.di.viewModelFactory
import app.hapi.companion.feature.chat.ChatMedia
import app.hapi.companion.feature.chat.ChatHost
import app.hapi.companion.feature.chat.ChatViewModel
import app.hapi.companion.feature.chat.attachments.AttachmentPreparer
import app.hapi.companion.feature.chat.blocks.fetchGeneratedMediaFile
import app.hapi.companion.feature.files.ApiFilesGateway
import app.hapi.companion.feature.files.FileViewerScreen
import app.hapi.companion.feature.files.FileViewerStrings
import app.hapi.companion.feature.files.FileViewerViewModel
import app.hapi.companion.feature.files.rememberFileWorkspace
import app.hapi.companion.feature.files.currentFileWorkspace
import app.hapi.companion.feature.files.FilesScreen
import app.hapi.companion.feature.files.FilesStrings
import app.hapi.companion.feature.files.FilesViewModel
import app.hapi.companion.feature.files.ViewerMode
import app.hapi.companion.feature.home.HomeScreen
import app.hapi.companion.feature.newsession.ApiNewSessionGateway
import app.hapi.companion.feature.newsession.isCurrentLaunchAccount
import app.hapi.companion.feature.newsession.launchAccount
import app.hapi.companion.feature.newsession.NewSessionPrefs
import app.hapi.companion.feature.newsession.NewSessionScreen
import app.hapi.companion.feature.newsession.NewSessionStrings
import app.hapi.companion.feature.newsession.NewSessionViewModel
import app.hapi.companion.feature.pairing.ManualEntryScreen
import app.hapi.companion.feature.pairing.PairingScreen
import app.hapi.companion.feature.pairing.PairingUiState
import app.hapi.companion.feature.pairing.PairingViewModel
import app.hapi.companion.feature.pairing.QrScanScreen
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.share.ShareScreen
import app.hapi.companion.feature.share.ShareSessionGateway
import app.hapi.companion.feature.share.ShareTarget
import app.hapi.companion.feature.share.ShareTargetController
import app.hapi.companion.feature.settings.StorageScreen
import app.hapi.companion.feature.settings.StorageViewModel
import app.hapi.companion.feature.settings.UsageScreen
import app.hapi.companion.feature.settings.UsageViewModel
import app.hapi.data.auth.AuthTerminalReason
import app.hapi.protocol.wire.HarnessTask
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.cancellation.CancellationException

object Routes {
    const val HOME = "home"
    const val SHARE = "share/{requestId}"
    fun share(requestId: String) = "share/$requestId"

    /** Read-only chat (B-M2d2). */
    const val CHAT = "chat/{sessionId}"

    fun chat(sessionId: String) = "chat/$sessionId"

    /** Session files browser (B-M4c): Changes / Browse / Search tabs. */
    const val FILES = "chat/{sessionId}/files"

    fun files(sessionId: String) = "chat/$sessionId/files"

    /**
     * File viewer (B-M4c). `path` is base64url (no padding) so slashes and
     * specials survive the route pattern — the web twin does the same
     * (`encodeBase64` in `files.tsx`). `staged` picks the diff side, `mode`
     * (`diff`/`file`) the initial mode, `line` a citation line hint.
     */
    const val FILE_VIEWER = "chat/{sessionId}/file?path={path}&staged={staged}&mode={mode}&line={line}&originalPath={originalPath}"

    fun fileViewer(
        sessionId: String,
        path: String,
        staged: Boolean? = null,
        mode: String? = null,
        line: Int? = null,
        originalPath: String? = null,
    ): String = buildString {
        append("chat/").append(sessionId).append("/file?path=").append(encodeFilePath(path))
        staged?.let { append("&staged=").append(it) }
        mode?.let { append("&mode=").append(it) }
        line?.let { append("&line=").append(it) }
        originalPath?.let { append("&originalPath=").append(encodeFilePath(it)) }
    }

    fun encodeFilePath(path: String): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(path.toByteArray(Charsets.UTF_8))

    fun decodeFilePath(encoded: String): String? = try {
        String(Base64.getUrlDecoder().decode(encoded), Charsets.UTF_8)
    } catch (_: IllegalArgumentException) {
        null
    }

    /** New-session form (B-M3d); optional machine preselect. */
    const val NEW_SESSION = "newSession?machineId={machineId}"

    fun newSession(machineId: String? = null) =
        if (machineId == null) "newSession" else "newSession?machineId=$machineId"

    /** Nested pairing graph (landing ⇄ scan ⇄ manual share one ViewModel). */
    const val PAIRING = "pairing"
    const val PAIRING_LANDING = "pairing/landing"
    const val PAIRING_SCAN = "pairing/scan"
    const val PAIRING_MANUAL = "pairing/manual"

    /** Subpage dashboards reachable from the unified Settings tab. */
    const val SETTINGS_USAGE = "settings/usage"
    const val SETTINGS_STORAGE = "settings/storage"
}

@Composable
private fun WorkspaceLoading() {
    Surface(Modifier.fillMaxSize()) {
        Box(contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
        }
    }
}

/**
 * Root navigation: `pairing` (start when no active hub) ⇄ `home` (session
 * list) → `chat/{sessionId}`. Reacts to the graph's cross-cutting flows —
 * terminal auth events and active-hub removal route back to pairing (with an
 * explanatory banner), pending `hapicompanion://bind` deep links route to the
 * pairing confirm card, and a hub switch pops any open chat (its session
 * belongs to the previous hub).
 */
@Composable
fun HapiNavigation() {
    val graph = LocalAppGraph.current
    val ready by graph.ready.collectAsState()
    if (!ready) {
        WorkspaceLoading()
        return
    }

    val navController = rememberNavController()
    val registryState by graph.hubRegistry.state.collectAsState()
    val observedGraph by graph.activeHubGraph.collectAsState()
    val activeHubGraph by rememberUpdatedState(observedGraph?.takeIf {
        it.hubUrl == registryState.activeHubUrl && it.pairingRevision == registryState.pairingRevision
    })
    // A loading frame may be drawn before the paired workspace is ready.
    activeHubGraph?.let { hub ->
        val view = LocalView.current
        LifecycleStartEffect(hub, view) {
            val owner = Any()
            val keepAlive = graph.automaticKeepAlive
            keepAlive.windowStarted(owner)
            val listener = OneShotPreDrawListener.add(view) {
                view.post { keepAlive.windowDrawn(owner) }
            }
            onStopOrDispose {
                listener.removeListener()
                keepAlive.windowStopped(owner)
            }
        }
    }
    val shares by graph.shareInbox.batches.collectAsState()
    val pendingShare = shares.firstOrNull()
    val shareIntakeFailed by graph.shareIntakeFailed.collectAsState()
    val currentEntry by navController.currentBackStackEntryAsState()
    val navigationScope = rememberCoroutineScope()
    val composedChat = remember { mutableStateOf<ComposedChat?>(null) }
    val startDestination = remember {
        if (graph.hubRegistry.activeHubUrl == null) Routes.PAIRING else Routes.HOME
    }

    // Silent re-auth gave up for good: back to pairing, with the reason.
    val terminalContext = LocalContext.current
    suspend fun switchHub(url: String) = terminalContext.changeLocalPairing("切换电脑") {
        graph.hubRegistry.setActiveHub(url)
    }
    LaunchedEffect(navController, terminalContext) {
        graph.authTerminals.collect { terminal ->
            if (terminal.hubUrl == graph.hubRegistry.activeHubUrl) {
                graph.pairingNotice.value = terminalContext.getString(terminalNoticeRes(terminal.reason))
                navController.navigateClearingBackStack(Routes.PAIRING)
            }
        }
    }

    // A bind deep link arrived (cold start or onNewIntent): surface the
    // pairing screen; the landing destination consumes the link itself.
    val pendingBind by graph.pendingBindLink.collectAsState()
    LaunchedEffect(pendingBind) {
        if (pendingBind != null && navController.currentDestination?.route != Routes.PAIRING_LANDING) {
            navController.navigateClearingBackStack(Routes.PAIRING)
        }
    }

    // Notification navigation remains bound while the active HubGraph changes.
    val pendingOpenSession by graph.pendingOpenSession.collectAsState()
    LaunchedEffect(pendingOpenSession, activeHubGraph, registryState.activeHubUrl) {
        val target = pendingOpenSession ?: return@LaunchedEffect
        if (registryState.activeHubUrl != target.hubUrl || activeHubGraph?.hubUrl != target.hubUrl) return@LaunchedEffect
        graph.pendingOpenSession.value = null
        navController.navigate(Routes.chat(target.sessionId)) {
            popUpTo(Routes.HOME)
            launchSingleTop = true
        }
    }

    // Last hub signed out (or roster wiped): nothing to show but pairing.
    // Any other active-hub change invalidates an open chat (old hub's session).
    LaunchedEffect(registryState.activeHubUrl, registryState.pairingRevision) {
        val activeHubUrl = registryState.activeHubUrl
        if (activeHubUrl == null) {
            val onPairing = navController.currentDestination
                ?.hierarchy?.any { it.route == Routes.PAIRING } == true
            if (!onPairing) {
                navController.navigateClearingBackStack(Routes.PAIRING)
            }
        } else if (
            pendingOpenSession?.hubUrl != activeHubUrl &&
            navController.currentDestination?.route in
                setOf(Routes.CHAT, Routes.FILES, Routes.FILE_VIEWER)
        ) {
            navController.popBackStack(Routes.HOME, inclusive = false)
        }
    }

    // Pending payloads outlive pairing and HubGraph replacement. A target is
    // persisted before navigation, so process restoration follows the same path.
    LaunchedEffect(pendingShare?.id, pendingShare?.target, shares.size, currentEntry, activeHubGraph, registryState.activeHubUrl) {
        val share = pendingShare ?: return@LaunchedEffect
        if (shares.size > 1 || currentEntry == null) return@LaunchedEffect
        if (currentEntry?.destination?.hierarchy?.any { it.route == Routes.PAIRING } == true) return@LaunchedEffect
        val hubUrl = registryState.activeHubUrl
        if (hubUrl == null) {
            navController.navigateClearingBackStack(Routes.PAIRING)
            return@LaunchedEffect
        }
        val target = share.target
        if (target != null) {
            if (target.hubUrl !in registryState.hubs) {
                graph.runShareAction { graph.shareInbox.clearTarget(share.id) }
                return@LaunchedEffect
            }
            if (hubUrl != target.hubUrl) {
                if (!switchHub(target.hubUrl)) {
                    // Keep the shared files available in the picker so the user can retry.
                    graph.runShareAction { graph.shareInbox.clearTarget(share.id) }
                }
                return@LaunchedEffect
            }
            if (activeHubGraph?.hubUrl != hubUrl) return@LaunchedEffect
            if (currentEntry?.arguments?.getString("sessionId") == target.sessionId) return@LaunchedEffect
            // In particular, return to the very same chat holder when sharing
            // to the chat that was already open: preserve its attachment tray.
            if (!navController.popBackStack(Routes.chat(target.sessionId), inclusive = false)) {
                navController.navigate(Routes.chat(target.sessionId)) {
                    popUpTo(Routes.HOME)
                    launchSingleTop = true
                }
            }
        } else if (currentEntry?.destination?.route != Routes.SHARE ||
            currentEntry?.arguments?.getString("requestId") != share.id) {
            graph.runShareAction {
                composedChat.value?.takeIf { it.hubUrl == hubUrl }?.viewModel?.persistComposerDraft()
            }
            navController.navigate(Routes.share(share.id)) {
                if (currentEntry?.destination?.route == Routes.SHARE) popUpTo(Routes.SHARE) { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    if (shareIntakeFailed) {
        AlertDialog(
            onDismissRequest = { graph.shareIntakeFailed.value = false },
            title = { Text(stringResource(R.string.share_error_title)) },
            text = { Text(stringResource(R.string.share_receive_failed)) },
            confirmButton = { TextButton(onClick = { graph.shareIntakeFailed.value = false }) {
                Text(stringResource(R.string.share_ok))
            } },
        )
    } else if (shares.size > 1) {
        AlertDialog(
            onDismissRequest = { navigationScope.launch { graph.runShareAction {
                shares.firstOrNull()?.let { graph.shareInbox.keepOnly(it.id) }
            } } },
            title = { Text(stringResource(R.string.share_replace_title)) },
            text = { Text(stringResource(R.string.share_replace_message)) },
            confirmButton = { TextButton(onClick = {
                navigationScope.launch { graph.runShareAction {
                    shares.lastOrNull()?.let { graph.shareInbox.keepOnly(it.id) }
                } }
            }) { Text(stringResource(R.string.share_replace_current)) } },
            dismissButton = { TextButton(onClick = {
                navigationScope.launch { graph.runShareAction {
                    shares.firstOrNull()?.let { graph.shareInbox.keepOnly(it.id) }
                } }
            }) { Text(stringResource(R.string.share_keep_current)) } },
        )
    }

    NavHost(navController = navController, startDestination = startDestination) {
        composable(Routes.SHARE, arguments = listOf(navArgument("requestId") { type = NavType.StringType })) { entry ->
            val batch = shares.find { it.id == entry.arguments?.getString("requestId") } ?: return@composable
            val hubGraph = activeHubGraph ?: return@composable
            val holder = viewModel<ShareViewModelHolder>(factory = viewModelFactory { ShareViewModelHolder() })
            val models = holder.forHub(hubGraph)
            val selection by models.target.state.collectAsState()
            LaunchedEffect(selection.resolvedSessionId, batch.id, hubGraph) {
                val sessionId = selection.resolvedSessionId ?: return@LaunchedEffect
                val active = graph.hubRegistry.state.value
                if (active.activeHubUrl != hubGraph.hubUrl || active.pairingRevision != hubGraph.pairingRevision ||
                    graph.activeHubGraph.value !== hubGraph) return@LaunchedEffect
                try {
                    graph.shareInbox.setTarget(batch.id, ShareTarget(hubGraph.hubUrl, sessionId))
                    models.target.consumed()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    graph.shareIntakeFailed.value = true
                }
            }
            ShareScreen(
                batch = batch, hubUrl = hubGraph.hubUrl, pairedHubs = registryState.hubs,
                sessions = models.sessions, target = models.target,
                onSwitchHub = { hub -> navigationScope.launch { switchHub(hub) } },
                onRetryFile = { id -> navigationScope.launch { graph.runShareAction { graph.shareInbox.retry(batch.id, id) } } },
                onRemoveFile = { id -> navigationScope.launch { graph.runShareAction { graph.shareInbox.removeFile(batch.id, id) } } },
                onCancel = { navigationScope.launch { graph.runShareAction {
                    graph.shareInbox.discard(batch.id)
                    navController.popBackStack()
                } } },
            )
        }
        composable(Routes.HOME) {
            val activeHubUrl = registryState.activeHubUrl
            val hubGraph = activeHubGraph
            if (activeHubUrl == null || hubGraph == null) {
                WorkspaceLoading()
                return@composable
            }
            HomeScreen(
                hubGraph = hubGraph,
                activeHubUrl = activeHubUrl,
                pairedHubs = registryState.hubs,
                onSwitchHub = { hub -> navigationScope.launch { switchHub(hub) } },
                onPairAnotherHub = { navController.navigate(Routes.PAIRING) },
                onSignOut = { navigationScope.launch {
                    terminalContext.changeLocalPairing("移除本机配对") { graph.signOut(activeHubUrl) }
                } },
                onOpenSession = { sessionId -> navController.navigate(Routes.chat(sessionId)) },
                onNewSession = { navController.navigate(Routes.newSession()) },
                onOpenUsage = { navController.navigate(Routes.SETTINGS_USAGE) },
                onOpenStorage = { navController.navigate(Routes.SETTINGS_STORAGE) },
                connectionChrome = hubGraph.connectionChrome,
            )
        }

        composable(Routes.SETTINGS_USAGE) {
            val hubGraph = activeHubGraph ?: return@composable
            val holder = viewModel<UsageViewModelHolder>(
                key = "settingsUsage:${hubGraph.hubUrl}",
                factory = viewModelFactory { UsageViewModelHolder(hubGraph) },
            )
            UsageScreen(
                viewModel = holder.viewModel,
                onBack = { navController.popBackStack() },
            )
        }

        composable(Routes.SETTINGS_STORAGE) {
            val hubGraph = activeHubGraph ?: return@composable
            val holder = viewModel<StorageViewModelHolder>(
                key = "settingsStorage:${hubGraph.hubUrl}",
                factory = viewModelFactory { StorageViewModelHolder(hubGraph) },
            )
            StorageScreen(
                viewModel = holder.viewModel,
                onBack = { navController.popBackStack() },
            )
        }

        composable(
            route = Routes.CHAT,
            arguments = listOf(navArgument("sessionId") { type = NavType.StringType }),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val hubGraph = activeHubGraph ?: return@composable
            val appContext = LocalContext.current.applicationContext
            // Pure SSE-backed native session chat (RL-3: zero periodic HarnessTask HTTP polling).
            val task: HarnessTask? = null

            // Feed the FCM suppress-when-open rule: while this chat is on
            // screen, its session's pushes stay silent (SSE already shows
            // them). The guard on dispose handles enter-before-exit ordering
            // during supersede navigation (chat B composes before A leaves).
            DisposableEffect(sessionId) {
                graph.openChatSessionId.value = sessionId
                onDispose {
                    if (graph.openChatSessionId.value == sessionId) {
                        graph.openChatSessionId.value = null
                    }
                }
            }
            val holder = chatHolder(entry, hubGraph, sessionId)
            DisposableEffect(holder) {
                composedChat.value = ComposedChat(hubGraph.hubUrl, holder.viewModel)
                onDispose {
                    if (composedChat.value?.viewModel === holder.viewModel) composedChat.value = null
                }
            }
            val assignedShare = pendingShare?.takeIf { it.target == ShareTarget(hubGraph.hubUrl, sessionId) }
            val preparer = remember(appContext) { AttachmentPreparer(appContext) }
            LaunchedEffect(holder, assignedShare?.id, shares.size) {
                val batch = assignedShare ?: return@LaunchedEffect
                if (shares.size > 1) return@LaunchedEffect
                try {
                    holder.viewModel.importShare(batch, complete = { failure ->
                        if (failure == null) graph.shareInbox.discard(batch.id)
                        else graph.shareInbox.importFailed(batch.id, failure.fileId, failure.status)
                    }) { file ->
                        preparer.prepare(graph.shareInbox.file(batch.id, file.id), file.filename, file.mimeType, file.id)
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    graph.shareIntakeFailed.value = true
                    graph.runShareAction { graph.shareInbox.clearTarget(batch.id) }
                }
            }
            val closeChat: () -> Unit = { navigationScope.launch { graph.runShareAction {
                assignedShare?.let { graph.shareInbox.discard(it.id) }
                navController.popBackStack()
            } } }
            BackHandler(enabled = assignedShare != null, onBack = closeChat)
            ChatHost(
                viewModel = holder.viewModel,
                media = remember(hubGraph, sessionId, appContext) {
                    ChatMedia(
                        imageLoader = hubGraph.imageLoader,
                        generatedImageUrl = { imageId ->
                            hubGraph.generatedImageUrl(sessionId, imageId)
                        },
                        // Non-image generated media (video/audio/file): same
                        // endpoint, same authed client (JWT + silent 401
                        // re-auth + ETag disk cache) as the image loader.
                        fetchGeneratedMedia = { url, imageId, fileName ->
                            fetchGeneratedMediaFile(
                                hubGraph.session.imageClient,
                                url,
                                appContext.cacheDir,
                                imageId,
                                fileName,
                            )
                        },
                    )
                },
                onBack = closeChat,
                onSwitchSession = if (assignedShare != null) null else { target ->
                    if (target != sessionId && navController.currentBackStackEntry == entry &&
                        graph.activeHubGraph.value === hubGraph) {
                        navController.navigate(Routes.chat(target)) {
                            popUpTo(Routes.CHAT) { inclusive = true }
                        }
                    }
                },
                onNavigateToSession = { supersededId ->
                    // Resume/reopen handed the conversation to a different id:
                    // replace this chat entry with the superseding session.
                    navController.navigate(Routes.chat(supersededId)) {
                        popUpTo(Routes.CHAT) { inclusive = true }
                    }
                },
                onOpenFiles = { navController.navigate(Routes.files(sessionId)) },
                onOpenFile = { path, line ->
                    navController.navigate(Routes.fileViewer(sessionId, path, mode = "file", line = line))
                },
                task = task,
                onOpenProjectTask = { item -> item.sessionId?.let { navController.navigate(Routes.chat(it)) } },
                onOpenRequestSession = { id -> navController.navigate(Routes.chat(id)) },
                hub = hubGraph,
            )
        }

        composable(
            route = Routes.FILES,
            arguments = listOf(navArgument("sessionId") { type = NavType.StringType }),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val hubGraph = activeHubGraph ?: return@composable
            val filesContext = LocalContext.current
            val workspace = rememberFileWorkspace(hubGraph, sessionId)
            val holder = viewModel<FilesViewModelHolder>(
                key = "files:${hubGraph.pairingRevision}:${hubGraph.hubUrl}:$sessionId:${workspace?.cacheScope}",
                factory = viewModelFactory {
                    FilesViewModelHolder(hubGraph, sessionId, filesStrings(filesContext))
                },
            )
            FilesScreen(
                viewModel = holder.viewModel,
                onBack = { navController.popBackStack() },
                onOpenFile = { path, staged, originalPath ->
                    navController.navigate(Routes.fileViewer(sessionId, path, staged = staged, originalPath = originalPath))
                },
            )
        }

        composable(
            route = Routes.FILE_VIEWER,
            arguments = listOf(
                navArgument("sessionId") { type = NavType.StringType },
                navArgument("path") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
                navArgument("staged") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
                navArgument("mode") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
                navArgument("line") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
                navArgument("originalPath") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
            ),
        ) { entry ->
            val sessionId = entry.arguments?.getString("sessionId") ?: return@composable
            val hubGraph = activeHubGraph ?: return@composable
            val encodedPath = entry.arguments?.getString("path") ?: return@composable
            val path = Routes.decodeFilePath(encodedPath) ?: return@composable
            val encodedOriginal = entry.arguments?.getString("originalPath")
            val originalPath = encodedOriginal?.let { Routes.decodeFilePath(it) ?: return@composable }
            val staged = entry.arguments?.getString("staged")?.toBooleanStrictOrNull()
            val mode = when (entry.arguments?.getString("mode")) {
                "diff" -> ViewerMode.DIFF
                "file" -> ViewerMode.FILE
                else -> null
            }
            val line = entry.arguments?.getString("line")?.toIntOrNull()?.takeIf { it > 0 }
            val viewerContext = LocalContext.current
            val workspace = rememberFileWorkspace(hubGraph, sessionId)
            val holder = viewModel<FileViewerViewModelHolder>(
                key = "file:${hubGraph.pairingRevision}:${hubGraph.hubUrl}:$sessionId:${workspace?.cacheScope}:$encodedPath:$staged:$mode:$line:$encodedOriginal",
                factory = viewModelFactory {
                    FileViewerViewModelHolder(
                        hubGraph, sessionId, path, staged, mode, line, originalPath, workspace?.cacheScope,
                        fileViewerStrings(viewerContext),
                        viewerContext.applicationContext,
                    )
                },
            )
            val chat = remember(entry, sessionId) {
                runCatching { navController.getBackStackEntry(Routes.CHAT) }.getOrNull()
                    ?.takeIf { it.arguments?.getString("sessionId") == sessionId }
            }
            val original = chat?.let { chatHolder(it, hubGraph, sessionId).viewModel }
            FileViewerScreen(
                viewModel = holder.viewModel,
                onBack = { navController.popBackStack() },
                onCite = if (original == null || workspace == null) null else { body ->
                    val inserted = navController.currentBackStackEntry === entry &&
                        graph.activeHubGraph.value === hubGraph &&
                        workspace == hubGraph.currentFileWorkspace(sessionId) &&
                        original.insertFileReference(body)
                    if (inserted) navController.popBackStack(Routes.CHAT, inclusive = false)
                    inserted
                },
            )
        }

        composable(
            route = Routes.NEW_SESSION,
            arguments = listOf(
                navArgument("machineId") {
                    type = NavType.StringType
                    nullable = true
                    defaultValue = null
                },
            ),
        ) { entry ->
            val hubGraph = activeHubGraph ?: return@composable
            val machineId = entry.arguments?.getString("machineId")
            val formContext = LocalContext.current
            val namespace by hubGraph.namespace.collectAsState()
            val account = remember(hubGraph, namespace) { namespace?.let { launchAccount(hubGraph) } }
            if (account == null) {
                AlertDialog(
                    onDismissRequest = { navController.popBackStack() },
                    title = { Text("暂时无法确认当前配对") },
                    text = { Text("请检查电脑连接后重试，已保存的草稿会保留在本机。") },
                    confirmButton = { TextButton(onClick = { navController.popBackStack() }) { Text("返回") } },
                )
                return@composable
            }
            val isCurrent = { isCurrentLaunchAccount(graph, hubGraph, account) }
            val holder = viewModel<NewSessionViewModelHolder>(
                key = "newSession:${account.key}:${hubGraph.pairingRevision}:${System.identityHashCode(hubGraph)}",
                factory = viewModelFactory {
                    NewSessionViewModelHolder(
                        hubGraph, graph.newSessionPrefs(hubGraph, account), machineId,
                        newSessionStrings(formContext), formContext.applicationContext, account.namespace, isCurrent,
                    )
                },
            )
            key(holder) {
                NewSessionScreen(
                    viewModel = holder.viewModel,
                    onBack = { navController.popBackStack() },
                    onCreated = { sessionId ->
                        if (isCurrent()) {
                            navController.navigate(Routes.chat(sessionId)) {
                                popUpTo(Routes.HOME)
                                launchSingleTop = true
                            }
                        }
                    },
                )
            }
        }

        navigation(startDestination = Routes.PAIRING_LANDING, route = Routes.PAIRING) {
            composable(Routes.PAIRING_LANDING) { entry ->
                val viewModel = pairingViewModel(navController, entry)
                val state by viewModel.state.collectAsState()
                val prefill by viewModel.prefill.collectAsState()
                val notice by graph.pairingNotice.collectAsState()

                // Consume the deep link into the shared pairing ViewModel.
                LaunchedEffect(pendingBind, currentEntry) {
                    if (currentEntry != entry) return@LaunchedEffect
                    pendingBind?.let { link ->
                        viewModel.prefillFromLink(link)
                        graph.pendingBindLink.compareAndSet(link, null)
                    }
                }
                NavigateHomeOnSuccess(navController, state)

                PairingScreen(
                    state = state,
                    prefill = prefill,
                    notice = notice ?: pendingShare?.let { stringResource(R.string.share_pair_first) },
                    onDismissNotice = {
                        if (notice != null) graph.pairingNotice.value = null
                        else pendingShare?.let { batch -> navigationScope.launch { graph.runShareAction { graph.shareInbox.discard(batch.id) } } }
                    },
                    onScanQr = { navController.navigate(Routes.PAIRING_SCAN) },
                    onManualEntry = { navController.navigate(Routes.PAIRING_MANUAL) },
                    onPairPrefill = viewModel::pairFromPrefill,
                    onSwitchToPrefilledHub = viewModel::switchToPrefilledHub,
                    onDismissPrefill = viewModel::dismissPrefill,
                    onDismissError = viewModel::dismissError,
                )
            }

            composable(Routes.PAIRING_SCAN) { entry ->
                val viewModel = pairingViewModel(navController, entry)
                val state by viewModel.state.collectAsState()
                NavigateHomeOnSuccess(navController, state)

                QrScanScreen(
                    state = state,
                    onPairLink = { link -> viewModel.pair(link.hubUrl, link.accessToken, link.lanUrl) },
                    onManualEntry = { navController.navigate(Routes.PAIRING_MANUAL) },
                    onBack = { navController.popBackStack() },
                    onDismissError = viewModel::dismissError,
                )
            }

            composable(Routes.PAIRING_MANUAL) { entry ->
                val viewModel = pairingViewModel(navController, entry)
                val state by viewModel.state.collectAsState()
                NavigateHomeOnSuccess(navController, state)

                ManualEntryScreen(
                    state = state,
                    onPair = { url, token, lanUrl -> viewModel.pair(url, token, lanUrl) },
                    onBack = { navController.popBackStack() },
                    onDismissError = viewModel::dismissError,
                )
            }
        }
    }
}

private data class ComposedChat(val hubUrl: String, val viewModel: ChatViewModel)

internal suspend fun Context.changeLocalPairing(action: String, change: suspend () -> Boolean): Boolean {
    val message = try {
        if (change()) return true
        "这台电脑已不在配对列表，请重新配对。"
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        "${action}失败，请检查手机存储空间后重试。"
    }
    Toast.makeText(applicationContext, message, Toast.LENGTH_LONG).show()
    return false
}

private suspend fun AppGraph.runShareAction(action: suspend () -> Unit) {
    try {
        action()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        shareIntakeFailed.value = true
    }
}

private data class ShareModels(val sessions: SessionListViewModel, val target: ShareTargetController)

private class ShareViewModelHolder : ViewModel() {
    private var graph: HubGraph? = null
    private var scope: CoroutineScope? = null
    private var models: ShareModels? = null

    fun forHub(hub: HubGraph): ShareModels {
        models?.takeIf { graph === hub }?.let { return it }
        models?.sessions?.stop()
        scope?.cancel()
        val nextScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        scope = nextScope
        graph = hub
        val gateway = object : ShareSessionGateway {
            override suspend fun isActive(sessionId: String) = hub.sessionStore.loadSessionDetail(sessionId).active
            override suspend fun reopen(sessionId: String): String {
                val response = hub.sessionStore.reopenSession(sessionId)
                if (response.sessionId != sessionId) {
                    hub.messageWindows.seed(sessionId, response.sessionId)
                    hub.chatDrafts.move(sessionId, response.sessionId)
                }
                return response.sessionId
            }
        }
        return ShareModels(
            SessionListViewModel(hub.sessionStore, hub.machineStore, hub.lastSeenStore, nextScope, hub.hubUrl),
            ShareTargetController(gateway, nextScope),
        ).also { models = it }
    }

    override fun onCleared() {
        models?.sessions?.stop()
        scope?.cancel()
    }
}

// ------------------------------------------------------ ViewModel holders --

@Composable
private fun chatHolder(entry: NavBackStackEntry, hub: HubGraph, sessionId: String): ChatViewModelHolder =
    viewModel(
        viewModelStoreOwner = entry,
        key = "chat:${hub.pairingRevision}:${hub.hubUrl}:$sessionId",
        factory = viewModelFactory { ChatViewModelHolder(hub, sessionId) },
    )

/** Retain the per-session [ChatViewModel] across configuration changes. */
private class ChatViewModelHolder(
    hubGraph: HubGraph,
    sessionId: String,
) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val viewModel = ChatViewModel(
        sessionId = sessionId,
        api = hubGraph.session.api,
        sessionStore = hubGraph.sessionStore,
        machineStore = hubGraph.machineStore,
        lastSeenStore = hubGraph.lastSeenStore,
        messageWindows = hubGraph.messageWindows,
        sseEngine = hubGraph.sseEngine,
        syncTargets = hubGraph.syncTargets,
        scope = scope,
        drafts = hubGraph.chatDrafts,
    )

    override fun onCleared() {
        // Flush the full input before releasing the session holder.
        viewModel.stop()
        scope.cancel()
    }
}

/** Shell for the files browser (B-M4c); keyed per hub+session. */
private class FilesViewModelHolder(
    hubGraph: HubGraph,
    sessionId: String,
    strings: FilesStrings,
) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val viewModel = FilesViewModel(
        sessionId = sessionId,
        gateway = ApiFilesGateway(hubGraph.session.api),
        scope = scope,
        strings = strings,
    )

    override fun onCleared() {
        scope.cancel()
    }
}

/** Shell for the single-file viewer (B-M4c). */
private class FileViewerViewModelHolder(
    hubGraph: HubGraph,
    sessionId: String,
    path: String,
    staged: Boolean?,
    mode: ViewerMode?,
    line: Int?,
    originalPath: String?,
    cacheScope: String?,
    strings: FileViewerStrings,
    appContext: Context,
) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val viewModel = FileViewerViewModel(
        sessionId = sessionId,
        path = path,
        initialStaged = staged,
        originalPath = originalPath,
        initialMode = mode,
        focusLine = line,
        gateway = ApiFilesGateway(hubGraph.session.api),
        scope = scope,
        strings = strings,
        cacheContext = appContext,
        cacheHubUrl = cacheScope,
    )

    override fun onCleared() {
        scope.cancel()
    }
}

/** Shells for usage/storage dashboards reached from the unified Settings tab. */
private class UsageViewModelHolder(hubGraph: HubGraph) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val viewModel = UsageViewModel(
        gateway = hubGraph.session.api::getUsageSummary,
        scope = scope,
    )

    override fun onCleared() {
        scope.cancel()
    }
}

private class StorageViewModelHolder(hubGraph: HubGraph) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val viewModel = StorageViewModel(
        gateway = hubGraph.session.api::getSqliteStorageUsage,
        scope = scope,
        purgeLegacyGateway = hubGraph.session.api::purgeLegacyMessages,
    )

    override fun onCleared() {
        scope.cancel()
    }
}

/** Shell for the create form (B-M3d); draft persistence survives via prefs. */
private class NewSessionViewModelHolder(
    hubGraph: HubGraph,
    prefs: NewSessionPrefs,
    initialMachineId: String?,
    strings: NewSessionStrings,
    context: Context,
    namespace: String,
    isCurrent: () -> Boolean,
) : ViewModel() {
    private val scope = CoroutineScope(SupervisorJob(hubGraph.scope.coroutineContext[Job]) + Dispatchers.Default)

    val viewModel = NewSessionViewModel(
        gateway = ApiNewSessionGateway(hubGraph.session.api),
        machineStore = hubGraph.machineStore,
        prefs = prefs,
        scope = scope,
        initialMachineId = initialMachineId,
        accountNamespace = namespace,
        isCurrentAccount = isCurrent,
        strings = strings,
        modelDefault = { app.hapi.companion.feature.taskwatch.HarnessPrefs(context).model(it) },
        saveModelDefault = { agent, model -> app.hapi.companion.feature.taskwatch.HarnessPrefs(context).saveModel(agent, model) },
    )

    override fun onCleared() {
        scope.cancel()
    }
}

/**
 * The one [PairingViewModel], scoped to the pairing nav-graph entry so the
 * landing/scan/manual destinations share pairing state and it is cleared as
 * soon as the graph pops.
 */
@Composable
private fun pairingViewModel(
    navController: NavHostController,
    entry: NavBackStackEntry,
): PairingViewModel {
    val graph = LocalAppGraph.current
    val parentEntry = remember(entry) { navController.getBackStackEntry(Routes.PAIRING) }
    return viewModel(
        viewModelStoreOwner = parentEntry,
        factory = viewModelFactory {
            PairingViewModel(
                clientFactory = graph.pairingClientFactory,
                credentialStore = graph.credentialStore,
                registry = graph.hubRegistry,
            )
        },
    )
}

/** Pairing finished: clear any stale notice and land on home, stack reset. */
@Composable
private fun NavigateHomeOnSuccess(navController: NavHostController, state: PairingUiState) {
    val graph = LocalAppGraph.current
    LaunchedEffect(state) {
        if (state is PairingUiState.Success) {
            graph.pairingNotice.value = null
            navController.navigateClearingBackStack(Routes.HOME)
        }
    }
}

private fun NavHostController.navigateClearingBackStack(route: String) {
    navigate(route) {
        popUpTo(0) { inclusive = true }
        launchSingleTop = true
    }
}

/** Why the app fell back to pairing (resolved with a Context at the emit site). */
private fun terminalNoticeRes(reason: AuthTerminalReason): Int = when (reason) {
    AuthTerminalReason.ACCESS_TOKEN_REJECTED -> R.string.pairing_notice_token_revoked
    AuthTerminalReason.RETRY_EXHAUSTED -> R.string.pairing_notice_retry_exhausted
    AuthTerminalReason.MISSING_CREDENTIALS -> R.string.pairing_notice_missing_credentials
}

/** Resource-resolved [FilesStrings] (B-M5a Strings seam). */
private fun filesStrings(context: Context) = FilesStrings(
    gitStatusUnavailable = context.getString(R.string.files_error_git_status),
    unstagedDiffUnavailable = context.getString(R.string.files_error_unstaged_diff),
    stagedDiffUnavailable = context.getString(R.string.files_error_staged_diff),
    unknownError = context.getString(R.string.files_error_unknown),
    listDirectoryFailed = context.getString(R.string.files_error_list),
    searchFailed = context.getString(R.string.files_error_search),
)

/** Resource-resolved [FileViewerStrings] (B-M5a Strings seam). */
private fun fileViewerStrings(context: Context) = FileViewerStrings(
    loadDiffFailed = context.getString(R.string.files_error_load_diff),
    readFileFailed = context.getString(R.string.files_error_read_file),
)

/** Resource-resolved [NewSessionStrings] (B-M5a Strings seam). */
private fun newSessionStrings(context: Context) = NewSessionStrings(
    worktreeMissing = context.getString(R.string.new_session_error_worktree_missing),
    directoryMissing = context.getString(R.string.new_session_error_directory_missing),
    directoryMissingConfirm = context.getString(R.string.new_session_error_directory_missing_confirm),
    createFailed = context.getString(R.string.new_session_error_create),
    codexModelsFailed = context.getString(R.string.new_session_error_codex_models),
    modelsFailedDetail = context.getString(R.string.new_session_error_models_detail),
    worktreeNameInvalid = context.getString(R.string.new_session_error_worktree_name),
    directoryOutsideWorkspaceRoots = context.getString(R.string.new_session_error_directory_outside_workspace_roots),
    directoryLookupFailed = context.getString(R.string.directory_browser_error),
    agentAvailabilityFailed = context.getString(R.string.new_session_error_agent_availability),
    runnerUpgradeRequired = context.getString(R.string.new_session_error_runner_upgrade_required),
    noAvailableAgents = context.getString(R.string.new_session_error_no_available_agents),
    selectedAgentUnavailable = context.getString(R.string.new_session_error_selected_agent_unavailable),
)
