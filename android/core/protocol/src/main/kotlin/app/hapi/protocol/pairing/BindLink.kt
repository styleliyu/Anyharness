package app.hapi.protocol.pairing

import java.io.UnsupportedEncodingException
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

/**
 * Parsed companion pairing deep link.
 *
 * The hub prints (and renders as a QR code) a link of the form
 * `hapicompanion://bind?hub=<url>&code=<accessToken>` -- see `hub/src/startHub.ts`.
 * The query is built with `URLSearchParams`, i.e. `application/x-www-form-urlencoded`:
 * `%xx` escapes plus `+` for space. `code` is the raw CLI access token, possibly
 * suffixed with `:namespace`, so it round-trips percent-encoded (`%3A`).
 *
 * Pure JVM on purpose (java.net.URI, no android.net.Uri) so it is unit-testable
 * in this module; the `:app` deep-link handler converts its Intent data via
 * `toString()` before calling [parse].
 */
data class BindLink(
    val hubUrl: String,
    val accessToken: String,
    /** Optional RFC1918 private LAN HTTP origin (`http://192.168.x.x:port`) for same-Wi-Fi direct connect. */
    val lanUrl: String? = null,
) {
    companion object {
        const val SCHEME: String = "hapicompanion"
        const val HOST: String = "bind"

        /**
         * Parses [raw] into a [BindLink].
         *
         * Returns null on any malformed input: unparseable URI, wrong scheme or
         * host, missing/blank `hub` or `code` parameter, invalid percent escapes,
         * a `hub` value that is neither HTTPS nor a private RFC1918 LAN HTTP URL,
         * or a `lan` parameter that is not a private RFC1918 LAN HTTP URL (RL-7).
         */
        fun parse(raw: String): BindLink? {
            val uri = try {
                URI(raw.trim())
            } catch (_: URISyntaxException) {
                return null
            }
            if (!SCHEME.equals(uri.scheme, ignoreCase = true)) return null
            val host = uri.host ?: uri.authority ?: return null
            if (!HOST.equals(host, ignoreCase = true)) return null

            val params = parseFormQuery(uri.rawQuery ?: return null) ?: return null
            val hub = params["hub"]?.takeIf { it.isNotBlank() } ?: return null
            val code = params["code"]?.takeIf { it.isNotBlank() } ?: return null
            if (!isHttpsUrl(hub) && !isPrivateLanHttpUrl(hub)) return null

            val rawLan = params["lan"]?.takeIf { it.isNotBlank() }
            if (rawLan != null && !isPrivateLanHttpUrl(rawLan)) return null

            return BindLink(hubUrl = hub, accessToken = code, lanUrl = rawLan)
        }

        /**
         * Decodes an `application/x-www-form-urlencoded` query string.
         * First occurrence wins for duplicate keys. Returns null if any
         * component carries invalid escapes. Internal so [PairingLinks] can
         * decode the web direct-access QR with identical semantics.
         */
        internal fun parseFormQuery(rawQuery: String): Map<String, String>? {
            val result = LinkedHashMap<String, String>()
            for (pair in rawQuery.split('&')) {
                if (pair.isEmpty()) continue
                val separator = pair.indexOf('=')
                val rawKey = if (separator >= 0) pair.substring(0, separator) else pair
                val rawValue = if (separator >= 0) pair.substring(separator + 1) else ""
                val key = decodeFormComponent(rawKey) ?: return null
                val value = decodeFormComponent(rawValue) ?: return null
                if (key !in result) result[key] = value
            }
            return result
        }

        private fun decodeFormComponent(component: String): String? = try {
            // String-charset overload: the Charset overload is unavailable on
            // Android below API 33, and this module also runs inside :app.
            URLDecoder.decode(component, "UTF-8")
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: UnsupportedEncodingException) {
            null // unreachable: UTF-8 is always supported
        }

        internal fun isHttpsUrl(value: String): Boolean {
            val uri = try {
                URI(value)
            } catch (_: URISyntaxException) {
                return false
            }
            val scheme = uri.scheme?.lowercase() ?: return false
            if (scheme != "https") return false
            return !(uri.host ?: uri.authority).isNullOrBlank()
        }

        /**
         * RL-7: Cleartext HTTP is permitted ONLY for RFC1918 private LAN IPv4 addresses
         * (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) with no credentials/query/path.
         */
        fun isPrivateLanHttpUrl(value: String): Boolean {
            val uri = try {
                URI(value.trim())
            } catch (_: URISyntaxException) {
                return false
            }
            if (uri.scheme?.lowercase() != "http") return false
            if (!uri.userInfo.isNullOrEmpty() || uri.rawQuery != null || uri.rawFragment != null) return false
            val path = uri.rawPath.orEmpty()
            if (path.isNotEmpty() && path != "/") return false
            val host = uri.host ?: return false
            return isPrivateIpv4(host)
        }

        fun isPrivateIpv4(host: String): Boolean {
            if (host.equals("localhost", ignoreCase = true) || host == "127.0.0.1") return true
            val parts = host.split('.')
            if (parts.size != 4) return false
            val octets = parts.map { part ->
                if (part.isEmpty() || part.length > 3 || !part.all { it.isDigit() }) return false
                part.toIntOrNull()?.takeIf { it in 0..255 } ?: return false
            }
            return when (octets[0]) {
                10 -> true
                127 -> true
                172 -> octets[1] in 16..31
                192 -> octets[1] == 168
                else -> false
            }
        }
    }
}
