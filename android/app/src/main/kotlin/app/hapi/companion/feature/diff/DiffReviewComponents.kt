package app.hapi.companion.feature.diff

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.feature.home.AnyHarnessColors

@Composable
internal fun DiffTopToolbar(
    scope: DiffScope,
    onScopeChange: (DiffScope) -> Unit,
    totalAdded: Int,
    totalRemoved: Int,
    allExpanded: Boolean,
    onToggleExpandAll: () -> Unit,
    softWrap: Boolean,
    onToggleSoftWrap: () -> Unit,
    onOpenFileTree: () -> Unit,
    fileTreeEnabled: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val filter: @Composable RowScope.() -> Unit = {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
        ) {
            Row(modifier = Modifier.padding(2.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                ScopePill(
                    label = "上一轮",
                    selected = scope == DiffScope.LAST_TURN,
                    onClick = { onScopeChange(DiffScope.LAST_TURN) },
                )
                ScopePill(
                    label = "未提交",
                    selected = scope == DiffScope.UNCOMMITTED,
                    onClick = { onScopeChange(DiffScope.UNCOMMITTED) },
                )
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
        ) {
            if (totalAdded > 0 || totalRemoved > 0) {
                Text(
                    "+$totalAdded",
                    color = AnyHarnessColors.Emerald,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "-$totalRemoved",
                    color = AnyHarnessColors.CoralRed,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
    val actions: @Composable RowScope.() -> Unit = {
        IconButton(onClick = onToggleExpandAll, modifier = Modifier.size(48.dp)) {
            Icon(
                imageVector = if (allExpanded) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                contentDescription = if (allExpanded) "全部折叠" else "全部展开",
                modifier = Modifier.size(18.dp),
            )
        }
        Surface(
            shape = RoundedCornerShape(8.dp),
            color = if (softWrap) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.clickable(onClick = onToggleSoftWrap).heightIn(min = 48.dp),
        ) {
            Text(
                text = if (softWrap) "折行" else "横滑",
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                color = if (softWrap) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 12.dp),
            )
        }
        IconButton(onClick = onOpenFileTree, enabled = fileTreeEnabled, modifier = Modifier.size(48.dp)) {
            Icon(
                imageVector = Icons.AutoMirrored.Filled.List,
                contentDescription = "文件树筛选",
                modifier = Modifier.size(18.dp),
            )
        }
        IconButton(onClick = onRefresh, modifier = Modifier.size(48.dp)) {
            Icon(
                imageVector = Icons.Default.Refresh,
                contentDescription = "刷新改动",
                modifier = Modifier.size(18.dp),
            )
        }
    }
    BoxWithConstraints(modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp)) {
        val compact = maxWidth < 404.dp || LocalDensity.current.fontScale > 1.15f
        if (compact) {
            Column {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp), content = filter)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween, content = actions)
            }
        } else {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                filter()
                actions()
            }
        }
    }
}

@Composable
private fun ScopePill(label: String, selected: Boolean, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (selected) MaterialTheme.colorScheme.primary else androidx.compose.ui.graphics.Color.Transparent,
        modifier = Modifier.clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            color = if (selected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
        )
    }
}
