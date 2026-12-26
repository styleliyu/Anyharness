package app.hapi.companion.feature.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.hapi.companion.feature.pairing.BindPrefill
import app.hapi.companion.feature.pairing.ManualEntryScreen
import app.hapi.companion.feature.pairing.PairingError
import app.hapi.companion.feature.pairing.PairingScreen
import app.hapi.companion.feature.pairing.PairingStatus
import app.hapi.companion.feature.pairing.PairingUiState
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.DshBillingSnapshot
import app.hapi.protocol.wire.SqliteStorageUsageResponse
import app.hapi.protocol.wire.UsageSummaryBucket
import app.hapi.protocol.wire.UsageSummaryRange
import app.hapi.protocol.wire.UsageSummaryResponse
import app.hapi.protocol.wire.UsageSummaryTotals
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class SettingsDisclosureTest {
    @get:Rule val compose = createComposeRule()

    private fun renderNarrow(content: @Composable () -> Unit) {
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.4f)) {
                    Column(Modifier.width(288.dp).height(380.dp).verticalScroll(rememberScrollState())) {
                        content()
                    }
                }
            }
        }
    }

    @Test fun computerAddressesAndDiagnosticsRequireOpeningAndResetWhenSwitching() {
        val first = "https://work.example"
        val other = "https://second.example:8443"
        val active = mutableStateOf(first)
        val switched = mutableListOf<String>()
        renderNarrow {
            ComputerSwitcher(active.value, listOf(first, other), "工作电脑") {
                switched += it
                active.value = it
            }
            ConnectionDiagnosticsEntry(null, active.value, "工作电脑", false, "device-sample")
            MobileUpdateEntry(active.value)
        }

        compose.onNodeWithText("切换电脑").assertIsDisplayed()
        compose.onNodeWithText("手机应用更新").assertExists()
        compose.onNodeWithText("当前安装", substring = true).assertDoesNotExist()
        compose.onNodeWithText(first).assertDoesNotExist()
        compose.onNodeWithText(other).assertDoesNotExist()
        compose.onNodeWithText("device-sample", substring = true).assertDoesNotExist()
        compose.onNodeWithText("协议", substring = true).assertDoesNotExist()
        compose.onNodeWithText("连接详情与诊断").performScrollTo().performClick()
        compose.onNodeWithText(first).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("设备标识 device-sample").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("复制脱敏诊断包").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("切换电脑").performScrollTo().performClick()
        compose.onNodeWithText(other).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf(other), switched) }
        compose.onNodeWithText("device-sample", substring = true).assertDoesNotExist()
        compose.onNodeWithText(first).assertDoesNotExist()
        compose.onNodeWithText(other).assertDoesNotExist()
    }

    @Test fun pairingErrorsExplainTheNextActionBeforeOptionalTechnicalDetails() {
        val failure = mutableStateOf<PairingError>(PairingError.Unreachable("https://work.example/path?token=private"))
        renderNarrow {
            PairingStatus(PairingUiState.Error(failure.value), onDismissError = {})
        }
        compose.onNodeWithText("暂时连不上电脑", substring = true).assertIsDisplayed()
        compose.onNodeWithText("work.example", substring = true).assertDoesNotExist()
        compose.onNodeWithText("查看详情").performScrollTo().performClick()
        compose.onNodeWithText("https://work.example").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("private", substring = true).assertDoesNotExist()

        compose.runOnIdle { failure.value = PairingError.ProtocolMismatch(17, 16) }
        compose.onNodeWithText("手机应用需要更新", substring = true).assertExists()
        compose.onNodeWithText("v17", substring = true).assertDoesNotExist()
        compose.onNodeWithText("查看详情").performScrollTo().performClick()
        compose.onNodeWithText("v17", substring = true).assertExists()
        compose.onNodeWithText("收起详情").performScrollTo().performClick()
        compose.onNodeWithText("v17", substring = true).assertDoesNotExist()

        compose.runOnIdle { failure.value = PairingError.AuthFailed(503) }
        compose.onNodeWithText("HTTP", substring = true).assertDoesNotExist()
        compose.onNodeWithText("查看详情").performScrollTo().performClick()
        compose.onNodeWithText("HTTP 503").assertExists()
        compose.runOnIdle { failure.value = PairingError.TokenRejected }
        compose.onNodeWithText("配对信息已失效", substring = true).assertExists()
        compose.onNodeWithText("CLI_API_TOKEN", substring = true).assertDoesNotExist()
        compose.onNodeWithText("查看详情").assertDoesNotExist()
    }

    @Test fun storagePathRequiresOpeningAndRetryStaysAccessible() {
        val path = "/private/desktop/hub.db"
        var retries = 0
        renderNarrow {
            StorageUsageCard(SqliteStorageUsageResponse(path, 100, 0, 0, 100))
            DashboardError(isForbidden = false, onRetry = { retries++ })
        }
        compose.onNodeWithText(path).assertDoesNotExist()
        compose.onNodeWithText("存储详情").performScrollTo().performClick()
        compose.onNodeWithText(path).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("存储详情").performScrollTo().performClick()
        compose.onNodeWithText(path).assertDoesNotExist()
        compose.onNodeWithText("重试").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, retries) }
    }

    @Test fun usageNamesAssistantsAndKeepsBillingPrivateUntilOpened() {
        val record = UsageSummaryBucket("agy", 2, 1, 0, 0, 3, 2, 1)
        val billing = mutableStateOf(DshBillingSnapshot(lastBalance = 731.25, todayUsage = 1.5))
        val summary = UsageSummaryResponse(
            range = UsageSummaryRange(),
            totals = UsageSummaryTotals(4, 2, 0, 0, 6, 4, 2, 2),
            daily = emptyList(),
            byAgent = listOf(record, record.copy(key = "dsh")),
            byModel = listOf(record.copy(key = "model-7")),
            updatedAt = 100L,
            sourceMode = "native",
        )
        renderNarrow {
            UsageSummaryContent(summary.copy(dshBilling = billing.value), emptyList())
        }
        compose.onNodeWithText("原生账本", substring = true).assertDoesNotExist()
        compose.onNodeWithText("agy").assertDoesNotExist()
        compose.onNodeWithText("dsh").assertDoesNotExist()
        compose.onNodeWithText("Antigravity").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("DeepSeek").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("model-7").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("731.25", substring = true).assertDoesNotExist()
        compose.onNodeWithText("DeepSeek 账户").performScrollTo().performClick()
        compose.onNodeWithText("来自电脑上的 DeepSeek 账单记录").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("¥731.25").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("¥1.50").assertExists()
        compose.runOnIdle { billing.value = DshBillingSnapshot(lastBalance = 45.75) }
        compose.onNodeWithText("¥731.25").assertDoesNotExist()
        compose.onNodeWithText("¥45.75").assertDoesNotExist()
        compose.onNodeWithText("DeepSeek 账户").performScrollTo().performClick()
        compose.onNodeWithText("¥45.75").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("DeepSeek 账户").performScrollTo().performClick()
        compose.onNodeWithText("¥45.75").assertDoesNotExist()
    }

    @Test fun pairingConfirmationShowsOnlyTheTargetUntilTheUserChoosesAnAction() {
        val target = BindPrefill(
            "https://work.example", "private-pair-value", alreadyPaired = false,
            lanUrl = "http://192.168.1.25:3010",
        )
        var confirmed = 0
        compose.setContent {
            HapiTheme {
                PairingScreen(
                    state = PairingUiState.Idle,
                    prefill = target,
                    notice = null,
                    onDismissNotice = {},
                    onScanQr = {},
                    onManualEntry = {},
                    onPairPrefill = { confirmed++ },
                    onSwitchToPrefilledHub = {},
                    onDismissPrefill = {},
                    onDismissError = {},
                )
            }
        }
        compose.onNodeWithText(target.hubUrl).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("同一网络下可直连 http://192.168.1.25:3010").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(target.accessToken, substring = true).assertDoesNotExist()
        compose.onNodeWithText("手机应用更新").assertExists()
        compose.onNodeWithText("当前安装", substring = true).assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, confirmed) }
        compose.onNodeWithText("立即配对").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(1, confirmed) }
    }

    @Test fun manualPairingStillPassesThePastedLinkOnlyOnSubmit() {
        var submitted: Triple<String, String, String?>? = null
        compose.setContent {
            HapiTheme {
                ManualEntryScreen(
                    state = PairingUiState.Idle,
                    onPair = { url, credential, lan -> submitted = Triple(url, credential, lan) },
                    onBack = {},
                    onDismissError = {},
                )
            }
        }
        compose.onNodeWithText("手机应用更新").assertDoesNotExist()
        compose.onNodeWithText("局域网地址（可选）").assertDoesNotExist()
        compose.onNodeWithText("添加局域网地址").performScrollTo().performClick()
        compose.onNodeWithText("局域网地址（可选）").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("移除局域网地址").performScrollTo().performClick()
        compose.onNodeWithText("局域网地址（可选）").assertDoesNotExist()
        compose.onAllNodes(hasSetTextAction())[0].performTextInput(
            "hapicompanion://bind?hub=https%3A%2F%2Fwork.example&code=sample-only",
        )
        compose.onNodeWithText("已填入配对信息").assertExists()
        compose.onNodeWithText("手机应用更新").assertExists()
        compose.runOnIdle { assertEquals(null, submitted) }
        compose.onNodeWithText("配对").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(Triple("https://work.example", "sample-only", null), submitted) }
    }

    @Test fun pastedLanAddressIsVisibleAndCanBeRemovedWithoutChangingThePrimaryTarget() {
        val pairings = mutableListOf<Triple<String, String, String?>>()
        compose.setContent {
            HapiTheme {
                ManualEntryScreen(
                    state = PairingUiState.Idle,
                    onPair = { url, credential, lan -> pairings += Triple(url, credential, lan) },
                    onBack = {},
                    onDismissError = {},
                )
            }
        }
        val primary = compose.onAllNodes(hasSetTextAction())[0]
        primary.performTextReplacement("http://")
        compose.onNodeWithText("手机应用更新").assertDoesNotExist()
        compose.onNodeWithText("配对").assertIsNotEnabled()
        primary.performTextReplacement(
            "hapicompanion://bind?hub=https%3A%2F%2Fwork.example%2F%3Fnote%3Dhidden-value" +
                "&code=sample-only&lan=http%3A%2F%2F192.168.1.25%3A3010",
        )
        compose.onNodeWithText("hidden-value", substring = true).assertDoesNotExist()
        compose.onNodeWithText("http://192.168.1.25:3010").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("配对").performScrollTo().performClick()
        compose.onNodeWithText("移除局域网地址").performScrollTo().performClick()
        compose.onNodeWithText("http://192.168.1.25:3010").assertDoesNotExist()
        compose.onNodeWithText("配对").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(
                listOf(
                    Triple("https://work.example", "sample-only", "http://192.168.1.25:3010"),
                    Triple("https://work.example", "sample-only", null),
                ),
                pairings,
            )
        }
    }
}
