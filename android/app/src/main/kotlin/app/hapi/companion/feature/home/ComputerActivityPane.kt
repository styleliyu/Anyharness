package app.hapi.companion.feature.home

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.PersistableBundle
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.HubGraph
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.data.api.ApiError
import app.hapi.data.auth.JwtPeek
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.protocol.wire.AgentActivityResponse
import app.hapi.protocol.wire.SessionSummary
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

internal enum class ActivityRange(val title: String) {
    DAY("近 24 小时"),
    WEEK("近 7 天"),
}

@Composable
internal fun ComputerActivityPane(
    hub: HubGraph,
    query: String,
    visible: Boolean,
    onSelect: (String) -> Unit,
) {
    val namespace by key(hub) { hub.namespace.collectAsState() }
    val account = namespace
    if (account.isNullOrBlank()) {
        ReviewNotice("连接电脑并核对账号后，可查看执行记录。")
        return
    }
    key(hub, account) {
        val context = LocalContext.current
        val epoch = if (visible) {
            hub.sseEngine.connectionState(SseSubscriptionKey.Global).collectAsState().value.connectedEpoch
        } else null
        val sessions = if (visible) hub.sessionStore.sessions.collectAsState().value else emptyList()
        fun sameAccount() = hub.scope.isActive && hub.namespace.value == account &&
            hub.session.authenticator.currentJwt()?.let { JwtPeek.peek(it)?.ns } == account

        ComputerActivityBrowser(
            query, visible, epoch, sessions,
            sameAccount = ::sameAccount,
            load = { range ->
                if (range == ActivityRange.DAY) hub.session.api.getAgentActivity()
                else {
                    val now = System.currentTimeMillis()
                    hub.session.api.getAgentActivity(now - 7L * 24 * 60 * 60 * 1_000, now)
                }
            },
            open = { row ->
                val session = hub.sessionStore.sessions.value.firstOrNull { it.id == row.id }
                if (sameAccount() && row.canOpen(session)) {
                    onSelect(row.id)
                    true
                } else false
            },
            copyHandoff = { clip -> context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip) },
        )
    }
}

@Composable
internal fun ComputerActivityBrowser(
    query: String,
    visible: Boolean,
    connectedEpoch: Long?,
    sessions: List<SessionSummary>,
    sameAccount: () -> Boolean,
    load: suspend (ActivityRange) -> AgentActivityResponse,
    open: (ComputerWindow) -> Boolean,
    copyHandoff: (ClipData) -> Unit,
) {
    var range by rememberSaveable { mutableStateOf(ActivityRange.DAY) }
    var order by rememberSaveable { mutableStateOf(ActivityOrder.RECENT) }
    var waitingOnly by rememberSaveable { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }
    var snapshot by remember(range) { mutableStateOf<ComputerActivity?>(null) }
    var problem by remember(range) { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var directory by remember(range, visible, refresh) { mutableStateOf<ActivityDirectory?>(null) }
    var selectedId by remember(range, query, visible, order, waitingOnly, directory) { mutableStateOf<String?>(null) }
    val offline = connectedEpoch == null

    LaunchedEffect(range, visible, connectedEpoch, refresh) {
        loading = false
        if (!visible || offline) return@LaunchedEffect
        loading = true
        problem = null
        try {
            val result = withContext(Dispatchers.Default) {
                check(sameAccount())
                load(range).computerActivity()
            }
            ensureActive()
            check(sameAccount())
            snapshot = result
            directory = null
            if (selectedId != null && result.windows.none { it.id == selectedId }) selectedId = null
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            ensureActive()
            val status = (failure as? ApiError)?.status
            val changed = !sameAccount() || status == 401 || status == 403
            if (changed) {
                snapshot = null
                selectedId = null
                directory = null
            }
            problem = when {
                changed -> "无法核对账号，请重新连接电脑。"
                status == 404 -> "电脑端暂不支持查询执行记录，请先更新电脑端。"
                snapshot != null -> "刷新失败，以下为上次查询结果。"
                else -> "未能获取电脑记录，请重试。"
            }
        } finally {
            if (isActive) loading = false
        }
    }

    val current = snapshot
    val selection = remember(current, query, order, waitingOnly, directory) {
        current?.select(query, order, waitingOnly, directory)
    }
    val rows = selection?.windows.orEmpty()
    val selected = selectedId?.let { id -> rows.firstOrNull { it.id == id } }
    var preview by remember(selection, query, range, visible, connectedEpoch, refresh) { mutableStateOf(false) }
    fun verifyTarget(): Boolean {
        if (sameAccount()) return true
        snapshot = null
        selectedId = null
        directory = null
        problem = "无法核对账号，请重新连接电脑。"
        return false
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                ActivityRange.entries.forEach { period ->
                    FilterChip(
                        selected = period == range, onClick = { range = period }, enabled = !offline,
                        label = { Text(period.title) }, colors = hapiFilterChipColors(),
                    )
                }
            }
            IconButton(enabled = !offline && !loading, onClick = { refresh++ }) {
                Icon(Icons.Default.Refresh, contentDescription = "刷新电脑记录")
            }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        val notice = when {
            offline && current == null -> "电脑未连接，连接后可查看执行记录。"
            offline -> "电脑已断开，以下为上次查询结果。"
            problem != null -> problem
            loading && current == null -> "正在读取电脑记录…"
            else -> null
        }
        val list = key(range, query, order, waitingOnly, directory) { rememberLazyListState() }
        LazyColumn(state = list, contentPadding = PaddingValues(bottom = 16.dp)) {
            if (notice != null) item { ReviewNotice(notice) }
            if (current != null && current.windows.isNotEmpty()) item {
                ActivityFilters(order, waitingOnly, onOrder = { order = it }, onWaiting = { waitingOnly = it })
                directory?.let { focus ->
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            listOfNotNull(focus.machine, focus.name ?: "所选目录").joinToString(" · "),
                            modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        )
                        TextButton(onClick = { directory = null }) { Text("全部目录") }
                    }
                }
            }
            if (current != null && selection != null) item {
                when {
                    current.windows.isEmpty() -> ReviewNotice("这段时间没有执行记录。")
                    directory != null && rows.isEmpty() -> ReviewNotice("此目录没有符合条件的窗口，可切换到全部目录。")
                    waitingOnly && rows.isEmpty() -> ReviewNotice("当前范围没有等待记录，可取消「仅有等待」或调整搜索。")
                    rows.isEmpty() -> ReviewNotice("没有匹配的电脑记录")
                    else -> ReviewSummary(selection, enabled = !loading) {
                        if (verifyTarget()) preview = true
                    }
                }
            }
            items(rows, key = { it.id }) { row ->
                WindowReviewRow(row) { selectedId = row.id }
                HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
    }
    if (visible && preview && selection != null && rows.isNotEmpty()) {
        ActivityHandoffSheet(selection, remember { sessions }, onDismiss = { preview = false }) { clip ->
            if (verifyTarget()) {
                copyHandoff(clip)
                true
            } else false
        }
    } else if (visible && selected != null) {
        val session = sessions.firstOrNull { it.id == selected.id }
        WindowReviewSheet(
            selected, session, onDismiss = { selectedId = null }, open = open, focused = directory != null,
            onDirectory = { focus ->
                if (verifyTarget()) {
                    selectedId = null
                    directory = focus
                }
            },
        )
    }
}

@Composable
private fun ActivityFilters(
    order: ActivityOrder,
    waitingOnly: Boolean,
    onOrder: (ActivityOrder) -> Unit,
    onWaiting: (Boolean) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        FilterChip(
            selected = waitingOnly, onClick = { onWaiting(!waitingOnly) },
            label = { Text("仅有等待") }, colors = hapiFilterChipColors(),
        )
        Box {
            TextButton(onClick = { expanded = true }) {
                Text(order.label)
                Icon(Icons.Default.KeyboardArrowDown, contentDescription = "切换排序")
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                ActivityOrder.entries.forEach { option ->
                    DropdownMenuItem(
                        text = { Text(option.label) },
                        onClick = { expanded = false; onOrder(option) },
                    )
                }
            }
        }
    }
}

@Composable
private fun ReviewNotice(message: String) {
    Text(
        message, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun ReviewSummary(activity: ComputerActivity, enabled: Boolean, onPreview: () -> Unit) {
    val rows = activity.windows
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Surface(
        onClick = onPreview, enabled = enabled,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        shape = RoundedCornerShape(14.dp), color = colors.surfaceContainer,
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "${rows.size} 个窗口 · ${rows.sumOf { it.turns.size }} 轮", Modifier.weight(1f),
                    style = type.titleSmall, fontWeight = FontWeight.SemiBold,
                )
                Text("交接摘要", style = type.labelLarge, color = colors.primary)
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(18.dp), tint = colors.primary)
            }
            Text(
                "执行 ${activityDuration(rows.sumOf { it.executionMs })} · 等待 ${activityDuration(rows.sumOf { it.waitingMs })}",
                style = type.bodyMedium, color = colors.tertiary,
            )
            Text(
                "${formatActivityTime(activity.since)} 至 ${formatActivityTime(activity.until)}",
                style = type.bodySmall, color = colors.onSurfaceVariant,
            )
            Text(
                "按窗口累计，执行时长已扣除有记录的等待。各窗口内的重叠时间只计一次。",
                style = type.bodySmall, color = colors.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun WindowReviewRow(row: ComputerWindow, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    Row(
        Modifier.fillMaxWidth().clickable(onClickLabel = "查看轮次", onClick = onClick)
            .heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AgentFlavorIcon(row.flavor, Modifier.padding(top = 2.dp).size(20.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(row.title, style = type.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                listOfNotNull(
                    formatActivityTime(row.latestAt), agentDisplayName(row.flavor),
                    row.machine, row.directoryName?.takeUnless { it == row.title },
                ).joinToString(" · "),
                style = type.bodySmall, color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
            Text(
                "${row.turns.size} 轮 · 执行 ${activityDuration(row.executionMs)} · 等待 ${activityDuration(row.waitingMs)}",
                style = type.labelMedium, color = colors.tertiary,
            )
        }
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null,
            modifier = Modifier.size(20.dp).align(Alignment.CenterVertically), tint = colors.onSurfaceVariant,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ActivityHandoffSheet(
    activity: ComputerActivity,
    sessions: List<SessionSummary>,
    onDismiss: () -> Unit,
    onCopy: (ClipData) -> Boolean,
) {
    var hideTitles by remember { mutableStateOf(true) }
    val handoff = remember(activity, sessions, hideTitles) { activity.handoff(sessions, hideTitles) }
    var copyLabel by remember(handoff) { mutableStateOf("复制摘要") }
    val type = MaterialTheme.typography
    val colors = MaterialTheme.colorScheme
    HapiModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.86f).navigationBarsPadding().padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("预览交接摘要", Modifier.weight(1f), style = type.titleMedium)
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
            LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item {
                    Text("窗口标题可能含私人信息，复制前请核对。", style = type.bodySmall, color = colors.onSurfaceVariant)
                    Row(
                        Modifier.fillMaxWidth().toggleable(hideTitles, role = Role.Checkbox) { hideTitles = it }
                            .heightIn(min = 48.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Checkbox(checked = hideTitles, onCheckedChange = null)
                        Text("隐藏窗口标题", style = type.bodyMedium)
                    }
                    HorizontalDivider(color = colors.outlineVariant)
                }
                if (handoff == null) item {
                    Text("摘要过长，无法完整复制。请隐藏标题，或用搜索和时间筛选缩小范围。", color = colors.error, style = type.bodyMedium)
                } else items(handoff.sections) { section ->
                    Text(section, style = type.bodyMedium)
                }
            }
            if (handoff != null) Button(
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                onClick = {
                    copyLabel = try {
                        val clip = ClipData.newPlainText("交接摘要", handoff.text)
                        clip.description.extras = PersistableBundle().apply {
                            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                        }
                        if (onCopy(clip)) "已复制摘要" else "账号已变化，未复制"
                    } catch (_: Exception) {
                        "复制失败，点此重试"
                    }
                },
            ) { Text(copyLabel) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WindowReviewSheet(
    row: ComputerWindow,
    session: SessionSummary?,
    onDismiss: () -> Unit,
    open: (ComputerWindow) -> Boolean,
    focused: Boolean,
    onDirectory: (ActivityDirectory?) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    var failed by remember(row.id) { mutableStateOf(false) }
    var showPath by remember(row.id, row.path) { mutableStateOf(false) }
    HapiModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.86f).navigationBarsPadding()) {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("执行轮次 · ${row.turns.size}", Modifier.weight(1f), style = type.titleMedium)
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
            LazyColumn(
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item {
                    Text(row.title, style = type.titleSmall, fontWeight = FontWeight.SemiBold)
                    Text(
                        listOfNotNull(agentDisplayName(row.flavor), row.machine, row.directoryName?.takeUnless { it == row.title })
                            .joinToString(" · "),
                        style = type.bodySmall, color = colors.onSurfaceVariant,
                    )
                    if (showPath) row.path?.let { Text(it, style = type.bodySmall, color = colors.onSurfaceVariant) }
                    Row {
                        if (row.path != null) {
                            TextButton(onClick = { showPath = !showPath }) {
                                Text(if (showPath) "收起路径" else "完整路径")
                            }
                        }
                        row.directory?.let { directory ->
                            TextButton(onClick = { onDirectory(if (focused) null else directory) }) {
                                Text(if (focused) "查看全部目录" else "只看此目录")
                            }
                        }
                    }
                }
                items(row.turns) { turn ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        HorizontalDivider(color = colors.outlineVariant)
                        Text(turn.timeLabel(), style = type.labelLarge, color = colors.tertiary)
                        Text("${turn.source} · ${turn.ending}", style = type.bodyMedium)
                        val wait = if (turn.waitingMs == 0L) ""
                            else " · 等待${turn.waitKinds.joinToString("、")} ${activityDuration(turn.waitingMs)}"
                        Text("执行 ${activityDuration(turn.executionMs)}$wait", style = type.bodySmall, color = colors.onSurfaceVariant)
                    }
                }
            }
            when {
                session?.metadata?.lifecycleState == "archived" -> ReviewNotice("窗口已归档，仅可回顾。")
                failed -> ReviewNotice("窗口或账号已变化，请返回后刷新。")
                !row.canOpen(session) -> ReviewNotice("当前列表中找不到原窗口，仅可回顾。")
                else -> Button(
                    onClick = { if (open(row)) onDismiss() else failed = true },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                ) { Text("打开窗口") }
            }
        }
    }
}

private val turnStamp = DateTimeFormatter.ofPattern("M月d日 HH:mm:ss")
private val turnTime = DateTimeFormatter.ofPattern("HH:mm:ss")

private fun ComputerTurn.timeLabel(): String {
    val zone = ZoneId.systemDefault()
    val from = Instant.ofEpochMilli(start).atZone(zone)
    val to = Instant.ofEpochMilli(end).atZone(zone)
    val endFormat = if (from.toLocalDate() == to.toLocalDate()) turnTime else turnStamp
    return "${from.format(turnStamp)} – ${to.format(endFormat)}"
}
