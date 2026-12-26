package app.hapi.companion.feature.chat

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.protocol.chat.VisibleChatBlock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

internal enum class TranscriptSearchMode { CLOSED, RESULTS, READING }

private data class SearchWindow(val revision: Long, val matches: TranscriptMatches)

@Composable
internal fun TranscriptSearchPanel(
    mode: TranscriptSearchMode,
    onMode: (TranscriptSearchMode) -> Unit,
    blocks: List<VisibleChatBlock>,
    inspection: ChatInspectionState,
    transcript: LazyListState,
    reading: TranscriptReadingState,
    jumpingLatest: Boolean,
) {
    val revision = inspection.revision.collectAsState().value
    val reset by inspection.reset.collectAsState()
    val initialReset = remember(inspection) { reset }
    if (reset != initialReset) {
        LaunchedEffect(reset) { onMode(TranscriptSearchMode.CLOSED) }
        return
    }
    var query by rememberSaveable(reset) { mutableStateOf("") }
    var scope by rememberSaveable(reset) { mutableStateOf(TranscriptScope.ALL) }
    val scopeScroll = rememberScrollState()
    var caseSensitive by rememberSaveable(reset) { mutableStateOf(false) }
    var wholeWord by rememberSaveable(reset) { mutableStateOf(false) }
    val options = TranscriptSearchOptions(caseSensitive, wholeWord)
    val needle = if (isTranscriptQueryTooLong(query)) "" else query.trim()
    var selectedId by rememberSaveable(reset, needle, options) { mutableStateOf<String?>(null) }
    var pendingId by remember(reset, needle, scope, options) { mutableStateOf<String?>(null) }
    var settled by remember(needle) { mutableStateOf(false) }
    var window by remember(needle, options, reset) { mutableStateOf<SearchWindow?>(null) }

    // Debounce typing only. Incoming tool updates must not keep restarting the timer.
    LaunchedEffect(needle) {
        if (needle.isNotEmpty()) {
            delay(140)
            settled = true
        }
    }
    LaunchedEffect(settled, needle, options, blocks, revision) {
        if (!settled) return@LaunchedEffect
        val results = withContext(Dispatchers.Default) {
            searchTranscript(blocks, needle, inspection, options) { ensureActive() }
        }
        if (inspection.revision.value == revision) window = SearchWindow(revision, results)
    }

    // Streaming revisions keep the list and its scroll anchor. Only current hits can navigate.
    val canNavigate = !jumpingLatest && window?.revision == revision
    fun choose(hit: TranscriptHit) {
        if (!canNavigate || inspection.revision.value != revision) return
        reading.pause()
        selectedId = hit.id
        pendingId = hit.id
        onMode(TranscriptSearchMode.READING)
    }

    // Resolve after the sheet closes: a history page may have moved the row since the tap.
    LaunchedEffect(pendingId, blocks) {
        val id = pendingId ?: return@LaunchedEffect
        val index = blocks.indexOfFirst { it.stableId == id }
        if (index >= 0) transcript.scrollToItem(transcriptItemIndex(index))
        pendingId = null
    }

    val close = { onMode(TranscriptSearchMode.CLOSED) }
    val matches = window?.matches
    when (mode) {
        TranscriptSearchMode.CLOSED -> Unit
        TranscriptSearchMode.RESULTS -> SearchSheet(
            query = query,
            onQuery = {
                query = boundedTranscriptQuery(it)
                if (it.isEmpty()) scope = TranscriptScope.ALL
            },
            scope = scope,
            scopeScroll = scopeScroll,
            onScope = { scope = if (it == scope) TranscriptScope.ALL else it },
            options = options,
            onOptions = { caseSensitive = it.caseSensitive; wholeWord = it.wholeWord },
            matches = matches,
            selectedId = selectedId,
            jumpingLatest = jumpingLatest,
            canNavigate = canNavigate,
            onSelect = ::choose,
            onClose = close,
        )
        TranscriptSearchMode.READING -> {
            val page = matches?.get(scope)
            val index = page?.hits?.indexOfFirst { it.id == selectedId } ?: -1
            val hit = page?.hits?.getOrNull(index)
            val enabled = canNavigate && !page?.hits.isNullOrEmpty()
            Surface(color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        Modifier.weight(1f).heightIn(min = 48.dp).testTag("chat-search-summary")
                            .semantics { liveRegion = LiveRegionMode.Polite }
                            .clickable(role = Role.Button, onClickLabel = "查看搜索结果") { onMode(TranscriptSearchMode.RESULTS) }
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(
                            when {
                                page == null -> "正在查找…"
                                hit == null -> "消息已更新，查看结果"
                                page.truncated -> "最近 ${index + 1}/${page.hits.size} · ${hit.label}"
                                else -> "${index + 1}/${page.hits.size} · ${hit.label}"
                            },
                            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary,
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                        if (hit != null) SearchExcerpt(hit, compact = true)
                    }
                    IconButton(enabled = enabled, onClick = { page?.adjacent(selectedId, true)?.let(::choose) }) {
                        Icon(Icons.Default.KeyboardArrowUp, contentDescription = "上一条匹配")
                    }
                    IconButton(enabled = enabled, onClick = { page?.adjacent(selectedId, false)?.let(::choose) }) {
                        Icon(Icons.Default.KeyboardArrowDown, contentDescription = "下一条匹配")
                    }
                    IconButton(onClick = close) { Icon(Icons.Default.Close, contentDescription = "关闭搜索") }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchSheet(
    query: String,
    onQuery: (String) -> Unit,
    scope: TranscriptScope,
    scopeScroll: ScrollState,
    onScope: (TranscriptScope) -> Unit,
    options: TranscriptSearchOptions,
    onOptions: (TranscriptSearchOptions) -> Unit,
    matches: TranscriptMatches?,
    selectedId: String?,
    jumpingLatest: Boolean,
    canNavigate: Boolean,
    onSelect: (TranscriptHit) -> Unit,
    onClose: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    val resultFocus = remember { FocusRequester() }
    var focusResult by remember(query, scope, options) { mutableStateOf(false) }
    var typing by remember { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val tooLong = isTranscriptQueryTooLong(query)
    val results = matches?.get(scope)
    val hits = results?.hits.orEmpty()
    val current = hits.indexOfFirst { it.id == selectedId }
    val target = current.coerceAtLeast(0)
    HapiModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        val focusManager = LocalFocusManager.current
        val keyboard = LocalSoftwareKeyboardController.current
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(0.9f).navigationBarsPadding().imePadding().padding(horizontal = 16.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = query, onValueChange = onQuery, singleLine = true,
                    isError = tooLong,
                    label = { Text("搜索已加载的消息", maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    modifier = Modifier.weight(1f).focusRequester(focus).onFocusChanged {
                        typing = it.isFocused
                        if (it.isFocused) focusResult = false
                    }.testTag("chat-search-query"),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    // Let the IME consume candidate-selection keys before it issues a search action.
                    keyboardActions = KeyboardActions(onSearch = {
                        keyboard?.hide()
                        focusManager.clearFocus()
                        focusResult = query.isNotBlank() && !tooLong
                    }),
                    trailingIcon = if (query.isEmpty()) null else {
                        {
                            TextButton(onClick = { onQuery(""); focus.requestFocus() }) { Text("清空") }
                        }
                    },
                    shape = RoundedCornerShape(12.dp),
                )
                IconButton(onClick = onClose) { Icon(Icons.Default.Close, contentDescription = "关闭搜索") }
            }
            LaunchedEffect(Unit) { if (query.isBlank()) focus.requestFocus() }
            LaunchedEffect(scope) { if (scope == TranscriptScope.ALL) scopeScroll.scrollTo(0) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                SearchScopeChip(TranscriptScope.ALL, scope, matches, onScope)
                Row(
                    Modifier.weight(1f).horizontalScroll(scopeScroll),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    TranscriptScope.entries.forEach { item ->
                        if (item != TranscriptScope.ALL) SearchScopeChip(item, scope, matches, onScope)
                    }
                }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(
                    selected = options.caseSensitive,
                    onClick = { onOptions(options.copy(caseSensitive = !options.caseSensitive)) },
                    label = { Text("区分大小写") }, colors = hapiFilterChipColors(),
                )
                FilterChip(
                    selected = options.wholeWord,
                    onClick = { onOptions(options.copy(wholeWord = !options.wholeWord)) },
                    label = { Text("整词") }, colors = hapiFilterChipColors(),
                )
            }
            Text(
                when {
                    tooLong -> "关键词最多 $TRANSCRIPT_QUERY_LIMIT 个字符，请缩短后查找"
                    query.isBlank() -> "输入关键词，可查找消息和工具输入输出"
                    matches == null || results == null -> "正在查找…"
                    results.incomplete && results.total == 0 -> "部分工具内容未查完，其余内容没有匹配项"
                    results.incomplete && results.truncated -> "部分工具内容未查完，显示最近 ${results.hits.size} 条匹配"
                    results.incomplete -> "已找到 ${results.total} 条匹配 · 部分工具内容未查完"
                    results.total == 0 && matches.all.total > 0 -> "${scope.label}中没有匹配，点「全部」查看其他来源"
                    results.hits.isEmpty() -> "已加载的消息中没有匹配项"
                    jumpingLatest -> "正在回到最新消息，请稍候"
                    results.truncated -> "共 ${results.total} 条匹配 · 显示最近 ${results.hits.size} 条"
                    else -> "${results.total} 条匹配 · 点选回到原消息"
                },
                Modifier.padding(vertical = 6.dp).testTag("chat-search-status").semantics {
                    if (!typing && (tooLong || results != null)) liveRegion = LiveRegionMode.Polite
                },
                style = MaterialTheme.typography.labelMedium,
                color = if (tooLong) colors.error else colors.onSurfaceVariant,
            )
            val list = rememberLazyListState()
            LaunchedEffect(query, scope, options) {
                list.scrollToItem(if (options.wholeWord && current >= 0) current + 1 else target)
            }
            val targetId = hits.getOrNull(target)?.id
            LaunchedEffect(focusResult, canNavigate, targetId, target) {
                if (!focusResult || !canNavigate) return@LaunchedEffect
                if (targetId != null) {
                    list.scrollToItem(if (options.wholeWord) target + 1 else target)
                    snapshotFlow { list.layoutInfo.visibleItemsInfo.any { it.key == targetId } }.first { it }
                    if (focusResult) resultFocus.requestFocus()
                }
                focusResult = false
            }
            LazyColumn(state = list, modifier = Modifier.fillMaxWidth().weight(1f)) {
                if (options.wholeWord) item {
                    Text(
                        "连续的汉字、字母、数字、下划线和组合标记视为一个词",
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 6.dp),
                    )
                }
                itemsIndexed(hits, key = { _, hit -> hit.id }) { index, hit ->
                    Column(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("chat-search-hit-" + hit.id)
                            .then(if (index == target) Modifier.focusRequester(resultFocus) else Modifier)
                            .semantics { stateDescription = "第 ${index + 1} 条，当前显示 ${hits.size} 条" }
                            .clickable(enabled = canNavigate, role = Role.Button, onClickLabel = "跳到对应消息") {
                                onSelect(hit)
                            }.padding(vertical = 10.dp),
                    ) {
                        Text(
                            if (hit.id == selectedId) "当前 · ${hit.label}" else hit.label,
                            style = MaterialTheme.typography.labelMedium, color = colors.primary,
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                        SearchExcerpt(hit)
                    }
                    HorizontalDivider(color = colors.outlineVariant)
                }
            }
        }
    }
}

@Composable
private fun SearchScopeChip(
    item: TranscriptScope,
    selected: TranscriptScope,
    matches: TranscriptMatches?,
    onScope: (TranscriptScope) -> Unit,
) {
    val page = matches?.get(item)
    val label = when {
        page == null -> item.label
        page.incomplete -> "${item.label} ${page.total}+"
        else -> "${item.label} ${page.total}"
    }
    FilterChip(
        selected = selected == item, onClick = { onScope(item) },
        label = { Text(label, maxLines = 1) },
        colors = hapiFilterChipColors(),
        modifier = Modifier.testTag("chat-search-scope-" + item.name),
    )
}

@Composable
private fun SearchExcerpt(hit: TranscriptHit, compact: Boolean = false) {
    val colors = MaterialTheme.colorScheme
    Text(
        buildAnnotatedString {
            if (!compact) append(hit.before)
            withStyle(SpanStyle(background = colors.primaryContainer, color = colors.onPrimaryContainer, fontWeight = FontWeight.Bold)) {
                append(hit.match)
            }
            append(hit.after)
        },
        style = if (compact) MaterialTheme.typography.labelSmall else MaterialTheme.typography.bodyMedium,
        maxLines = if (compact) 1 else 3, overflow = TextOverflow.Ellipsis,
    )
}
