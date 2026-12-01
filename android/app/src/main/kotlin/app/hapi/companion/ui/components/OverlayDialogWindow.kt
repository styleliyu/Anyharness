package app.hapi.companion.ui.components

import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider

internal val LocalOverlaySurface = staticCompositionLocalOf { false }

/** Dialogs opened by the user-started overlay share its window permission. */
@Composable
internal fun OverlayDialogWindow() {
    if (!LocalOverlaySurface.current) return
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    SideEffect { window?.setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY) }
}
