package app.hapi.companion.feature.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.di.LocalAppGraph
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.hapiFilterChipColors
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PromptLibrarySheet(
    directory: PromptScope?,
    draft: String,
    onInsert: (String) -> Unit,
    onDismiss: () -> Unit,
) = key(directory) {
    val prefs = LocalAppGraph.current.quickPromptPrefs
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf(directory) }
    var original by remember { mutableStateOf<SavedPrompt?>(null) }
    var editing by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var query by remember { mutableStateOf("") }

    fun reset(message: String? = null) {
        editing = false
        deleting = false
        original = null
        notice = message
    }

    fun write(message: String, action: suspend () -> String?) {
        if (saving) return
        saving = true
        scope.launch {
            try {
                val problem = action()
                if (problem == null) {
                    query = ""
                    reset(message)
                } else notice = problem
            } finally {
                saving = false
            }
        }
    }

    HapiModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    ) {
        val current = original
        val target = selected
        val colors = MaterialTheme.colorScheme
        Column(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 16.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    when {
                        !editing -> "常用指令"
                        current == null -> "新建指令"
                        else -> "编辑指令"
                    },
                    Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold,
                )
                if (!editing && current == null) {
                    TextButton(onClick = { editing = true; notice = null }) { Text("新建") }
                }
                TextButton(enabled = !saving, onClick = { if (editing || current != null) reset() else onDismiss() }) {
                    Text(if (editing || current != null) "返回" else "关闭")
                }
            }
            if (!editing && current == null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (directory != null) {
                        FilterChip(
                            selected = target != null, onClick = { selected = directory; reset() },
                            label = { Text("当前目录") }, colors = hapiFilterChipColors(),
                        )
                    }
                    FilterChip(
                        selected = target == null, onClick = { selected = null; reset() },
                        label = { Text("全局") }, colors = hapiFilterChipColors(),
                    )
                }
            }
            Text(
                target?.path ?: if (directory == null) "无法确认目录，仅显示本机全局指令" else "本机全局 · 所有目录共用",
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 6.dp),
            )
            notice?.let { Text(it, color = colors.primary, style = MaterialTheme.typography.bodySmall) }
            when {
                editing -> {
                    var name by remember(current) { mutableStateOf(current?.name.orEmpty()) }
                    var body by remember(current) { mutableStateOf(current?.body.orEmpty()) }
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        if (target != null) {
                            OutlinedTextField(
                                value = name, onValueChange = { name = it }, label = { Text("名称") },
                                singleLine = true, enabled = !saving, modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        OutlinedTextField(
                            value = body, onValueChange = { body = it },
                            label = { Text(if (target == null) "全局短语 · 最多 ${QuickPromptPrefs.MAX_PROMPT_LENGTH} 字" else "指令内容") },
                            enabled = !saving, minLines = 2, maxLines = 6, modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (draft.isNotBlank() && body.isEmpty()) {
                            TextButton(onClick = { body = draft }, enabled = !saving) { Text("填入当前草稿") }
                        }
                        Spacer(Modifier.weight(1f))
                        Button(
                            enabled = !saving && body.isNotBlank() && (target == null || name.isNotBlank()),
                            onClick = { write("已保存") { prefs.save(target, current, name, body) } },
                        ) { Text("保存") }
                    }
                }
                current != null -> {
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        if (current.name.isNotEmpty()) Text(current.name, fontWeight = FontWeight.SemiBold)
                        SelectionContainer { Text(current.body, style = MaterialTheme.typography.bodyMedium) }
                    }
                    if (deleting) Text("确定删除这条指令？", color = colors.error)
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TextButton(enabled = !saving, onClick = {
                            if (deleting) write("已删除") { prefs.delete(target, current) }
                            else deleting = true
                        }) { Text(if (deleting) "确认删除" else "删除", color = colors.error) }
                        TextButton(enabled = !saving, onClick = {
                            if (deleting) deleting = false else editing = true
                            notice = null
                        }) { Text(if (deleting) "取消" else "编辑") }
                        Spacer(Modifier.weight(1f))
                        if (!deleting) Button(onClick = { onInsert(current.body); onDismiss() }) { Text("插入") }
                    }
                }
                else -> key(target) {
                    val entries by remember(prefs, target) { prefs.library(target) }.collectAsState(initial = null)
                    val matches = remember(entries, query) {
                        val term = query.trim()
                        entries?.filter { it.name.contains(term, ignoreCase = true) || it.body.contains(term, ignoreCase = true) }
                    }
                    if (!entries.isNullOrEmpty()) {
                        OutlinedTextField(
                            value = query, onValueChange = { query = it }, singleLine = true,
                            placeholder = { Text("查找指令") }, modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (matches == null) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    } else if (matches.isEmpty()) {
                        Text(
                            if (query.isBlank()) "还没有指令，点「新建」保存常用要求。" else "没有匹配的指令",
                            Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.bodyMedium,
                        )
                    } else {
                        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 300.dp)) {
                            items(matches, key = { it.id }) { entry ->
                                Column(Modifier.fillMaxWidth().clickable { original = entry; notice = null }.padding(vertical = 10.dp)) {
                                    if (entry.name.isNotEmpty()) {
                                        Text(entry.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    Text(
                                        entry.body, style = MaterialTheme.typography.bodyMedium,
                                        color = if (entry.name.isBlank()) colors.onSurface else colors.onSurfaceVariant,
                                        maxLines = 2, overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                    Text(
                        "点选后预览，只插入草稿", style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant, modifier = Modifier.padding(vertical = 8.dp),
                    )
                }
            }
        }
    }
}
