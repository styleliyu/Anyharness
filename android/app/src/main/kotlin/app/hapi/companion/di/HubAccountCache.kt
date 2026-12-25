package app.hapi.companion.di

import app.hapi.data.auth.HubUrls
import java.io.File
import java.security.MessageDigest
import java.util.Base64

/** Never attribute an older URL-only snapshot to a freshly paired account. */
internal class HubAccountCache(filesDir: File, cacheDir: File, hubUrl: String, namespace: String?) {
    private val key = namespace?.takeIf(String::isNotBlank)?.let { account ->
        val origin = requireNotNull(HubUrls.normalizeAllowedHubUrl(hubUrl))
        val identity = "$origin\u0000$account".toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(identity)
        "account-v1-" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    // An unpaired or refreshing graph stays memory-only until its next creation.
    val snapshots: File? = key?.let { File(File(filesDir, "hubs"), it) }
    val images: File? = key?.let { File(File(cacheDir, "hub-images"), it) }
}
