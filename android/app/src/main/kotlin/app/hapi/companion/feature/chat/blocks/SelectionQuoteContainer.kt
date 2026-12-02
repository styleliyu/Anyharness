package app.hapi.companion.feature.chat.blocks

import android.content.ClipboardManager
import android.content.Context
import android.graphics.Rect as AndroidRect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus
import kotlin.math.roundToInt

private const val MENU_COPY = 1
private const val MENU_QUOTE = 2
private const val MENU_SELECT_ALL = 3

/**
 * AGY-style long-press selection toolbar for chat bubbles (DESIGN.md #arch-mobile-chat §6.3):
 * wraps prose in [SelectionContainer] and provides a native floating ActionMode
 * with「复制」「引用到输入」「全选」, eliminating permanent clutter buttons below messages.
 */
@Composable
internal fun SelectionQuoteContainer(
    onQuote: ((String) -> Unit)?,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    if (onQuote == null) {
        SelectionContainer(modifier = modifier, content = content)
        return
    }
    val view = LocalView.current
    val currentOnQuote = rememberUpdatedState(onQuote)
    val toolbar = remember(view) {
        QuoteSelectionTextToolbar(view) { text -> currentOnQuote.value(text) }
    }
    DisposableEffect(toolbar) {
        onDispose { toolbar.hide() }
    }
    CompositionLocalProvider(LocalTextToolbar provides toolbar) {
        SelectionContainer(modifier = modifier, content = content)
    }
}

private class QuoteSelectionTextToolbar(
    private val view: View,
    private val onQuote: (String) -> Unit,
) : TextToolbar {
    private var actionMode: ActionMode? = null
    override var status: TextToolbarStatus = TextToolbarStatus.Hidden
        private set

    override fun showMenu(
        rect: Rect,
        onCopyRequested: (() -> Unit)?,
        onPasteRequested: (() -> Unit)?,
        onCutRequested: (() -> Unit)?,
        onSelectAllRequested: (() -> Unit)?,
    ) {
        val callback = object : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                if (onCopyRequested != null) {
                    menu.add(0, MENU_COPY, 0, "复制").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                    menu.add(0, MENU_QUOTE, 1, "引用到输入").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                }
                if (onSelectAllRequested != null) {
                    menu.add(0, MENU_SELECT_ALL, 2, "全选").setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                }
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false

            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                when (item.itemId) {
                    MENU_COPY -> onCopyRequested?.invoke()
                    MENU_QUOTE -> {
                        val copy = onCopyRequested
                        if (copy != null) {
                            copy.invoke()
                            val clipboard = view.context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            val selected = clipboard?.primaryClip?.takeIf { it.itemCount > 0 }
                                ?.getItemAt(0)
                                ?.coerceToText(view.context)
                                ?.toString()
                                ?.trim()
                            if (!selected.isNullOrEmpty()) {
                                onQuote(selected)
                            }
                        }
                    }
                    MENU_SELECT_ALL -> onSelectAllRequested?.invoke()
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
                    rect.left.roundToInt(),
                    rect.top.roundToInt(),
                    rect.right.roundToInt(),
                    rect.bottom.roundToInt(),
                )
            }
        }

        if (actionMode == null) {
            status = TextToolbarStatus.Shown
            actionMode = view.startActionMode(callback, ActionMode.TYPE_FLOATING)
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
