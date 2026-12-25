package app.hapi.data.auth

import app.cash.turbine.test
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest

class HubRegistryTest {

    @Test fun aCancelledSwitchNeverExposesAnAddressThatWasNotSaved() = runTest {
        val entered = CompletableDeferred<Unit>()
        val commit = CompletableDeferred<Unit>()
        val disk = InMemoryHubRegistryStorage()
        var pause = false
        val registry = HubRegistry(object : HubRegistryStorage by disk {
            override suspend fun write(value: String) {
                if (pause) {
                    entered.complete(Unit)
                    commit.await()
                }
                disk.write(value)
            }
        })
        val first = registry.addHub("https://hub.one")
        val second = requireNotNull(registry.addHub("https://hub.two", makeActive = false))
        pause = true
        val pending = async { registry.setActiveHub(second) }
        entered.await()
        assertEquals(first, registry.activeHubUrl)
        pending.cancelAndJoin()
        val cold = HubRegistry(disk)
        cold.load()
        assertEquals(cold.state.value, registry.state.value)

        commit.complete(Unit)
        assertTrue(registry.setActiveHub(second))
        cold.load()
        assertEquals(second, cold.activeHubUrl)
        assertEquals(second, registry.activeHubUrl)
    }

    @Test fun rePairingTheActiveAddressSignalsNewCredentialsWithoutPersistingTheRevision() = runTest {
        val storage = InMemoryHubRegistryStorage()
        val registry = HubRegistry(object : HubRegistryStorage by storage {
            override suspend fun write(value: String) {
                check(storage.stored == null) { "A transient pairing revision must not write the roster" }
                storage.write(value)
            }
        })
        val secrets = InMemoryCredentialStore()
        val url = "https://hub.one"
        registry.pair(secrets, HubCredentials(url, "original"))
        val before = registry.state.value
        registry.pair(secrets, HubCredentials("HTTPS://HUB.ONE/", "new"))
        assertEquals(HubCredentials(url, "new"), secrets.get(url))
        val replaced = registry.state.value
        assertEquals(before.copy(pairingRevision = before.pairingRevision + 1), replaced)
        registry.setActiveHub(url)
        assertEquals(replaced, registry.state.value)
        val reloaded = HubRegistry(storage)
        reloaded.load()
        assertEquals(before, reloaded.state.value)
    }

    @Test fun rejectedPairSwitchAndRemovalKeepTheLastDurableRosterAndCredentials() = runTest {
        val disk = InMemoryHubRegistryStorage()
        var reject = false
        val registry = HubRegistry(object : HubRegistryStorage by disk {
            override suspend fun write(value: String) {
                if (reject) throw IOException("full")
                disk.write(value)
            }
        })
        val secrets = InMemoryCredentialStore()
        val first = HubCredentials("https://a.example", "a")
        val second = HubCredentials("https://b.example", "b")
        registry.pair(secrets, first)
        registry.pair(secrets, second)
        val before = registry.state.value
        reject = true
        assertFailsWith<IOException> { registry.setActiveHub(first.hubUrl) }
        assertFailsWith<IOException> { registry.pair(secrets, first.copy(accessToken = "new")) }
        assertFailsWith<IOException> { registry.removeHub(second.hubUrl, secrets) }
        assertEquals(first, secrets.get(first.hubUrl))
        assertEquals(second, secrets.get(second.hubUrl))
        assertEquals(before, registry.state.value)
        val cold = HubRegistry(disk)
        cold.load()
        assertEquals(before, cold.state.value)
        reject = false
        assertTrue(registry.removeHub(second.hubUrl, secrets))
        assertEquals(first.hubUrl, registry.activeHubUrl)
        assertNull(secrets.get(second.hubUrl))
    }

    @Test fun cancellationDuringRegistrationDoesNotLeaveAnOrphanCredential() = runTest {
        val entered = CompletableDeferred<Unit>()
        val registry = HubRegistry(object : HubRegistryStorage {
            override suspend fun read(): String? = null
            override suspend fun write(value: String) {
                entered.complete(Unit)
                CompletableDeferred<Unit>().await()
            }
        })
        val secrets = InMemoryCredentialStore()
        val account = HubCredentials("https://a.example", "a")
        val pending = async { registry.pair(secrets, account) }
        entered.await()
        assertEquals(account, secrets.get(account.hubUrl))
        pending.cancelAndJoin()
        assertNull(secrets.get(account.hubUrl))
        assertEquals(HubRegistryState(), registry.state.value)
    }

    @Test fun failedRegistrationDoesNotRollBackAnotherCredentialWriter() = runTest {
        val secrets = InMemoryCredentialStore()
        val renewed = HubCredentials("https://a.example", "renewed")
        val registry = HubRegistry(object : HubRegistryStorage {
            override suspend fun read(): String? = null
            override suspend fun write(value: String) {
                secrets.set(renewed)
                throw IOException("full")
            }
        })
        assertFailsWith<IOException> { registry.pair(secrets, renewed.copy(accessToken = "earlier")) }
        assertEquals(renewed, secrets.get(renewed.hubUrl))
        assertEquals(HubRegistryState(), registry.state.value)
    }

    @Test
    fun `add normalizes activates and preserves order`() = runTest {
        val registry = HubRegistry(InMemoryHubRegistryStorage())

        registry.state.test {
            assertEquals(HubRegistryState(), awaitItem())

            assertEquals("https://hub.one", registry.addHub("HTTPS://Hub.One/some/path?x=1"))
            assertEquals(
                HubRegistryState(hubs = listOf("https://hub.one"), activeHubUrl = "https://hub.one"),
                awaitItem(),
            )

            assertEquals("https://hub.two:8443", registry.addHub("https://hub.two:8443/", makeActive = false))
            with(awaitItem()) {
                assertEquals(listOf("https://hub.one", "https://hub.two:8443"), hubs)
                assertEquals("https://hub.one", activeHubUrl)
            }

            // Re-adding an existing hub with makeActive just re-activates it.
            assertEquals("https://hub.two:8443", registry.addHub("https://hub.two:8443"))
            with(awaitItem()) {
                assertEquals(listOf("https://hub.one", "https://hub.two:8443"), hubs)
                assertEquals("https://hub.two:8443", activeHubUrl)
            }
        }
    }

    @Test
    fun `invalid urls are rejected`() = runTest {
        val registry = HubRegistry(InMemoryHubRegistryStorage())
        assertNull(registry.addHub("not a url"))
        assertNull(registry.addHub("http://x"))
        assertNull(registry.addHub("ftp://x"))
        assertEquals(HubRegistryState(), registry.state.value)
    }

    @Test
    fun `removing the active hub falls back to the first remaining`() = runTest {
        val registry = HubRegistry(InMemoryHubRegistryStorage())
        registry.addHub("https://a.example")
        registry.addHub("https://b.example")
        assertEquals("https://b.example", registry.activeHubUrl)

        assertTrue(registry.removeHub("https://b.example/ignored/path"))
        assertEquals(listOf("https://a.example"), registry.state.value.hubs)
        assertEquals("https://a.example", registry.activeHubUrl)

        assertTrue(registry.removeHub("https://a.example"))
        assertEquals(HubRegistryState(), registry.state.value)
        assertFalse(registry.removeHub("https://a.example"))
    }

    @Test
    fun `setActiveHub only accepts known hubs`() = runTest {
        val registry = HubRegistry(InMemoryHubRegistryStorage())
        registry.addHub("https://a.example")
        registry.addHub("https://b.example")

        assertTrue(registry.setActiveHub("https://a.example"))
        assertEquals("https://a.example", registry.activeHubUrl)
        assertFalse(registry.setActiveHub("https://unknown.example"))
        assertEquals("https://a.example", registry.activeHubUrl)
    }

    @Test
    fun `state round-trips through storage`() = runTest {
        val storage = InMemoryHubRegistryStorage()
        val first = HubRegistry(storage)
        first.addHub("https://a.example")
        first.addHub("https://b.example", makeActive = false)

        val second = HubRegistry(storage)
        second.load()
        assertEquals(first.state.value, second.state.value)
        assertEquals(listOf("https://a.example", "https://b.example"), second.state.value.hubs)
        assertEquals("https://a.example", second.activeHubUrl)
    }

    @Test
    fun `corrupt or inconsistent snapshots are sanitized`() = runTest {
        val corrupt = HubRegistry(InMemoryHubRegistryStorage("not json"))
        corrupt.load()
        assertEquals(HubRegistryState(), corrupt.state.value)

        // Active hub missing from the roster: falls back to the first entry.
        val inconsistent = HubRegistry(
            InMemoryHubRegistryStorage("""{"hubs":["https://a.example"],"activeHubUrl":"https://gone.example"}""")
        )
        inconsistent.load()
        assertEquals("https://a.example", inconsistent.activeHubUrl)

        // Upgrades drop legacy cleartext hubs and normalize the remaining HTTPS origins.
        val legacy = HubRegistry(
            InMemoryHubRegistryStorage(
                """{"hubs":["http://old.example","HTTPS://Keep.Example/path"],"activeHubUrl":"http://old.example"}"""
            )
        )
        legacy.load()
        assertEquals(
            HubRegistryState(hubs = listOf("https://keep.example"), activeHubUrl = "https://keep.example"),
            legacy.state.value,
        )
    }
}
