package app.hapi.companion.feature.files

import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.components.DiffView
import app.hapi.protocol.git.DiffChangeKind
import app.hapi.companion.ui.components.FullTextAction
import app.hapi.companion.ui.markdown.CodeBlock
import app.hapi.companion.ui.markdown.Markdown
import app.hapi.companion.ui.theme.hapi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun FileViewerScreen(
    viewModel: FileViewerViewModel,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    onCite: ((String) -> Boolean)? = null,
) = key(viewModel) {
    FileViewer(viewModel, onBack, modifier, onCite)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FileViewer(
    viewModel: FileViewerViewModel,
    onBack: () -> Unit,
    modifier: Modifier,
    onCite: ((String) -> Boolean)?,
) {
    DisposableEffect(viewModel) {
        viewModel.start()
        onDispose { }
    }

    val state by viewModel.state.collectAsState()
    val colors = MaterialTheme.hapi
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val source = state.content as? FileContentUiState.Text
    var findOpen by remember { mutableStateOf<Boolean?>(null) }
    val largeSource = source?.preferReader == true && state.mode == ViewerMode.FILE &&
        !(source.isMarkdown && state.markdownPreview)
    val citation = state.focusLine != null && state.mode == ViewerMode.FILE && !largeSource
    val finding = source != null && (findOpen ?: citation)
    val closeOnBack = finding && findOpen == true
    val normalScroll = rememberScrollState()
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    BackHandler(enabled = closeOnBack) { findOpen = false }
    val saveDocumentLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("*/*"),
    ) { uri ->
        val bytes = viewModel.takeSaveBytes()
        if (uri == null || bytes == null) return@rememberLauncherForActivityResult
        scope.launch {
            val saved = withContext(Dispatchers.IO) {
                runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                        out.flush()
                    } ?: error("无法打开保存目标")
                }
            }
            snackbarHostState.showSnackbar(
                if (saved.isSuccess) "已保存到手机：${state.fileName}"
                else "未能保存文件，请检查手机存储空间和写入权限后重试。",
            )
        }
    }
    fun saveFile() {
        if (!viewModel.beginSave(state)) {
            scope.launch { snackbarHostState.showSnackbar("当前内容已变更，请重新另存") }
            return
        }
        try {
            saveDocumentLauncher.launch(state.fileName)
        } catch (_: Exception) {
            viewModel.takeSaveBytes()
            scope.launch { snackbarHostState.showSnackbar("无法打开系统文件选择器") }
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = { if (closeOnBack) findOpen = false else onBack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.files_back))
                    }
                },
                title = {
                    Column {
                        Text(
                            text = state.fileName,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (finding) state.path else formatFileMetadata(state.sizeBytes, state.modifiedAt) ?: state.path,
                            fontSize = 11.sp,
                            color = colors.hint,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                        )
                    }
                },
                actions = {
                    if (source != null) {
                        if (largeSource && !finding) {
                            FullTextAction(source.text, compact = true)
                        } else {
                            IconButton(onClick = { findOpen = !finding }) {
                                if (finding) Icon(Icons.Default.Close, "关闭源码查找")
                                else Icon(Icons.Default.Search, "查找源码或跳行")
                            }
                        }
                    }
                    if (state.canSave) {
                        TextButton(onClick = ::saveFile) {
                            Text("另存")
                        }
                    }
                    IconButton(onClick = viewModel::refresh) {
                        Icon(Icons.Filled.Refresh, contentDescription = stringResource(R.string.files_refresh))
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (!finding) {
                PathRow(path = state.path)
                ModeToggleRow(state, viewModel)
            }
            if (source != null && (finding || largeSource)) {
                FileSourceReader(source, state.path, state.focusLine, onCite) { location ->
                    val copied = runCatching { clipboard.setText(AnnotatedString(location)) }.isSuccess
                    scope.launch {
                        snackbarHostState.currentSnackbarData?.dismiss()
                        snackbarHostState.showSnackbar(if (copied) "已复制文件路径和行号" else "复制位置失败")
                    }
                }
                return@Column
            }

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(normalScroll)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when (state.mode) {
                    ViewerMode.DIFF -> DiffContent(state)
                    ViewerMode.FILE -> FileContent(
                        state = state,
                        onSaveToDevice = if (state.canSave) ::saveFile else null,
                    )
                }
            }
        }
    }
}

@Composable
private fun PathRow(path: String) {
    val colors = MaterialTheme.hapi
    // Sync clipboard API is the deliberate choice, matching CodeBlock's copy.
    @Suppress("DEPRECATION")
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1600)
            copied = false
        }
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = path,
            fontSize = 12.sp,
            color = colors.hint,
            maxLines = 1,
            overflow = TextOverflow.MiddleEllipsis,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = stringResource(if (copied) R.string.files_viewer_copied else R.string.files_viewer_copy_path),
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            color = if (copied) MaterialTheme.colorScheme.primary else colors.hint,
            modifier = Modifier
                .clickable {
                    clipboard.setText(AnnotatedString(path))
                    copied = true
                }
                .padding(horizontal = 8.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun ModeToggleRow(state: FileViewerUiState, viewModel: FileViewerViewModel) {
    val hasDiff = state.diff is DiffUiState.Ready || state.mode == ViewerMode.DIFF || state.staged
    val isMarkdownFile = (state.content as? FileContentUiState.Text)?.isMarkdown == true
    if (!hasDiff && !isMarkdownFile) return

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (hasDiff) {
            ModeChip(stringResource(R.string.files_viewer_diff), state.mode == ViewerMode.DIFF) { viewModel.setMode(ViewerMode.DIFF) }
            ModeChip(stringResource(R.string.files_viewer_file), state.mode == ViewerMode.FILE) { viewModel.setMode(ViewerMode.FILE) }
        }
        if (hasDiff && state.mode == ViewerMode.DIFF) {
            Text("·", color = MaterialTheme.hapi.hint)
            ModeChip(stringResource(R.string.files_viewer_unstaged), !state.staged) { viewModel.setStaged(false) }
            ModeChip(stringResource(R.string.files_viewer_staged), state.staged) { viewModel.setStaged(true) }
        }
        if (isMarkdownFile && state.mode == ViewerMode.FILE) {
            if (hasDiff) Text("·", color = MaterialTheme.hapi.hint)
            ModeChip(stringResource(R.string.files_viewer_source), !state.markdownPreview) { viewModel.setMarkdownPreview(false) }
            ModeChip(stringResource(R.string.files_viewer_preview), state.markdownPreview) { viewModel.setMarkdownPreview(true) }
        }
    }
}

@Composable
private fun ModeChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val colors = MaterialTheme.hapi
    Text(
        text = label,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        color = if (selected) MaterialTheme.colorScheme.onPrimary else colors.hint,
        modifier = Modifier
            .background(
                color = if (selected) MaterialTheme.colorScheme.primary else colors.codeHeaderBackground,
                shape = RoundedCornerShape(50),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 4.dp),
    )
}

// ---------------------------------------------------------------- content --

@Composable
private fun DiffContent(state: FileViewerUiState) {
    when (val diff = state.diff) {
        DiffUiState.Loading -> LoadingBlock()
        DiffUiState.Empty -> HintBlock(stringResource(R.string.files_viewer_no_changes))
        is DiffUiState.Failed -> HintBlock(diff.message)
        is DiffUiState.Ready -> diff.files.forEach { file ->
            DiffView(file = file, compact = false, modifier = Modifier.fillMaxWidth())
            if (file.changeKind == DiffChangeKind.RENAME && file.similarity == 100 &&
                file.hunks.isEmpty() && !file.isBinary
            ) {
                HintBlock("文件已重命名，内容未变")
            }
        }
    }
}

@Composable
private fun FileContent(state: FileViewerUiState, onSaveToDevice: (() -> Unit)? = null) {
    when (val content = state.content) {
        FileContentUiState.Loading -> LoadingBlock()
        is FileContentUiState.Failed -> HintBlock(content.message)
        FileContentUiState.Empty -> HintBlock(stringResource(R.string.files_viewer_empty))
        FileContentUiState.Binary -> Column(
            modifier = Modifier.fillMaxWidth().padding(vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            HintBlock(stringResource(R.string.files_viewer_binary))
            if (onSaveToDevice != null) {
                Button(onClick = onSaveToDevice) {
                    Text("另存到手机本地")
                }
            }
        }
        is FileContentUiState.Image -> key(content) { ImageContent(content, state.fileName) }
        is FileContentUiState.Text ->
            if (content.isMarkdown && state.markdownPreview) {
                Markdown(text = content.text, modifier = Modifier.fillMaxWidth())
            } else {
                CodeBlock(
                    code = content.text,
                    language = content.language,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
    }
}

@Composable
private fun ImageContent(content: FileContentUiState.Image, fileName: String) {
    val decodedState by androidx.compose.runtime.produceState<Pair<Boolean, androidx.compose.ui.graphics.ImageBitmap?>>(
        initialValue = false to null,
        content,
    ) {
        val bmp = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(content.bytes, 0, content.bytes.size, bounds)
                var sample = 1
                val maxDim = 2048
                if (bounds.outWidth > 0 && bounds.outHeight > 0) {
                    while (bounds.outWidth / (sample * 2) >= maxDim || bounds.outHeight / (sample * 2) >= maxDim) {
                        sample *= 2
                    }
                }
                val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                BitmapFactory.decodeByteArray(content.bytes, 0, content.bytes.size, opts)?.asImageBitmap()
            }.getOrNull()
        }
        value = true to bmp
    }
    val (finished, bitmap) = decodedState
    when {
        !finished -> LoadingBlock()
        bitmap == null -> HintBlock(stringResource(R.string.files_viewer_image_unsupported))
        else -> Image(
            bitmap = bitmap,
            contentDescription = fileName,
            contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun LoadingBlock() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 48.dp),
        contentAlignment = Alignment.Center,
    ) {
        CircularProgressIndicator()
    }
}

@Composable
private fun HintBlock(text: String) {
    Text(
        text = text,
        fontSize = 13.sp,
        color = MaterialTheme.hapi.hint,
        modifier = Modifier.padding(horizontal = 8.dp, vertical = 16.dp),
    )
}
