package app.hapi.companion.feature.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.ui.components.AgentFlavorIcon
import app.hapi.companion.ui.components.HapiModalBottomSheet
import app.hapi.companion.ui.components.SyncDialogSystemBars
import app.hapi.companion.ui.components.hapiFilterChipColors
import app.hapi.protocol.wire.SessionSummary

private const val OPTION_SEARCH_THRESHOLD = 8

@Composable
internal fun SessionConfigurationDialog(session: SessionSummary?, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("会话设置") },
        text = {
            SyncDialogSystemBars()
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (session == null) {
                    Text("窗口已变化，请返回列表重新核对。")
                } else {
                    val fields = remember(session) { session.sessionConfiguration() }
                    var details by remember(session.id) { mutableStateOf(false) }
                    Text(sessionShortTitle(session), fontWeight = FontWeight.SemiBold)
                    Text(fields.description)
                    Text("仅显示已记录的设置。", style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { details = !details }) {
                        Text(if (details) "收起窗口详情" else "窗口详情")
                    }
                    if (details) {
                        session.metadata?.path?.takeIf(String::isNotBlank)?.let { Text("目录 $it") }
                        if (session.updatedAt > 0L) Text("最近更新 ${formatActivityTime(session.updatedAt)}")
                        Text("窗口编号 ${session.id}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("关闭") } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionConfigurationSheet(
    sessions: List<SessionSummary>,
    onOpen: (SessionSummary) -> Unit,
    onDismiss: () -> Unit,
) {
    HapiModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.88f).imePadding().navigationBarsPadding()) {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("会话设置", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = onDismiss) { Text("关闭") }
            }
            SessionConfigurationList(sessions, onOpen)
        }
    }
}

@Composable
internal fun SessionConfigurationList(sessions: List<SessionSummary>, onOpen: (SessionSummary) -> Unit) {
    // This query stays in the sheet. Workbench search also sends terms to the Hub.
    var query by remember { mutableStateOf("") }
    var exact by remember { mutableStateOf(emptyMap<ConfigurationField, ConfigurationOption>()) }
    var choosing by remember { mutableStateOf<ConfigurationField?>(null) }
    val focus = LocalFocusManager.current
    val index = remember { SessionConfigurationIndex() }
    val settings = remember(sessions) { index.update(sessions) }
    val search = remember(query, exact) { SessionConfigurationSearch(query, exact) }
    val matchingIds = remember(settings, search) {
        if (query.isBlank() && exact.isEmpty()) null else settings.filterValues(search::matches).keys
    }
    val matches = remember(sessions, matchingIds) {
        if (matchingIds == null) sessions else sessions.filter { it.id in matchingIds }
    }
    val colors = MaterialTheme.colorScheme
    val type = MaterialTheme.typography
    OutlinedTextField(
        value = query, onValueChange = { query = it }, singleLine = true,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        label = { Text("本机文字查找") },
        placeholder = { Text("Fast、High 按档位匹配") },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        trailingIcon = if (query.isEmpty()) null else {
            { IconButton(onClick = { query = "" }) { Icon(Icons.Default.Close, "清除设置搜索") } }
        },
    )
    choosing?.let { field ->
        val choices = remember(settings, search, field) { search.choices(field, settings.values.asSequence()) }
        ConfigurationChoiceDialog(
            field, choices, exact[field], onDismiss = { choosing = null },
            onChoose = { option ->
                exact = if (option == null) exact - field else exact + (field to option)
                choosing = null
            },
        )
    }
    val list = key(query, exact) { rememberLazyListState() }
    LazyColumn(state = list, contentPadding = PaddingValues(bottom = 16.dp)) {
        item {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("精确匹配 · 可组合", Modifier.padding(vertical = 12.dp), style = type.labelMedium)
                    if (query.isNotEmpty() || exact.isNotEmpty()) {
                        TextButton(
                            modifier = Modifier.semantics { stateDescription = "清除文字和精确条件，保留工作台筛选" },
                            onClick = {
                                focus.clearFocus()
                                exact = emptyMap()
                                query = ""
                            },
                        ) { Text("重置本机筛选") }
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    ConfigurationField.entries.forEach { field ->
                        val current = exact[field]
                        FilterChip(
                            selected = current != null,
                            onClick = {
                                focus.clearFocus()
                                choosing = field
                            },
                            modifier = Modifier.semantics {
                                stateDescription = if (current == null) {
                                    "不限，点按选择精确值"
                                } else {
                                    current.accessibleValue()?.let { "$it，" }.orEmpty() + "精确匹配，点按更改或移除"
                                }
                            },
                            label = { Text(current?.let { "${field.title} ${it.label}" } ?: field.title) },
                            trailingIcon = { Icon(Icons.Default.KeyboardArrowDown, null, Modifier.size(16.dp)) },
                            colors = hapiFilterChipColors(),
                        )
                    }
                }
                Text(
                    "当前筛选内的未归档窗口 · ${matches.size} / ${settings.size}",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    style = type.bodySmall, color = colors.onSurfaceVariant,
                )
            }
        }
        if (matches.isEmpty()) item {
            Text(
                if (settings.isEmpty()) "当前筛选下没有可查看的窗口。" else "没有匹配的会话设置。",
                Modifier.padding(16.dp), color = colors.onSurfaceVariant, style = type.bodyMedium,
            )
        }
        items(matches, key = { it.id }) { session ->
            val configuration = settings.getValue(session.id)
            Row(
                Modifier.fillMaxWidth().clickable(onClickLabel = "打开窗口") { onOpen(session) }
                    .heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                AgentFlavorIcon(session.metadata?.flavor, Modifier.padding(top = 2.dp).size(20.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(sessionShortTitle(session), style = type.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(
                        listOfNotNull(agentDisplayName(session.metadata?.flavor), sessionDirectoryName(session)).joinToString(" · "),
                        style = type.bodySmall, color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                    Text(configuration.description, style = type.bodyMedium, color = colors.tertiary)
                }
                Icon(
                    Icons.AutoMirrored.Filled.KeyboardArrowRight, null,
                    Modifier.size(20.dp).align(Alignment.CenterVertically), tint = colors.onSurfaceVariant,
                )
            }
            HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = colors.outlineVariant)
        }
    }
}

private fun ConfigurationOption.accessibleValue() = when {
    value == null -> "没有上报${field.title}"
    label.equals(value, ignoreCase = true) -> null
    else -> "${field.title}原值 $value"
}

@Composable
private fun ConfigurationChoiceDialog(
    field: ConfigurationField,
    choices: ConfigurationChoices,
    current: ConfigurationOption?,
    onDismiss: () -> Unit,
    onChoose: (ConfigurationOption?) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    var query by remember(field) { mutableStateOf("") }
    val options = remember(choices, query) { choices.options(query) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("精确匹配 · ${field.title}", style = MaterialTheme.typography.titleMedium) },
        text = {
            SyncDialogSystemBars()
            val focus = LocalFocusManager.current
            LazyColumn(Modifier.fillMaxWidth()) {
                if (choices.counts.size > OPTION_SEARCH_THRESHOLD || query.isNotEmpty()) item {
                    OutlinedTextField(
                        value = query, onValueChange = { query = it }, singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("configuration-option-query"),
                        label = { Text("查找选项") },
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
                        trailingIcon = if (query.isEmpty()) null else {
                            { IconButton(onClick = { query = "" }) { Icon(Icons.Default.Close, "清除选项查找") } }
                        },
                    )
                }
                item {
                    Text(
                        "窗口数已计入文字查找和其他精确条件。" +
                            if (choices.excluded > 0) "另有 ${choices.excluded} 个窗口的值过长或异常，已排除。" else "",
                        modifier = Modifier.padding(vertical = 8.dp),
                        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                    )
                }
                if (options.isEmpty()) item {
                    Text(
                        if (query.isBlank()) "当前条件下没有可选值。" else "没有匹配的选项。",
                        Modifier.padding(vertical = 12.dp),
                    )
                }
                items(options, key = { it.value.orEmpty() }) { option ->
                    val count = choices.counts.getValue(option)
                    val active = option == current
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .clickable(role = Role.Button, onClickLabel = "精确匹配${field.title}") { onChoose(option) }
                            .semantics {
                                selected = active
                                option.accessibleValue()?.let { stateDescription = it }
                            }.padding(vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("${option.label} · $count 个窗口", Modifier.weight(1f))
                        if (active) Icon(Icons.Default.Check, null, Modifier.size(20.dp), tint = colors.primary)
                    }
                }
            }
        },
        dismissButton = {
            if (current != null) TextButton(onClick = { onChoose(null) }) { Text("不限${field.title}") }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}
