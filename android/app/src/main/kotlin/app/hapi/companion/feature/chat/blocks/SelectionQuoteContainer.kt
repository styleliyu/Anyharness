package app.hapi.companion.feature.chat.blocks

import android.graphics.Rect as AndroidRect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.widget.Toast
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.ClipboardManager
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus
import androidx.compose.ui.text.AnnotatedString
import kotlin.math.roundToInt

private const val MENU_COPY = 1
private const val MENU_QUOTE = 2
private const val MENU_COPY_FULL_MD = 3
private const val MENU_SELECT_ALL = 4

/**
 * Pure intercepting clipboard proxy (RL-6 / NFR-3.3):
 * When [captureSelection] is active (triggered by tapping "引用到输入"), Compose's
 * `SelectionContainer` writes the selected span into `LocalClipboardManager.setText`,
 * which we intercept in-memory and pass straight to [onQuote] with **zero writes**
 * to the real OS [delegate] clipboard.
 */
internal class QuoteInterceptingClipboardManager(
    private val delegate: ClipboardManager,
) : ClipboardManager {
    private var captureSink: ((String) -> Unit)? = null

    fun captureWithoutWritingSystemClipboard(
        invokeCopy: () -> Unit,
        onCaptured: (String) -> Unit,
    ) {
        captureSink = onCaptured
        try {
            invokeCopy()
        } finally {
            captureSink = null
        }
    }

    override fun setText(annotatedString: AnnotatedString) {
        val sink = captureSink
        if (sink != null) {
            val trimmed = annotatedString.text.trim()
            if (trimmed.isNotEmpty()) sink(trimmed)
            return
        }
        delegate.setText(annotatedString)
    }

    override fun getText(): AnnotatedString? = delegate.getText()

    override fun hasText(): Boolean = delegate.hasText()

    override fun getClip(): ClipEntry? = delegate.getClip()

    override fun setClip(clipEntry: ClipEntry?) {
        if (captureSink != null) {
            val text = clipEntry?.clipData?.takeIf { it.itemCount > 0 }
                ?.getItemAt(0)?.text?.toString()?.trim()
            if (!text.isNullOrEmpty()) captureSink?.invoke(text)
            return
        }
        delegate.setClip(clipEntry)
    }
}

/**
 * AGY-style long-press selection toolbar for chat bubbles (DESIGN.md #arch-mobile-chat §6.3,
 * upgraded in v0.9.0 Stage 1 · RL-6 & FR-1.2):
 * - 「复制」 copies the selected span to the OS clipboard
 * - 「引用到输入」 intercepts the selected span in-memory with ZERO OS clipboard overwrite
 * - 「复制整条」 (when [fullMarkdownText] is supplied) copies the complete Markdown reply in one tap
 */
@Composable
internal fun SelectionQuoteContainer(
    onQuote: ((String) -> Unit)?,
    modifier: Modifier = Modifier,
    fullMarkdownText: String? = null,
    content: @Composable () -> Unit,
) {
    if (onQuote == null && fullMarkdownText.isNullOrBlank()) {
        SelectionContainer(modifier = modifier, content = content)
        return
    }
    val view = LocalView.current
    val realClipboard = LocalClipboardManager.current
    val interceptingClipboard = remember(realClipboard) { QuoteInterceptingClipboardManager(realClipboard) }
    val currentOnQuote = rememberUpdatedState(onQuote)
    val currentFullMarkdown = rememberUpdatedState(fullMarkdownText)
    val toolbar = remember(view, interceptingClipboard, realClipboard) {
        QuoteSelectionTextToolbar(
            view = view,
            clipboardProxy = interceptingClipboard,
            realClipboard = realClipboard,
            onQuote = { text -> currentOnQuote.value?.invoke(text) },
            fullMarkdownProvider = { currentFullMarkdown.value },
        )
    }
    DisposableEffect(toolbar) {
        onDispose { toolbar.hide() }
    }
    CompositionLocalProvider(
        LocalClipboardManager provides interceptingClipboard,
        LocalTextToolbar provides toolbar,
    ) {
        SelectionContainer(modifier = modifier, content = content)
    }
}

private class QuoteSelectionTextToolbar(
    private val view: View,
    private val clipboardProxy: QuoteInterceptingClipboardManager,
    private val realClipboard: ClipboardManager,
    private val onQuote: (String) -> Unit,
    private val fullMarkdownProvider: () -> String?,
) : TextToolbar {
    private var actionMode: ActionMode? = null
    private var currentRect: Rect = Rect.Zero
    private var currentOnCopy: (() -> Unit)? = null
    private var currentOnSelectAll: (() -> Unit)? = null
    override var status: TextToolbarStatus = TextToolbarStatus.Hidden
        private set

    private val callback = object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            populateMenu(menu)
            return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            menu.clear()
            populateMenu(menu)
            return true
        }

        private fun populateMenu(menu: Menu) {
            if (currentOnCopy != null) {
                menu.add(0, MENU_COPY, 0, "复制").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                menu.add(0, MENU_QUOTE, 1, "引用到输入").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
            }
            if (!fullMarkdownProvider().isNullOrBlank()) {
                menu.add(0, MENU_COPY_FULL_MD, 2, "复制整条").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
            }
            if (currentOnSelectAll != null) {
                menu.add(0, MENU_SELECT_ALL, 3, "全选").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
            }
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            when (item.itemId) {
                MENU_COPY -> currentOnCopy?.invoke()
                MENU_QUOTE -> {
                    val copy = currentOnCopy
                    if (copy != null) {
                        clipboardProxy.captureWithoutWritingSystemClipboard(
                            invokeCopy = copy,
                            onCaptured = onQuote,
                        )
                    }
                }
                MENU_COPY_FULL_MD -> {
                    val full = fullMarkdownProvider()?.trim()
                    if (!full.isNullOrEmpty()) {
                        realClipboard.setText(AnnotatedString(full))
                        Toast.makeText(view.context, "已复制整条回复", Toast.LENGTH_SHORT).show()
                    }
                }
                MENU_SELECT_ALL -> currentOnSelectAll?.invoke()
                else -> return false
            }
            mode.finish()
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
            actionMode = null
            status = TextToolbarStatus.Hidden
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: AndroidRect) {
            outRect.set(
                currentRect.left.roundToInt(),
                currentRect.top.roundToInt(),
                currentRect.right.roundToInt(),
                currentRect.bottom.roundToInt(),
            )
        }
    }

    override fun showMenu(
        rect: Rect,
        onCopyRequested: (() -> Unit)?,
        onPasteRequested: (() -> Unit)?,
        onCutRequested: (() -> Unit)?,
        onSelectAllRequested: (() -> Unit)?,
    ) {
        currentRect = rect
        currentOnCopy = onCopyRequested
        currentOnSelectAll = onSelectAllRequested

        if (actionMode == null) {
            val started = view.startActionMode(callback, ActionMode.TYPE_FLOATING)
                ?: view.startActionMode(callback, ActionMode.TYPE_PRIMARY)
            actionMode = started
            status = if (started != null) TextToolbarStatus.Shown else TextToolbarStatus.Hidden
        } else {
            actionMode?.invalidateContentRect()
            actionMode?.invalidate()
        }
    }

    override fun hide() {
        status = TextToolbarStatus.Hidden
        actionMode?.finish()
        actionMode = null
    }
}
