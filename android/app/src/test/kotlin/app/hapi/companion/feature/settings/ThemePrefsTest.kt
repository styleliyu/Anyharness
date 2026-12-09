package app.hapi.companion.feature.settings

import androidx.datastore.preferences.core.edit
import app.hapi.companion.testPreferencesDataStore
import app.hapi.companion.ui.theme.ColorThemePreset
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class ThemePrefsTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private fun newScope(): CoroutineScope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    private fun storeFile(name: String): File = File(tmp.root, "$name.preferences_pb")

    @Test
    fun `theme settings round-trip and survive a cold start`() = runTest {
        val file = storeFile("theme")

        val firstScope = newScope()
        try {
            val prefs = ThemePrefs(testPreferencesDataStore(firstScope, file))
            assertEquals(ThemeSettings(ThemeMode.LIGHT, dynamicColor = false), prefs.settings.first())

            prefs.setMode(ThemeMode.OLED)
            prefs.setDynamicColor(true)
            assertEquals(ThemeSettings(ThemeMode.OLED, dynamicColor = true), prefs.settings.first())
        } finally {
            firstScope.coroutineContext[Job]?.cancelAndJoin()
        }

        val secondScope = newScope()
        try {
            val prefs = ThemePrefs(testPreferencesDataStore(secondScope, file))
            assertEquals(ThemeSettings(ThemeMode.OLED, dynamicColor = true), prefs.settings.first())
        } finally {
            secondScope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `every theme mode round-trips through its storage key`() = runTest {
        val scope = newScope()
        try {
            val prefs = ThemePrefs(testPreferencesDataStore(scope, storeFile("modes")))
            for (mode in ThemeMode.entries) {
                prefs.setMode(mode)
                assertEquals(mode, prefs.settings.first().mode)
            }
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `unknown stored values degrade to defaults`() = runTest {
        val scope = newScope()
        try {
            val dataStore = testPreferencesDataStore(scope, storeFile("junk"))
            dataStore.edit {
                it[ThemePrefs.MODE_KEY] = "amoled-ultra"
                it[ThemePrefs.PRESET_KEY] = "windows-95"
            }
            assertEquals(ThemeMode.LIGHT, ThemePrefs(dataStore).settings.first().mode)
            assertEquals(
                ColorThemePreset.DEFAULT,
                ThemePrefs(dataStore).settings.first().preset,
            )
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test
    fun `color theme preset round-trips and survives a cold start`() = runTest {
        val file = storeFile("preset")

        val firstScope = newScope()
        try {
            val prefs = ThemePrefs(testPreferencesDataStore(firstScope, file))
            prefs.setPreset(ColorThemePreset.NORD)
            assertEquals(
                ColorThemePreset.NORD,
                prefs.settings.first().preset,
            )
            prefs.setPreset(ColorThemePreset.DEFAULT)
            assertEquals(
                ColorThemePreset.DEFAULT,
                prefs.settings.first().preset,
            )
            prefs.setPreset(ColorThemePreset.NORD)
        } finally {
            firstScope.coroutineContext[Job]?.cancelAndJoin()
        }

        val secondScope = newScope()
        try {
            val prefs = ThemePrefs(testPreferencesDataStore(secondScope, file))
            assertEquals(
                ColorThemePreset.NORD,
                prefs.settings.first().preset,
            )
        } finally {
            secondScope.coroutineContext[Job]?.cancelAndJoin()
        }
    }
}
