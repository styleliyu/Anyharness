// Dispatchers.setMain + advanceUntilIdle are still experimental in coroutines-test.
@file:OptIn(ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.pairing

import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.companion.feature.home.DirectoryCandidate
import app.hapi.companion.feature.home.QuickDirectory
import app.hapi.companion.feature.newsession.DataStoreNewSessionPrefs
import app.hapi.companion.feature.newsession.LaunchAccount
import app.hapi.companion.feature.newsession.NewSessionForm
import app.hapi.companion.testPreferencesDataStore
import app.hapi.data.api.ApiError
import app.hapi.data.auth.CredentialStore
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.HubRegistry
import app.hapi.data.auth.HubRegistryStorage
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.auth.InMemoryHubRegistryStorage
import app.hapi.data.auth.TokenAuthenticator
import app.hapi.protocol.pairing.BindLink
import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.AuthUser
import app.hapi.protocol.wire.HubHealthResponse
import app.hapi.protocol.wire.SUPPORTED_PROTOCOL_VERSION
import java.io.File
import java.io.IOException
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TemporaryFolder

private const val HUB = "https://localhost:3006"

/** Programmable [PairingClient]: default = healthy v1 hub + accepted token. */
private class FakePairingClient : PairingClient {
    var healthResult: () -> HubHealthResponse =
        { HubHealthResponse(status = "ok", protocolVersion = SUPPORTED_PROTOCOL_VERSION) }
    var authResult: (String) -> AuthResponse =
        { AuthResponse(token = "jwt-1", user = AuthUser(id = 1)) }

    val authCalls = mutableListOf<String>()

    override suspend fun health(): HubHealthResponse = healthResult()

    override suspend fun authenticate(accessToken: String): AuthResponse {
        authCalls += accessToken
        return authResult(accessToken)
    }
}

class PairingViewModelTest {

    @get:Rule val tmp = TemporaryFolder()

    private val dispatcher = StandardTestDispatcher()
    private val client = FakePairingClient()
    private val requestedUrls = mutableListOf<String>()
    private val credentialStore = InMemoryCredentialStore()
    private val registry = HubRegistry(InMemoryHubRegistryStorage())

    private fun viewModel(
        credentials: CredentialStore = credentialStore,
        hubs: HubRegistry = registry,
    ) = PairingViewModel(
        clientFactory = PairingClientFactory { hubUrl ->
            requestedUrls += hubUrl
            client
        },
        credentialStore = credentials,
        registry = hubs,
        ioDispatcher = dispatcher,
        nowMs = { 1_234L },
    )

    @Before
    fun setUp() {
        kotlinx.coroutines.Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        kotlinx.coroutines.Dispatchers.resetMain()
    }

    private fun runVmTest(block: suspend TestScope.() -> Unit) = runTest(dispatcher, testBody = block)

    @Test fun credentialWriteFailureKeepsTheExistingPairingAndAllowsRetry() = runVmTest {
        val original = HubCredentials(HUB, "initial")
        registry.pair(credentialStore, original)
        var fail = true
        val vm = viewModel(credentials = object : CredentialStore by credentialStore {
            override fun set(credentials: HubCredentials) {
                credentialStore.set(credentials)
                if (fail) {
                    fail = false
                    throw IOException("commit failed after updating memory")
                }
            }
        })
        vm.prefillFromLink(BindLink(hubUrl = HUB, accessToken = "replacement"))
        vm.pairFromPrefill()
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.SaveFailed), vm.state.value)
        assertEquals(original, credentialStore.get(HUB))
        assertEquals(0L, registry.state.value.pairingRevision)
        assertEquals(HUB, vm.prefill.value?.hubUrl)
        vm.pairFromPrefill()
        advanceUntilIdle()
        assertEquals(PairingUiState.Success(HUB), vm.state.value)
        assertEquals(1L, registry.state.value.pairingRevision)
        assertEquals("replacement", credentialStore.get(HUB)?.accessToken)
    }

    @Test fun failedSwitchCanRetryWithoutReauthenticatingThePrefilledHub() = runVmTest {
        val disk = InMemoryHubRegistryStorage()
        var reject = false
        val hubs = HubRegistry(object : HubRegistryStorage by disk {
            override suspend fun write(value: String) {
                if (reject) throw IOException("full")
                disk.write(value)
            }
        })
        hubs.addHub(HUB)
        hubs.addHub("https://other.example")
        val vm = viewModel(hubs = hubs)
        vm.prefillFromLink(BindLink(hubUrl = HUB, accessToken = "unused"))
        reject = true
        vm.switchToPrefilledHub()
        vm.pairFromPrefill()
        advanceUntilIdle()
        assertEquals(PairingUiState.Error(PairingError.SaveFailed), vm.state.value)
        assertEquals("https://other.example", hubs.activeHubUrl)
        reject = false
        vm.switchToPrefilledHub()
        advanceUntilIdle()
        assertEquals(PairingUiState.Success(HUB), vm.state.value)
        assertTrue(client.authCalls.isEmpty())
    }

    @Test
    fun `success path stores credentials then registers and activates the hub`() = runVmTest {
        val vm = viewModel()

        // Sloppy spelling + padded token: normalized origin, trimmed (never split) token.
        vm.pair("HTTPS://LocalHost:3006/some/path", "  tok_9f8:team  ")
        assertEquals(PairingUiState.Validating, vm.state.value)

        advanceUntilIdle()

        assertEquals(PairingUiState.Success(HUB), vm.state.value)
        assertEquals(listOf(HUB), requestedUrls)
        assertEquals(listOf("tok_9f8:team"), client.authCalls)

        val credentials = credentialStore.get(HUB)
        assertEquals("tok_9f8:team", credentials?.accessToken)
        assertEquals("jwt-1", credentials?.jwt)
        assertEquals(1_234L, credentials?.jwtObtainedAtMs)

        assertEquals(listOf(HUB), registry.state.value.hubs)
        assertEquals(HUB, registry.activeHubUrl)
    }

    @Test
    fun `unreachable hub surfaces a reachability error and touches nothing`() = runVmTest {
        client.healthResult = { throw IOException("connection refused") }
        val vm = viewModel()

        vm.pair(HUB, "tok")
        advanceUntilIdle()

        assertEquals(PairingUiState.Error(PairingError.Unreachable(HUB)), vm.state.value)
        assertTrue(client.authCalls.isEmpty())
        assertNull(credentialStore.get(HUB))
        assertNull(registry.activeHubUrl)
    }

    @Test
    fun `rejected access token maps 401 to the re-pair message`() = runVmTest {
        client.authResult = { throw ApiError(status = 401, code = "Invalid access token") }
        val vm = viewModel()

        vm.pair(HUB, "rotated-token")
        advanceUntilIdle()

        assertEquals(PairingUiState.Error(PairingError.TokenRejected), vm.state.value)
        assertNull(credentialStore.get(HUB))
        assertNull(registry.activeHubUrl)
    }

    @Test
    fun `non-https or malformed url errors immediately without any network call`() = runVmTest {
        val vm = viewModel()

        vm.pair("not a url", "tok")

        assertEquals(PairingUiState.Error(PairingError.InvalidUrl), vm.state.value)
        vm.dismissError()
        assertEquals(PairingUiState.Idle, vm.state.value)

        vm.pair("ftp://hub.example", "tok")
        assertEquals(PairingUiState.Error(PairingError.InvalidUrl), vm.state.value)

        vm.pair("http://hub.example", "tok")
        assertEquals(PairingUiState.Error(PairingError.InvalidUrl), vm.state.value)

        advanceUntilIdle()
        assertTrue(requestedUrls.isEmpty())
    }

    @Test
    fun `protocol mismatch is rejected before the token exchange`() = runVmTest {
        client.healthResult = { HubHealthResponse(status = "ok", protocolVersion = 99) }
        val vm = viewModel()

        vm.pair(HUB, "tok")
        advanceUntilIdle()

        assertEquals(
            PairingUiState.Error(PairingError.ProtocolMismatch(99, SUPPORTED_PROTOCOL_VERSION)),
            vm.state.value,
        )
        assertTrue(client.authCalls.isEmpty())
    }

    @Test
    fun `hub that answers garbage maps to the not-a-hub message`() = runVmTest {
        client.healthResult = { throw ApiError(status = 404, code = null, body = "<html>") }
        val vm = viewModel()

        vm.pair(HUB, "tok")
        advanceUntilIdle()

        assertEquals(PairingUiState.Error(PairingError.NotAHub(HUB)), vm.state.value)
    }

    @Test
    fun `deep link prefill normalizes and flags an already-paired hub`() = runVmTest {
        registry.addHub("https://hub.example")
        val vm = viewModel()

        vm.prefillFromLink(BindLink(hubUrl = "https://Hub.Example/", accessToken = "code1"))
        assertEquals(
            BindPrefill(hubUrl = "https://hub.example", accessToken = "code1", alreadyPaired = true),
            vm.prefill.value,
        )

        vm.prefillFromLink(BindLink(hubUrl = "https://other.example:8443", accessToken = "code2"))
        assertEquals(
            BindPrefill(hubUrl = "https://other.example:8443", accessToken = "code2", alreadyPaired = false),
            vm.prefill.value,
        )
    }

    @Test
    fun `switch choice re-activates the existing pairing without re-exchanging`() = runVmTest {
        registry.addHub("https://a.example")
        registry.addHub("https://b.example") // active
        val vm = viewModel()

        vm.prefillFromLink(BindLink(hubUrl = "https://a.example", accessToken = "code"))
        vm.switchToPrefilledHub()
        advanceUntilIdle()

        assertEquals(PairingUiState.Success("https://a.example"), vm.state.value)
        assertEquals("https://a.example", registry.activeHubUrl)
        assertTrue(requestedUrls.isEmpty())
        assertTrue(client.authCalls.isEmpty())
    }

    @Test
    fun `drafts survive renewal and switching back but not explicit re-pairing at the same address`() = runVmTest {
        fun testJwt(exp: Long): String {
            val claims = """{"uid":1,"ns":"team","exp":$exp}"""
            val payload = Base64.getUrlEncoder().withoutPadding().encodeToString(claims.toByteArray())
            return "test.$payload.signature"
        }
        val renewed = testJwt(20_000)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            assertEquals("$HUB/api/auth", chain.request().url.toString())
            Response.Builder()
                .request(chain.request())
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body("""{"token":"$renewed","user":{"id":1}}""".toResponseBody())
                .build()
        }.build()
        fun authenticator(origin: String) = TokenAuthenticator(origin, credentialStore, http, nowMs = { 1_234L })
        fun activeAccount(): LaunchAccount {
            val origin = assertNotNull(registry.activeHubUrl)
            val pairing = assertNotNull(credentialStore.get(origin)?.localPairingId)
            return assertNotNull(LaunchAccount.from(origin, authenticator(origin).pairingClaims, pairing))
        }
        val job = SupervisorJob()
        val storage = testPreferencesDataStore(CoroutineScope(Dispatchers.IO + job), File(tmp.root, "drafts.preferences_pb"))
        try {
            val vm = viewModel()
            val target = DirectoryCandidate("studio", "D:/项目/测试", "测试", "电脑")
            fun quickKey(account: LaunchAccount) = QuickDirectory(account, target, 7L).draftKey("codex")
            val legacyKey = target.legacyDraftKey(HUB, "codex")
            val opening = mutableMapOf(legacyKey to "旧指令")
            val legacyFormKey = stringPreferencesKey("new_session_draft")
            val legacyForm = """{"machineId":"studio","directory":"D:/旧目录","permissionMode":"yolo"}"""
            storage.edit { it[legacyFormKey] = legacyForm }

            client.authResult = { AuthResponse(token = testJwt(2), user = AuthUser(id = 1)) }
            vm.pair(HUB, "authorization-a")
            advanceUntilIdle()
            val a = activeAccount()
            val prefsA = DataStoreNewSessionPrefs(storage, a)
            assertTrue(prefsA.hasUnassignedDraft())
            assertNull(prefsA.readDraft())
            assertNull(opening[quickKey(a)])
            val form = NewSessionForm(machineId = target.machineId, directory = target.path, permissionMode = "read-only")
            prefsA.writeDraft(form)
            opening[quickKey(a)] = "A 的指令"

            assertEquals(renewed, authenticator(HUB).ensureFreshToken())
            assertEquals(renewed, credentialStore.get(HUB)?.jwt)
            assertEquals(a, activeAccount())
            client.authResult = { AuthResponse(token = renewed, user = AuthUser(id = 1)) }
            vm.pair("https://other.example", "other-computer")
            advanceUntilIdle()
            val other = activeAccount()
            assertNull(DataStoreNewSessionPrefs(storage, other).readDraft())
            assertNull(opening[quickKey(other)])
            vm.prefillFromLink(BindLink(hubUrl = HUB, accessToken = "unused"))
            vm.switchToPrefilledHub()
            advanceUntilIdle()
            val restored = activeAccount()
            assertEquals(a, restored)
            assertEquals(form, DataStoreNewSessionPrefs(storage, restored).readDraft())
            assertEquals("A 的指令", opening[quickKey(restored)])

            // The same hub, owner, namespace and JWT leave only the new local pairing id to distinguish B.
            vm.pair(HUB, "authorization-b")
            advanceUntilIdle()
            val b = activeAccount()
            assertNotEquals(a, b)
            val prefsB = DataStoreNewSessionPrefs(storage, b)
            assertNull(prefsB.readDraft())
            assertNull(opening[quickKey(b)])
            prefsB.writeDraft(form.copy(directory = "/b"))
            prefsB.clearDraft()
            assertEquals(form, prefsA.readDraft())
            assertEquals(legacyForm, storage.data.first()[legacyFormKey])
            assertEquals("旧指令", opening[legacyKey])
        } finally {
            job.cancelAndJoin()
        }
    }

    @Test
    fun `re-pairing an existing hub overwrites its credentials`() = runVmTest {
        val vm = viewModel()
        vm.pair(HUB, "old-token")
        advanceUntilIdle()
        assertIs<PairingUiState.Success>(vm.state.value)
        val firstPairing = credentialStore.get(HUB)?.localPairingId
        assertTrue(!firstPairing.isNullOrBlank())

        client.authResult = { AuthResponse(token = "jwt-2", user = AuthUser(id = 1)) }
        vm.pair(HUB, "new-token")
        advanceUntilIdle()

        val credentials = credentialStore.get(HUB)
        assertEquals("new-token", credentials?.accessToken)
        assertEquals("jwt-2", credentials?.jwt)
        assertTrue(!credentials?.localPairingId.isNullOrBlank())
        assertTrue(firstPairing != credentials?.localPairingId)
        assertEquals(listOf(HUB), registry.state.value.hubs)
    }
}
