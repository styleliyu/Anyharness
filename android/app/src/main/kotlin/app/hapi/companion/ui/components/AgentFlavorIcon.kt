package app.hapi.companion.ui.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme

/**
 * Brand logo per active agent flavor (`agy`, `codex`, `dsh`).
 * Unknown / custom ACP flavors fall back to a compact two-letter badge.
 */
@Composable
fun AgentFlavorIcon(flavor: String?, modifier: Modifier = Modifier.size(16.dp)) {
    val normalized = flavor?.trim()?.lowercase().orEmpty()
    val iconRes = COLOR_FLAVOR_ICONS[normalized]
    if (iconRes != null) {
        Image(
            painter = painterResource(iconRes),
            contentDescription = null,
            modifier = modifier,
        )
    } else {
        Box(
            modifier = modifier.background(
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                shape = RoundedCornerShape(3.dp),
            ),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = normalized.take(2).replaceFirstChar { it.uppercase() }.ifEmpty { "Un" },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 8.sp,
                lineHeight = 8.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

private val COLOR_FLAVOR_ICONS: Map<String, Int> = mapOf(
    "agy" to R.drawable.ic_agent_agy,
    "codex" to R.drawable.ic_agent_codex,
    "dsh" to R.drawable.ic_agent_dsh,
)

// -------------------------------------------------------------- preview --

@Composable
private fun AgentFlavorIconStrip() {
    Column(
        modifier = Modifier.padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val flavors = listOf("agy", "codex", "dsh", "mystery")
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            flavors.forEach { flavor -> AgentFlavorIcon(flavor) }
        }
    }
}

@Preview(showBackground = true, name = "Agent icons · light")
@Composable
private fun AgentFlavorIconPreviewLight() {
    HapiTheme(darkTheme = false, dynamicColor = false) {
        Surface { AgentFlavorIconStrip() }
    }
}

@Preview(showBackground = true, name = "Agent icons · dark")
@Composable
private fun AgentFlavorIconPreviewDark() {
    HapiTheme(darkTheme = true, dynamicColor = false) {
        Surface { AgentFlavorIconStrip() }
    }
}
