package app.hapi.data.auth

import app.hapi.protocol.wire.HapiJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.encodeToString

/**
 * Persistence seam for [HubRegistry]. `:app` wires a DataStore-backed (or
 * plain-file) implementation later; [InMemoryHubRegistryStorage] serves tests
 * and previews. The stored value is an opaque serialized blob owned by the
 * registry.
 */
interface HubRegistryStorage {
    suspend fun read(): String?
    suspend fun write(value: String)
}

/** Hermetic in-memory [HubRegistryStorage]. */
class InMemoryHubRegistryStorage(initial: String? = null) : HubRegistryStorage {
    @Volatile
    var stored: String? = initial
        private set

    override suspend fun read(): String? = stored

    override suspend fun write(value: String) {
        stored = value
    }
}

/** Persisted registry snapshot: paired hubs in user order + the active one. */
@Serializable
data class HubRegistryState(
    /** Normalized hub origins, in pairing order. */
    val hubs: List<String> = emptyList(),
    /** Normalized origin of the active hub; always an element of [hubs] (or null when empty). */
    val activeHubUrl: String? = null,
    /** Re-pairing an active URL replaces credentials without changing the roster. */
    @Transient val pairingRevision: Long = 0,
)

/**
 * Ordered multi-hub roster + active-hub selection. A client may be paired
 * with several hubs (`docs/api/client-contract/auth.md`); this registry owns
 * *which* hubs exist and which one the UI is pointed at — credentials for each
 * live in the [CredentialStore], keyed by the same normalized origin.
 *
 * All URLs are normalized via [HubUrls.normalize] on the way in; mutations are
 * serialized by an internal mutex and published only after storage commits.
 */
class HubRegistry(private val storage: HubRegistryStorage) {

    private val mutex = Mutex()
    private val mutableState = MutableStateFlow(HubRegistryState())

    /** Current roster; collect for reactive UI, read `.value` for one-shots. */
    val state: StateFlow<HubRegistryState> = mutableState.asStateFlow()

    val activeHubUrl: String? get() = mutableState.value.activeHubUrl

    /** Loads the persisted snapshot (call once at startup, before mutations). */
    suspend fun load() {
        mutex.withLock {
            val raw = storage.read() ?: return
            val loaded = try {
                HapiJson.decodeFromString<HubRegistryState>(raw)
            } catch (_: Exception) {
                return // corrupt snapshot: keep the empty default
            }
            mutableState.value = sanitize(loaded)
        }
    }

    /**
     * Adds [hubUrl] (normalized) to the roster — or just re-activates it when
     * already present and [makeActive]. Returns the normalized origin, or null
     * when [hubUrl] is not a valid HTTPS URL.
     */
    suspend fun addHub(hubUrl: String, makeActive: Boolean = true): String? {
        val normalized = HubUrls.normalizeAllowedHubUrl(hubUrl) ?: return null
        mutate { it.withHub(normalized, makeActive) }
        return normalized
    }

    /** Call off the main thread. Credentials must be available when the new graph is published. */
    suspend fun pair(store: CredentialStore, credentials: HubCredentials) {
        val url = requireNotNull(HubUrls.normalizeAllowedHubUrl(credentials.hubUrl))
        mutate(CredentialChange(store, url, credentials.copy(hubUrl = url))) { it.withHub(url, makeActive = true) }
    }

    private fun HubRegistryState.withHub(url: String, makeActive: Boolean) = copy(
        hubs = if (url in hubs) hubs else hubs + url,
        activeHubUrl = if (makeActive) url else activeHubUrl ?: url,
        pairingRevision = if (activeHubUrl == url) pairingRevision + 1 else pairingRevision,
    )

    /**
     * Removes [hubUrl] from the roster. When it was active, the first
     * remaining hub becomes active. Returns true when something was removed.
     */
    suspend fun removeHub(hubUrl: String, credentials: CredentialStore? = null): Boolean {
        val normalized = HubUrls.normalizeAllowedHubUrl(hubUrl) ?: hubUrl
        var removed = false
        mutate(credentials?.let { CredentialChange(it, normalized, null) }) { current ->
            if (normalized !in current.hubs) return@mutate current
            removed = true
            val hubs = current.hubs - normalized
            val active = if (current.activeHubUrl == normalized) hubs.firstOrNull() else current.activeHubUrl
            current.copy(hubs = hubs, activeHubUrl = active)
        }
        return removed
    }

    /** Makes [hubUrl] active; false when it is not in the roster. */
    suspend fun setActiveHub(hubUrl: String): Boolean {
        val normalized = HubUrls.normalizeAllowedHubUrl(hubUrl) ?: hubUrl
        var applied = false
        mutate { current ->
            if (normalized !in current.hubs) return@mutate current
            applied = true
            current.copy(activeHubUrl = normalized)
        }
        return applied
    }

    private suspend fun mutate(
        credentials: CredentialChange? = null,
        transform: (HubRegistryState) -> HubRegistryState,
    ) {
        mutex.withLock {
            val current = mutableState.value
            val next = sanitize(transform(current))
            if (next == current) return
            // Publishing can dispose the screen that initiated the switch.
            suspend fun persist() {
                if (next.hubs != current.hubs || next.activeHubUrl != current.activeHubUrl) {
                    storage.write(HapiJson.encodeToString(next))
                }
            }
            if (credentials == null) persist() else credentials.commit { persist() }
            mutableState.value = next
        }
    }

    private class CredentialChange(
        private val store: CredentialStore,
        private val url: String,
        private val replacement: HubCredentials?,
    ) {
        private fun write(value: HubCredentials?) {
            if (value == null) store.delete(url) else store.set(value)
        }

        suspend fun commit(persist: suspend () -> Unit) {
            var previous: HubCredentials? = null
            var attempted = false
            try {
                // Token renewal uses the same lock only for its final compare-and-set.
                synchronized(store) {
                    previous = store.get(url)
                    attempted = true
                    write(replacement)
                }
                persist()
            } catch (failure: Exception) {
                // A failed preference commit can still change memory. Never undo a concurrent renewal.
                try {
                    synchronized(store) {
                        if (attempted && previous != replacement && store.get(url) == replacement) write(previous)
                    }
                } catch (rollback: Exception) {
                    if (failure !== rollback) failure.addSuppressed(rollback)
                }
                throw failure
            }
        }
    }

    /** Restores the invariant: HTTPS or private-LAN-only normalized/deduped hubs; active ∈ hubs. */
    private fun sanitize(state: HubRegistryState): HubRegistryState {
        val hubs = state.hubs.mapNotNull(HubUrls::normalizeAllowedHubUrl).distinct()
        val active = state.activeHubUrl
            ?.let(HubUrls::normalizeAllowedHubUrl)
            ?.takeIf { it in hubs }
            ?: hubs.firstOrNull()
        return state.copy(hubs = hubs, activeHubUrl = active)
    }
}
