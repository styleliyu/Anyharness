package app.hapi.companion.feature.newsession

import app.hapi.companion.di.AppGraph
import app.hapi.companion.di.HubGraph
import app.hapi.data.auth.HubUrls
import app.hapi.data.auth.JwtClaims
import app.hapi.protocol.wire.Machine
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.isActive

/** Local storage partition only. The hub remains responsible for authorizing requests. */
internal data class LaunchAccount(val key: String, val namespace: String) {
    companion object {
        fun from(origin: String, claims: JwtClaims?, localPairingId: String?): LaunchAccount? {
            val hub = HubUrls.normalizeAllowedHubUrl(origin) ?: return null
            claims ?: return null
            val uid = claims.uid?.takeIf { it > 0L } ?: return null
            val namespace = claims.ns?.takeIf(String::isNotBlank) ?: return null
            if (localPairingId?.isBlank() == true || claims.deviceId?.isBlank() == true) return null
            // Existing installations may have neither id. The next explicit pairing
            // always supplies a new local id, even for manually entered credentials.
            val identity = listOf(hub, uid.toString(), namespace, localPairingId.orEmpty(), claims.deviceId.orEmpty())
                .joinToString("") { "${it.length}:$it" }
            val digest = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8))
            return LaunchAccount(Base64.getUrlEncoder().withoutPadding().encodeToString(digest), namespace)
        }
    }
}

internal fun launchAccount(hub: HubGraph): LaunchAccount? {
    val namespace = hub.namespace.value ?: return null
    if (!hub.scope.isActive) return null
    val claims = hub.session.authenticator.pairingClaims ?: return null
    if (claims.ns != namespace) return null
    return LaunchAccount.from(hub.hubUrl, claims, hub.localPairingId)
}

internal fun isCurrentLaunchAccount(graph: AppGraph, hub: HubGraph, expected: LaunchAccount): Boolean =
    graph.isCurrentHub(hub) && launchAccount(hub) == expected

internal fun List<Machine>.onlineTarget(id: String, namespace: String?): Machine? =
    singleOrNull { it.id == id }?.takeIf {
        id.isNotBlank() && it.active && (namespace == null || it.namespace == namespace)
    }
