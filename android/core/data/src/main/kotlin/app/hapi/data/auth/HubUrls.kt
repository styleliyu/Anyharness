package app.hapi.data.auth

import app.hapi.protocol.pairing.BindLink
import java.net.URI
import java.net.URISyntaxException

/**
 * Hub base-URL normalization. Credentials, registries, and clients key hubs by
 * the normalized **origin**. Public hubs strictly require HTTPS; local direct-connect
 * LAN endpoints are strictly restricted to RFC1918 private IPv4 addresses (RL-7).
 */
object HubUrls {

    /**
     * Normalizes [raw] to its origin: lowercase `https://host`, explicit port
     * only when non-default, no path/query/fragment, no trailing slash.
     * Returns null for anything that is not a valid absolute HTTPS URL.
     */
    fun normalize(raw: String): String? {
        val uri = try {
            URI(raw.trim())
        } catch (_: URISyntaxException) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "https") return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        val hostForOrigin = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
        val defaultPort = 443
        val port = uri.port
        return if (port == -1 || port == defaultPort) {
            "$scheme://$hostForOrigin"
        } else {
            "$scheme://$hostForOrigin:$port"
        }
    }

    /** Returns true iff [host] is an RFC1918 private IPv4 literal. */
    fun isPrivateIpv4(host: String): Boolean = BindLink.isPrivateIpv4(host)

    /**
     * Normalizes a private LAN direct-connect URL (`http://<rfc1918-ipv4>[:port]`).
     * Public hostnames/IPs, userinfo, paths, queries, and fragments are strictly rejected (RL-7).
     */
    fun normalizeLanUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (!BindLink.isPrivateLanHttpUrl(trimmed)) return null
        val uri = try {
            URI(trimmed)
        } catch (_: URISyntaxException) {
            return null
        }
        val host = uri.host ?: return null
        val port = uri.port
        return if (port == -1 || port == 80) "http://$host" else "http://$host:$port"
    }

    /** Accepts either a public HTTPS origin or an RFC1918 private LAN HTTP origin (RL-7). */
    fun normalizeAllowedHubUrl(raw: String): String? = normalize(raw) ?: normalizeLanUrl(raw)
}
