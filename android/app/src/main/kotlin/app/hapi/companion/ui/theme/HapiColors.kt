package app.hapi.companion.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * Semantic color tokens that Material3's scheme does not cover: markdown,
 * code, and diff surfaces. Values mirror the web client's CSS custom
 * properties (`web/src/index.css`) for its light / dark / OLED themes so both
 * clients read the same.
 *
 * [HapiExtendedColors.warning] extends the set with the amber caution accent
 * the web renders via Tailwind's `text-amber-500`; here it splits per theme
 * so small text keeps WCAG-AA contrast (amber-700 on light, amber-400 on
 * dark/OLED). Being outside the M3 scheme also keeps it stable under dynamic
 * color, where `tertiary` follows the wallpaper.
 */
@Immutable
data class HapiExtendedColors(
    /** True for the dark and OLED sets -- drives syntax highlight themes. */
    val isDark: Boolean,
    val codeBackground: Color,
    val codeHeaderBackground: Color,
    val codeHeaderForeground: Color,
    val inlineCodeBackground: Color,
    val inlineCodeForeground: Color,
    val blockquoteBackground: Color,
    val blockquoteBar: Color,
    val blockquoteForeground: Color,
    val tableBackground: Color,
    val tableHeaderBackground: Color,
    val divider: Color,
    val diffAddBackground: Color,
    val diffAddText: Color,
    val diffRemoveBackground: Color,
    val diffRemoveText: Color,
    val diffHunkBackground: Color,
    val link: Color,
    val hint: Color,
    /** Amber caution accent for warning bands (context indicator, cautions). */
    val warning: Color,
)

/** Claude Editorial Parchment Light extended tokens (DESIGN.md #ds-claude). */
val HapiLightExtendedColors = HapiExtendedColors(
    isDark = false,
    codeBackground = Color(0xFFEFE8DC),
    codeHeaderBackground = Color(0xFFE5DCCB),
    codeHeaderForeground = Color(0xFF6E6A61),
    inlineCodeBackground = Color(0xFFEFE8DC),
    inlineCodeForeground = Color(0xFF1F2E28),
    blockquoteBackground = Color(0xFFFBF8F3),
    blockquoteBar = Color(0xFFB85C3D),
    blockquoteForeground = Color(0xFF4E4A42),
    tableBackground = Color(0xFFFBF8F3),
    tableHeaderBackground = Color(0xFFEDE5D8),
    divider = Color(0xFFDDD3C4),
    diffAddBackground = Color(0xFFE3ECE4),
    diffAddText = Color(0xFF1F2E28),
    diffRemoveBackground = Color(0xFFF7E4E1),
    diffRemoveText = Color(0xFF7A261B),
    diffHunkBackground = Color(0xFFEDE5D8),
    link = Color(0xFFB85C3D),
    hint = Color(0xFF6E6A61),
    // Deep warm amber: > 5.2:1 WCAG-AA contrast on both Parchment Light and stock light surfaces.
    warning = Color(0xFF9A5B13),
)

/** Claude Editorial Warm Dark extended tokens (DESIGN.md #ds-claude). */
val HapiDarkExtendedColors = HapiExtendedColors(
    isDark = true,
    codeBackground = Color(0xFF22201D),
    codeHeaderBackground = Color(0xFF2A2723),
    codeHeaderForeground = Color(0xFFA8A095),
    inlineCodeBackground = Color(0xFF2D2A25),
    inlineCodeForeground = Color(0xFFF2ECE1),
    blockquoteBackground = Color(0xFF22201D),
    blockquoteBar = Color(0xFFD67A59),
    blockquoteForeground = Color(0xFFD8D0C3),
    tableBackground = Color(0xFF22201D),
    tableHeaderBackground = Color(0xFF2A2723),
    divider = Color(0xFF34312B),
    diffAddBackground = Color(0xFF1D2B20),
    diffAddText = Color(0xFFD6E6D8),
    diffRemoveBackground = Color(0xFF35211F),
    diffRemoveText = Color(0xFFF6D2CE),
    diffHunkBackground = Color(0xFF2A2723),
    link = Color(0xFFE59A7C),
    hint = Color(0xFF9C9589),
    warning = Color(0xFFD7A055),
)

/**
 * Mirrors `[data-theme="oled"]` tokens: pure-black canvas, elevation from
 * borders instead of gray fills.
 */
val HapiOledExtendedColors = HapiExtendedColors(
    isDark = true,
    codeBackground = Color(0xFF0E0E10),
    codeHeaderBackground = Color(0xFF161618),
    codeHeaderForeground = Color(0xFFC4CBD6),
    inlineCodeBackground = Color(0xFF1A1A1D),
    inlineCodeForeground = Color(0xFFF5F7FA),
    blockquoteBackground = Color(0xFF131316),
    blockquoteBar = Color(0xFF3A3A40),
    blockquoteForeground = Color(0xFFD7DDE6),
    tableBackground = Color(0xFF0E0E10),
    tableHeaderBackground = Color(0xFF161618),
    divider = Color(0xFF26262A),
    diffAddBackground = Color(0xFF07251A),
    diffAddText = Color(0xFFC9D1D9),
    diffRemoveBackground = Color(0xFF2C1217),
    diffRemoveText = Color(0xFFC9D1D9),
    diffHunkBackground = Color(0xFF161618),
    link = Color(0xFF4EA1FF),
    hint = Color(0xFF8E8E93),
    // Amber-400 on the pure-black canvas.
    warning = Color(0xFFFBBF24),
)

val LocalHapiExtendedColors = staticCompositionLocalOf { HapiLightExtendedColors }

/** `MaterialTheme.hapi.codeBackground` etc. -- provided by [HapiTheme]. */
val MaterialTheme.hapi: HapiExtendedColors
    @Composable
    @ReadOnlyComposable
    get() = LocalHapiExtendedColors.current
