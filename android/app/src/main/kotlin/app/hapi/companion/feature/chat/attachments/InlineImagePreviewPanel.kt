package app.hapi.companion.feature.chat.attachments

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@Suppress("ArrayInDataClass")
data class InlineImagePreviewItem(
    val id: String,
    val filename: String,
    val highResBytes: ByteArray? = null,
    val previewUrl: String? = null,
)

data class InlineImagePreviewState(
    val items: List<InlineImagePreviewItem>,
    val initialIndex: Int = 0,
)

/**
 * Shared composition local so both Composer thumbnails and sent UserTextBlock image grids
 * launch the same non-blocking high-res preview panel right above the composer (B19, B20).
 */
val LocalInlineImagePreview = staticCompositionLocalOf<((InlineImagePreviewState) -> Unit)?> { null }

/**
 * Non-blocking high-res image preview panel docked directly above `ChatComposer`.
 * Keeps the composer and IME keyboard completely interactive so the user can view/zoom/swipe
 * images while typing descriptions.
 */
@Composable
fun InlineImagePreviewPanel(
    state: InlineImagePreviewState,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (state.items.isEmpty()) return
    BackHandler(onBack = onClose)

    val safeInitial = state.initialIndex.coerceIn(0, state.items.lastIndex)
    val pagerState = rememberPagerState(initialPage = safeInitial) { state.items.size }
    val scope = rememberCoroutineScope()
    var currentZoom by remember { mutableFloatStateOf(1f) }

    LaunchedEffect(state) {
        val target = state.initialIndex.coerceIn(0, state.items.lastIndex)
        if (pagerState.currentPage != target) {
            pagerState.scrollToPage(target)
        }
        currentZoom = 1f
    }

    LaunchedEffect(pagerState.currentPage) {
        currentZoom = 1f
    }

    val currentItem = state.items.getOrNull(pagerState.currentPage) ?: state.items.first()

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        shadowElevation = 4.dp,
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            // Compact control bar: <  1 / N  >  filename  ×
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (state.items.size > 1) {
                    val hasPrev = pagerState.currentPage > 0
                    val hasNext = pagerState.currentPage < state.items.lastIndex
                    NavPillButton(
                        text = "‹",
                        enabled = hasPrev,
                        onClick = {
                            if (hasPrev) {
                                scope.launch { pagerState.animateScrollToPage(pagerState.currentPage - 1) }
                            }
                        },
                    )
                    Text(
                        text = "${pagerState.currentPage + 1} / ${state.items.size}",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    NavPillButton(
                        text = "›",
                        enabled = hasNext,
                        onClick = {
                            if (hasNext) {
                                scope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) }
                            }
                        },
                    )
                }
                Text(
                    text = currentItem.filename,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (currentZoom > 1.05f) {
                    Surface(
                        onClick = { currentZoom = 1f },
                        shape = RoundedCornerShape(999.dp),
                        color = MaterialTheme.colorScheme.primaryContainer,
                    ) {
                        Text(
                            text = "重置缩放",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
                Surface(
                    onClick = onClose,
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerHighest,
                    modifier = Modifier.size(26.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = "×",
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }

            // Zoomable HorizontalPager image stage (locks swipe while zoomed in)
            HorizontalPager(
                state = pagerState,
                userScrollEnabled = currentZoom <= 1.05f,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(260.dp)
                    .padding(start = 8.dp, end = 8.dp, bottom = 8.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color(0xFF141311)),
            ) { page ->
                val item = state.items[page]
                val decoded by rememberHighResPreviewImage(
                    highResBytes = item.highResBytes,
                    previewUrl = item.previewUrl,
                )
                var scale by remember(item.id, page) { mutableFloatStateOf(1f) }
                var offset by remember(item.id, page) { mutableStateOf(Offset.Zero) }

                LaunchedEffect(currentZoom) {
                    if (currentZoom <= 1.01f && scale > 1.01f) {
                        scale = 1f
                        offset = Offset.Zero
                    }
                }

                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .pointerInput(item.id) {
                            detectTapGestures(
                                onDoubleTap = {
                                    if (scale > 1.2f) {
                                        scale = 1f
                                        offset = Offset.Zero
                                    } else {
                                        scale = 2.4f
                                    }
                                    currentZoom = scale
                                },
                            )
                        }
                        .pointerInput(item.id) {
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = false)
                                do {
                                    val event = awaitPointerEvent()
                                    val zoomChange = event.calculateZoom()
                                    val panChange = event.calculatePan()
                                    val isPinching = event.changes.count { it.pressed } >= 2 || kotlin.math.abs(zoomChange - 1f) > 0.005f
                                    if (isPinching || scale > 1.02f) {
                                        val nextScale = (scale * zoomChange).coerceIn(1f, 4f)
                                        if (nextScale > 1.02f) {
                                            val maxPan = (nextScale - 1f) * 320f
                                            offset = Offset(
                                                x = (offset.x + panChange.x).coerceIn(-maxPan, maxPan),
                                                y = (offset.y + panChange.y).coerceIn(-maxPan, maxPan),
                                            )
                                        } else {
                                            offset = Offset.Zero
                                        }
                                        scale = nextScale
                                        currentZoom = nextScale
                                        event.changes.forEach { change ->
                                            if (change.pressed) change.consume()
                                        }
                                    }
                                } while (event.changes.any { it.pressed })
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    when (val img = decoded) {
                        is PreviewImage.Ready -> Image(
                            bitmap = img.bitmap,
                            contentDescription = item.filename,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxSize()
                                .graphicsLayer {
                                    scaleX = scale
                                    scaleY = scale
                                    translationX = offset.x
                                    translationY = offset.y
                                },
                        )
                        PreviewImage.Loading -> CircularProgressIndicator(
                            modifier = Modifier.size(24.dp),
                            strokeWidth = 2.dp,
                            color = Color.White,
                        )
                        PreviewImage.Unavailable -> Text(
                            text = "无法解码此图片",
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xCCFFFFFF),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun NavPillButton(
    text: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHighest.copy(alpha = if (enabled) 1f else 0.4f),
        modifier = Modifier.size(24.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Text(
                text = text,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.35f),
            )
        }
    }
}
