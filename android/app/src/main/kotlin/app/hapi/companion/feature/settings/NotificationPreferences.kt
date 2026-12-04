package app.hapi.companion.feature.settings

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/**
 * Foreground keep-alive strategy (PRD v0.9.0 FR-0.1):
 * - [SMART_ON_DEMAND]: default; keeps global SSE foreground service alive whenever
 *   any session is running or awaiting approval, releasing 15 minutes after all
 *   sessions return idle.
 * - [ALWAYS_ON]: keeps global SSE alive whenever paired so newly started desktop
 *   sessions notify immediately.
 */
enum class KeepAliveMode(val storageKey: String, val labelZh: String, val descZh: String) {
    SMART_ON_DEMAND(
        storageKey = "smart_on_demand",
        labelZh = "智能按需",
        descZh = "有任务运行或待审批时自动保活，全部闲置 15 分钟后自动释放省电",
    ),
    ALWAYS_ON(
        storageKey = "always_on",
        labelZh = "全天候常驻",
        descZh = "已配对即持续保持全局连接，电脑新开会话也能秒收提醒",
    ),
    ;

    companion object {
        fun fromStorage(raw: String?): KeepAliveMode =
            entries.firstOrNull { it.storageKey == raw } ?: SMART_ON_DEMAND
    }
}

/**
 * Per-category notification presentation style (PRD v0.9.0 FR-0.2 / RL-4).
 * Default for all categories is [BANNER_MUTED] (gentle visual banner, zero vibration).
 */
enum class AlertStyle(
    val storageKey: String,
    val labelZh: String,
    val vibrates: Boolean,
    val playsSound: Boolean,
    val showsBanner: Boolean,
) {
    OFF("off", "关闭", vibrates = false, playsSound = false, showsBanner = false),
    SILENT("silent", "静默仅通知栏", vibrates = false, playsSound = false, showsBanner = false),
    BANNER_MUTED("banner_muted", "温和横幅无声", vibrates = false, playsSound = false, showsBanner = true),
    SOUND("sound", "仅提示音", vibrates = false, playsSound = true, showsBanner = true),
    VIBRATE("vibrate", "仅震动", vibrates = true, playsSound = false, showsBanner = true),
    SOUND_AND_VIBRATE("sound_and_vibrate", "声音 + 震动", vibrates = true, playsSound = true, showsBanner = true),
    ;

    companion object {
        fun fromStorage(raw: String?): AlertStyle =
            entries.firstOrNull { it.storageKey == raw } ?: BANNER_MUTED
    }
}

enum class AlertCategory(val labelZh: String, val descZh: String) {
    APPROVAL("审批请求", "Agent 请求执行命令、修改文件或等待交互输入"),
    COMPLETED("任务完成", "Agent 结束当前回合回到等待输入状态"),
    ERROR("异常与限流中断", "会话报错退出或触发模型限流冷却"),
}

data class NotificationSettings(
    val approvalStyle: AlertStyle = AlertStyle.BANNER_MUTED,
    val completedStyle: AlertStyle = AlertStyle.BANNER_MUTED,
    val errorStyle: AlertStyle = AlertStyle.BANNER_MUTED,
    val quickApprovalActionsEnabled: Boolean = true,
    val keepAliveMode: KeepAliveMode = KeepAliveMode.SMART_ON_DEMAND,
) {
    fun styleFor(category: AlertCategory): AlertStyle = when (category) {
        AlertCategory.APPROVAL -> approvalStyle
        AlertCategory.COMPLETED -> completedStyle
        AlertCategory.ERROR -> errorStyle
    }
}

class NotificationPreferences(private val dataStore: DataStore<Preferences>) {

    val settings: Flow<NotificationSettings> = dataStore.data.map { prefs ->
        NotificationSettings(
            approvalStyle = AlertStyle.fromStorage(prefs[KEY_APPROVAL_STYLE]),
            completedStyle = AlertStyle.fromStorage(prefs[KEY_COMPLETED_STYLE]),
            errorStyle = AlertStyle.fromStorage(prefs[KEY_ERROR_STYLE]),
            quickApprovalActionsEnabled = prefs[KEY_QUICK_APPROVAL_ACTIONS] ?: true,
            keepAliveMode = KeepAliveMode.fromStorage(prefs[KEY_KEEP_ALIVE_MODE]),
        )
    }

    suspend fun setStyle(category: AlertCategory, style: AlertStyle) {
        val key = when (category) {
            AlertCategory.APPROVAL -> KEY_APPROVAL_STYLE
            AlertCategory.COMPLETED -> KEY_COMPLETED_STYLE
            AlertCategory.ERROR -> KEY_ERROR_STYLE
        }
        dataStore.edit { it[key] = style.storageKey }
    }

    suspend fun setQuickApprovalActionsEnabled(enabled: Boolean) {
        dataStore.edit { it[KEY_QUICK_APPROVAL_ACTIONS] = enabled }
    }

    suspend fun setKeepAliveMode(mode: KeepAliveMode) {
        dataStore.edit { it[KEY_KEEP_ALIVE_MODE] = mode.storageKey }
    }

    companion object {
        private val KEY_APPROVAL_STYLE = stringPreferencesKey("notif_style_approval")
        private val KEY_COMPLETED_STYLE = stringPreferencesKey("notif_style_completed")
        private val KEY_ERROR_STYLE = stringPreferencesKey("notif_style_error")
        private val KEY_QUICK_APPROVAL_ACTIONS = booleanPreferencesKey("notif_quick_approval_actions")
        private val KEY_KEEP_ALIVE_MODE = stringPreferencesKey("keep_alive_mode")
    }
}
