package app.hapi.companion.feature.files

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.ui.theme.hapi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun FileSourceReader(
    source: FileContentUiState.Text,
    path: String,
    initialLine: Int?,
    onCite: ((String) -> Boolean)? = null,
    onCopy: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var index by remember(source) { mutableStateOf<FileSourceIndex?>(null) }
    LaunchedEffect(source) {
        index = withContext(Dispatchers.Default) { FileSourceIndex.build(source.text) }
    }
    val document = index
    if (document == null) {
        CircularProgressIndicator(Modifier.padding(16.dp))
    } else {
        key(document) {
            var citation by remember { mutableStateOf<String?>(null) }
            SourceLines(
                document, initialLine, query, { query = it },
                onCopy = { line -> onCopy("$path:$line") },
                onCite = if (onCite == null) null else { line -> citation = "$path:$line" },
            )
            if (onCite != null) citation?.let { position ->
                CitePositionDialog(position, onCite, onDismiss = { citation = null })
            }
        }
    }
}

@Composable
private fun SourceLines(
    document: FileSourceIndex,
    initialLine: Int?,
    query: String,
    onQuery: (String) -> Unit,
    onCopy: (Int) -> Unit,
    onCite: ((Int) -> Unit)?,
) {
    val focusManager = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    var selectedRow by remember { mutableStateOf(document.rowForLine(initialLine ?: 1)) }
    val list = rememberLazyListState(initialFirstVisibleItemIndex = selectedRow?.index ?: 0)
    var jumping by remember { mutableStateOf(false) }
    var matches by remember(query) { mutableStateOf<FileMatches?>(null) }
    var current by remember(query) { mutableIntStateOf(-1) }
    var autoSelect by remember(query) { mutableStateOf(true) }
    val invalid = query.length > FILE_QUERY_LIMIT || '\r' in query || '\n' in query
    val offsets = matches?.offsets.orEmpty()
    val selectedLine = selectedRow?.line

    fun select(row: SourceRow, match: Int = -1) {
        autoSelect = false
        selectedRow = row
        current = match
    }

    LaunchedEffect(query) {
        if (query.isEmpty() || invalid) return@LaunchedEffect
        delay(180)
        val found = withContext(Dispatchers.Default) { document.find(query) }
        matches = found
        if (!autoSelect) return@LaunchedEffect
        found.offsets.firstOrNull()?.let {
            val row = document.rowForOffset(it)
            select(row, 0)
            list.scrollToItem(row.index)
        }
    }

    fun navigate(forward: Boolean) {
        if (offsets.isEmpty()) return
        focusManager.clearFocus()
        val start = selectedRow?.start ?: 0
        val next = when {
            current >= 0 -> (current + (if (forward) 1 else -1) + offsets.size) % offsets.size
            forward -> offsets.indexOfFirst { it >= start }.takeIf { it >= 0 } ?: 0
            else -> offsets.indexOfLast { it < start }.takeIf { it >= 0 } ?: offsets.lastIndex
        }
        val row = document.rowForOffset(offsets[next])
        select(row, next)
        scope.launch { list.scrollToItem(row.index) }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { onQuery(it.take(FILE_QUERY_LIMIT + 1)) },
                modifier = Modifier.weight(1f).testTag("file-query"),
                singleLine = true,
                isError = invalid,
                placeholder = { Text("查找源码", maxLines = 1) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                trailingIcon = if (query.isNotEmpty()) {
                    { IconButton(onClick = { onQuery("") }) { Icon(Icons.Default.Close, "清空查找") } }
                } else null,
            )
            IconButton(enabled = offsets.isNotEmpty(), onClick = { navigate(false) }) {
                Icon(Icons.Default.KeyboardArrowUp, "上一处匹配")
            }
            IconButton(enabled = offsets.isNotEmpty(), onClick = { navigate(true) }) {
                Icon(Icons.Default.KeyboardArrowDown, "下一处匹配")
            }
        }

        BoxWithConstraints(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp)) {
            val hits = when {
                query.isEmpty() -> ""
                matches == null -> "查找中"
                offsets.isEmpty() -> "无匹配"
                matches?.hasMore == true -> if (current >= 0) "前 $FILE_MATCH_LIMIT 处 · 第 ${current + 1} 处" else "前 $FILE_MATCH_LIMIT 处"
                current >= 0 -> "${current + 1}/${offsets.size}"
                else -> "${offsets.size} 处"
            }
            val status = when {
                invalid -> "仅支持单行，最多 $FILE_QUERY_LIMIT 个字符"
                selectedLine == null -> "第 $initialLine 行超出范围，共 ${document.lineCount} 行"
                hits.isEmpty() -> "第 $selectedLine 行，共 ${document.lineCount} 行"
                else -> "$hits · 第 $selectedLine 行"
            }
            val location: @Composable (Modifier) -> Unit = { modifier ->
                Text(
                    status, modifier.testTag("file-location"),
                    style = MaterialTheme.typography.bodySmall,
                    color = if (invalid || selectedLine == null) MaterialTheme.colorScheme.error
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val actions: @Composable () -> Unit = {
                TextButton(onClick = {
                    focusManager.clearFocus()
                    jumping = true
                }) { Text("跳行") }
                TextButton(enabled = selectedLine != null, onClick = { selectedLine?.let(onCopy) }) {
                    Text("复制位置")
                }
                if (onCite != null) TextButton(enabled = selectedLine != null, onClick = { selectedLine?.let(onCite) }) {
                    Text("引用")
                }
            }
            val inlineWidth = if (onCite == null) 276.dp else 340.dp
            if (maxWidth < inlineWidth * LocalDensity.current.fontScale) {
                Column {
                    location(Modifier.fillMaxWidth().padding(top = 6.dp))
                    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) { actions() }
                }
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    location(Modifier.weight(1f))
                    actions()
                }
            }
        }

        LazyColumn(
            state = list,
            modifier = Modifier.fillMaxSize().background(MaterialTheme.hapi.codeBackground),
        ) {
            items(document.rowCount) { i ->
                val row = remember(i) { document.row(i) }
                SourceLine(row, i == selectedRow?.index, offsets, query.length, current) {
                    focusManager.clearFocus()
                    select(row, offsets.indexOfFirst { it >= row.start && it < row.start + row.text.length })
                }
            }
        }
    }
    if (jumping) {
        JumpToLine(document.lineCount, onDismiss = { jumping = false }) { line ->
            val row = document.rowForLine(line) ?: return@JumpToLine
            select(row)
            jumping = false
            scope.launch { list.scrollToItem(row.index) }
        }
    }
}

@Composable
private fun CitePositionDialog(position: String, onInsert: (String) -> Boolean, onDismiss: () -> Unit) {
    var note by remember(position) { mutableStateOf("") }
    var failed by remember(position) { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("引用到原对话") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(position, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium)
                Text("只插入位置和说明，回到聊天后手动发送。", style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = { Text("补充说明（可选）") },
                    isError = note.length > 2_000,
                    supportingText = { if (note.length >= 1_800) Text("${note.length}/2000") },
                    minLines = 2, maxLines = 5, modifier = Modifier.testTag("file-reference-note"),
                )
                if (failed) Text("无法插入，请核对原窗口、工作目录和草稿状态。", color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            TextButton(enabled = note.length <= 2_000, onClick = {
                val body = if (note.isBlank()) position else "$position\n$note"
                if (onInsert(body)) onDismiss() else failed = true
            }) { Text("插入草稿") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

@Composable
private fun SourceLine(
    row: SourceRow,
    active: Boolean,
    offsets: List<Int>,
    length: Int,
    current: Int,
    onSelect: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val source = buildAnnotatedString {
        append(row.text)
        val end = row.start + row.text.length
        for ((i, hit) in offsets.withIndex()) {
            if (hit >= end) break
            if (hit + length <= row.start || row.text.isEmpty()) continue
            val style = if (i == current) {
                SpanStyle(color = colors.onPrimary, background = colors.primary, fontWeight = FontWeight.Bold)
            } else {
                SpanStyle(color = colors.onTertiaryContainer, background = colors.tertiaryContainer)
            }
            addStyle(style, maxOf(row.start, hit) - row.start, minOf(end, hit + length) - row.start)
        }
    }
    Row(
        Modifier.fillMaxWidth()
            .background(if (active) colors.primaryContainer else Color.Transparent)
            .clickable(onClick = onSelect).semantics { selected = active }
            .heightIn(min = 32.dp).padding(horizontal = 8.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            if (row.continuation) "↳" else row.line.toString(),
            Modifier.widthIn(min = 36.dp),
            textAlign = TextAlign.End,
            fontFamily = FontFamily.Monospace,
            fontSize = 12.sp, lineHeight = 20.sp,
            color = if (active) colors.onPrimaryContainer else MaterialTheme.hapi.codeHeaderForeground,
        )
        Text(
            source, Modifier.weight(1f),
            fontFamily = FontFamily.Monospace,
            fontSize = 14.sp, lineHeight = 20.sp,
            color = if (active) colors.onPrimaryContainer else MaterialTheme.hapi.inlineCodeForeground,
        )
    }
}

@Composable
private fun JumpToLine(lineCount: Int, onDismiss: () -> Unit, onJump: (Int) -> Unit) {
    var input by remember { mutableStateOf("") }
    val line = input.toIntOrNull()?.takeIf { input.length <= 10 && it in 1..lineCount }
    val focusRequester = remember { FocusRequester() }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("跳到指定行") },
        text = {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it.take(11) },
                label = { Text("行号 1–$lineCount") },
                modifier = Modifier.focusRequester(focusRequester).testTag("file-line-number"),
                singleLine = true,
                isError = input.isNotEmpty() && line == null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { line?.let(onJump) }),
            )
            LaunchedEffect(Unit) { focusRequester.requestFocus() }
        },
        confirmButton = {
            TextButton(enabled = line != null, onClick = { line?.let(onJump) }) { Text("跳转") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}
