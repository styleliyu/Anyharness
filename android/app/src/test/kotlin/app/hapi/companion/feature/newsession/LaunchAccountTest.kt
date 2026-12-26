package app.hapi.companion.feature.newsession

import app.hapi.data.auth.JwtClaims
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class LaunchAccountTest {
    private val claims = JwtClaims(uid = 44, ns = "组:一", deviceId = "paired-device", expiresAtMs = 90)
    private val origin = "https://hub.example"

    @Test fun renewalAndUrlNormalizationKeepTheSameKey() {
        val account = assertNotNull(LaunchAccount.from(origin, claims, "first"))
        val renewed = LaunchAccount.from("https://HUB.EXAMPLE:443/", claims.copy(expiresAtMs = 150), "first")
        assertEquals(account, renewed)
        assertEquals("组:一", account.namespace)
        assertFalse(account.key.contains("hub.example"))
        assertFalse(account.key.contains("paired-device"))
    }

    @Test fun newPairingNamespaceHubDeviceOrOwnerNeverClaimsAnotherDraft() {
        val original = assertNotNull(LaunchAccount.from(origin, claims, "first"))
        val accounts = listOf(
            LaunchAccount.from(origin, claims, "second"),
            LaunchAccount.from(origin, claims.copy(uid = 55), "first"),
            LaunchAccount.from(origin, claims.copy(ns = "组:二"), "first"),
            LaunchAccount.from(origin, claims.copy(deviceId = "other"), "first"),
            LaunchAccount.from("https://other.example", claims, "first"),
        )
        for (account in accounts) assertNotEquals(original.key, assertNotNull(account).key)
    }

    @Test fun existingManualPairingSurvivesRenewalUntilExplicitlyReplaced() {
        val manual = claims.copy(deviceId = null)
        val original = assertNotNull(LaunchAccount.from(origin, manual, null))
        assertEquals(original, LaunchAccount.from(origin, manual.copy(expiresAtMs = 180), null))
        assertNotEquals(original.key, assertNotNull(LaunchAccount.from(origin, manual, "new")).key)
    }

    @Test fun incompleteIdentityDoesNotCreateAFallbackPartition() {
        assertNull(LaunchAccount.from(origin, null, "first"))
        assertNull(LaunchAccount.from(origin, claims.copy(uid = null), "first"))
        assertNull(LaunchAccount.from(origin, claims.copy(ns = " "), "first"))
        assertNull(LaunchAccount.from(origin, claims, ""))
        assertNull(LaunchAccount.from("invalid", claims, "first"))
    }
}
