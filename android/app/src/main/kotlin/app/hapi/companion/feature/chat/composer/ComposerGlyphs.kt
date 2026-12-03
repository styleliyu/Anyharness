package app.hapi.companion.feature.chat.composer

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

// Hand-drawn 24 dp linear stroke glyphs — zero system color emojis (RL-5).

private fun strokeIcon(name: String, pathData: String, strokeWidth: Float = 1.8f): ImageVector =
    ImageVector.Builder(
        name = name,
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    ).apply {
        addPath(
            pathData = addPathNodes(pathData),
            fill = null,
            stroke = SolidColor(Color.Black),
            strokeLineWidth = strokeWidth,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        )
    }.build()

/** "+" — opens the compact attachment / action popover. */
internal val PlusGlyph: ImageVector by lazy {
    strokeIcon("HapiPlus", "M12 5 L12 19 M5 12 L19 12", 2f)
}

/** Microphone — dictation toggle. */
internal val MicGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiMic",
        "M12 3 a3 3 0 0 1 3 3 v5 a3 3 0 0 1 -6 0 v-5 a3 3 0 0 1 3 -3 " +
            "M6.5 11 a5.5 5.5 0 0 0 11 0 M12 16.5 L12 20.5 M9 20.5 L15 20.5",
    )
}

/** Stop square — abort while a turn runs, and the recording-stop state. */
internal val StopGlyph: ImageVector by lazy {
    strokeIcon("HapiStop", "M8 8 h8 v8 h-8 z", 2f)
}

/** Upward arrow — send. */
internal val ArrowUpGlyph: ImageVector by lazy {
    strokeIcon("HapiArrowUp", "M12 19 L12 5.5 M6.5 11 L12 5.5 L17.5 11", 2.2f)
}

/** Gallery / image frame — photo library & screenshots. */
internal val PhotoGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiPhoto",
        "M4 6 a2 2 0 0 1 2 -2 h12 a2 2 0 0 1 2 2 v12 a2 2 0 0 1 -2 2 h-12 a2 2 0 0 1 -2 -2 z " +
            "M8.5 9.5 a1.2 1.2 0 1 0 0.01 0 M4 16 l5 -5 l4 4 l3 -3 l4 4",
        1.7f,
    )
}

/** Camera — capture photo. */
internal val CameraGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiCamera",
        "M4 8 a2 2 0 0 1 2 -2 h2.2 l1.3 -2 h5 l1.3 2 h2.2 a2 2 0 0 1 2 2 v9 a2 2 0 0 1 -2 2 h-12 a2 2 0 0 1 -2 -2 z " +
            "M12 9.5 a3.2 3.2 0 1 0 0.01 0",
        1.7f,
    )
}

/** Document / file sheet — pick local file. */
internal val DocumentGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiDocument",
        "M6 4 a1.5 1.5 0 0 1 1.5 -1.5 h6.5 l4 4 v13 a1.5 1.5 0 0 1 -1.5 1.5 h-9 a1.5 1.5 0 0 1 -1.5 -1.5 z " +
            "M14 2.5 v4 h4 M9 12 h6 M9 15.5 h4",
        1.7f,
    )
}

/** "@" — insert workspace file/session mention. */
internal val MentionAtGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiMentionAt",
        "M15.5 12 a3.5 3.5 0 1 1 -7 0 a3.5 3.5 0 0 1 7 0 v1.5 a2.5 2.5 0 0 0 5 0 v-1.5 a8.5 8.5 0 1 0 -3.2 6.7",
        1.7f,
    )
}

/** Window status / panel sliders — Tier 2 compact window status popover trigger. */
internal val WindowStatusGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiWindowStatus",
        "M4 7 h16 M4 12 h16 M4 17 h16 M9 5 v4 M15 10 v4 M11 15 v4",
        1.7f,
    )
}

/** Linear stopwatch / timer — 5h cooldown auto-continue mini-plugin (RL-5). */
internal val CooldownTimerGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiCooldownTimer",
        "M9.5 3 h5 M12 3 v2.2 M12 13 l2.8 -2.8 M19 13 a7 7 0 1 1 -14 0 a7 7 0 0 1 14 0",
        1.7f,
    )
}

/** Git branch / diff icon — workspace changes indicator. */
internal val GitBranchGlyph: ImageVector by lazy {
    strokeIcon(
        "HapiGitBranch",
        "M7 5 a2 2 0 1 0 0.01 0 M7 19 a2 2 0 1 0 0.01 0 M17 8 a2 2 0 1 0 0.01 0 " +
            "M7 7 v10 M17 10 c0 4 -10 3 -10 7",
        1.7f,
    )
}
