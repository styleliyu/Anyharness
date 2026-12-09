package app.hapi.companion.feature.update

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import app.hapi.data.auth.HubUrls
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private data class Update(
    val version: String,
    val code: Long,
    val size: Long,
    val sha: String,
    val debug: Boolean,
    val builtAt: String? = null,
    val notes: String? = null,
    val isSameVersionHotfix: Boolean = false,
)

internal data class UpdateEvaluation(
    val canUpdate: Boolean,
    val isSameVersionHotfix: Boolean,
    val reason: String? = null,
)

/**
 * Pure, unit-testable Android OTA origin & fingerprint security policy (v0.14.0 · FR-3.2 / RL-5).
 * - Public hosts strictly require HTTPS.
 * - Cleartext HTTP is strictly restricted to RFC1918 private LAN IPv4 addresses (`HubUrls.isPrivateIpv4`).
 * - Same-version hotfix updates are allowed iff SHA-256 fingerprint differs; downgrades are always blocked.
 */
internal object AppUpdatePolicy {
    private val SHA256_REGEX = Regex("^[a-f0-9]{64}$")

    fun resolveUpdateOrigin(raw: String): String {
        val trimmed = raw.trim()
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            throw IllegalArgumentException("更新地址格式无效")
        }
        val scheme = uri.scheme?.lowercase()
        val host = uri.host
        val validRoot = !host.isNullOrBlank() &&
            uri.userInfo == null &&
            uri.query == null &&
            uri.fragment == null &&
            (uri.path.isNullOrEmpty() || uri.path == "/")
        val allowed = validRoot && when (scheme) {
            "https" -> true
            "http" -> HubUrls.isPrivateIpv4(host!!)
            else -> false
        }
        require(allowed) { "仅支持公网 HTTPS 或局域网私网 IP（RFC1918）地址" }
        return trimmed.trimEnd('/')
    }

    fun isAllowedUpdateOrigin(raw: String): Boolean =
        runCatching { resolveUpdateOrigin(raw) }.isSuccess

    fun isLanOrigin(raw: String): Boolean =
        runCatching {
            val origin = resolveUpdateOrigin(raw)
            origin.startsWith("http://", ignoreCase = true)
        }.getOrDefault(false)

    fun evaluateCandidate(
        currentCode: Long,
        currentSha256: String?,
        candidateCode: Long,
        candidateSha256: String,
    ): UpdateEvaluation {
        val normalizedCandidateSha = candidateSha256.trim().lowercase()
        if (!SHA256_REGEX.matches(normalizedCandidateSha)) {
            return UpdateEvaluation(false, false, "更新包 SHA-256 指纹格式无效")
        }
        if (candidateCode < currentCode) {
            return UpdateEvaluation(false, false, "电脑提供的安装包版本低于当前应用，已拒绝降级")
        }
        if (candidateCode > currentCode) {
            return UpdateEvaluation(true, false, null)
        }
        val normalizedCurrentSha = currentSha256?.trim()?.lowercase()?.takeIf { SHA256_REGEX.matches(it) }
        return if (normalizedCurrentSha != null && normalizedCurrentSha != normalizedCandidateSha) {
            UpdateEvaluation(true, true, null)
        } else {
            UpdateEvaluation(false, false, "电脑提供的版本与当前安装包指纹一致，无需更新")
        }
    }

    fun verifyDownloadedArchive(
        currentPackageName: String,
        currentCode: Long,
        currentSigners: Set<String>,
        apkPackageName: String?,
        apkCode: Long,
        apkSigners: Set<String>,
        expectedCode: Long,
    ): String? {
        if (apkPackageName != currentPackageName || apkCode != expectedCode) {
            return "包名或版本号与清单不匹配，不能安装"
        }
        if (apkCode < currentCode) {
            return "安装包版本低于当前应用，已拒绝降级安装"
        }
        if (apkSigners.isEmpty() || apkSigners != currentSigners) {
            return "签名与当前应用不同，不能覆盖安装；请在电脑确认配套构建"
        }
        return null
    }

    fun formatByteProgress(downloadedBytes: Long, totalBytes: Long): String {
        val dlMb = downloadedBytes / (1024.0 * 1024.0)
        val totalMb = totalBytes / (1024.0 * 1024.0)
        val pct = if (totalBytes > 0L) ((downloadedBytes * 100L) / totalBytes).coerceIn(0L, 100L) else 0L
        return String.format("%.1f / %.1f MB (%d%%)", dlMb, totalMb, pct)
    }
}

private fun connection(url: String): HttpURLConnection = (URI(url).toURL().openConnection() as HttpURLConnection).apply {
    instanceFollowRedirects = false
    connectTimeout = 10_000
    readTimeout = 60_000
    useCaches = false
    setRequestProperty("Accept-Encoding", "identity")
}

@Suppress("DEPRECATION")
private fun installed(context: Context): PackageInfo = context.packageManager.getPackageInfo(
    context.packageName,
    if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES,
)

@Suppress("DEPRECATION")
private fun code(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

@Suppress("DEPRECATION")
private fun signers(info: PackageInfo): Set<String> = (if (Build.VERSION.SDK_INT >= 28) {
    info.signingInfo?.apkContentsSigners
} else {
    info.signatures
}).orEmpty().map { digest(it.toByteArray()) }.toSet()

private suspend fun installedApkSha256(
    context: Context,
    prefs: SharedPreferences,
    info: PackageInfo,
): String? = withContext(Dispatchers.IO) {
    val currentCode = code(info)
    val updateTime = info.lastUpdateTime
    val cachedTime = prefs.getLong("installedApkUpdateTime", -1L)
    val cachedCode = prefs.getLong("installedApkCode", -1L)
    val cachedSha = prefs.getString("installedApkSha256", null)
    if (cachedTime == updateTime && cachedCode == currentCode && !cachedSha.isNullOrBlank()) {
        return@withContext cachedSha
    }
    val sourceDir = context.applicationInfo?.sourceDir ?: return@withContext null
    val file = File(sourceDir)
    if (!file.isFile || !file.canRead()) return@withContext null
    val hash = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    FileInputStream(file).use { input ->
        while (true) {
            coroutineContext.ensureActive()
            val count = input.read(buffer)
            if (count < 0) break
            hash.update(buffer, 0, count)
        }
    }
    val computed = hash.digest().joinToString("") { "%02x".format(it) }
    prefs.edit()
        .putLong("installedApkUpdateTime", updateTime)
        .putLong("installedApkCode", currentCode)
        .putString("installedApkSha256", computed)
        .apply()
    computed
}

private suspend fun download(
    context: Context,
    base: String,
    update: Update,
    onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit,
): File {
    val directory = File(context.cacheDir, "updates").apply { mkdirs() }
    val partial = File(directory, "android.apk.part")
    val target = File(directory, "android.apk")
    val http = connection("$base/anyharness/android.apk")
    try {
        check(http.responseCode == 200) { "下载失败：HTTP ${http.responseCode}" }
        val hash = MessageDigest.getInstance("SHA-256")
        var size = 0L
        var lastReported = 0L
        onProgress(0L, update.size)
        http.inputStream.use { input ->
            partial.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    coroutineContext.ensureActive()
                    val count = input.read(buffer)
                    if (count < 0) break
                    size += count
                    check(size <= update.size) { "安装包大小不符，请重新检查版本" }
                    hash.update(buffer, 0, count)
                    output.write(buffer, 0, count)
                    if (size - lastReported >= 64 * 1024 || size == update.size) {
                        lastReported = size
                        onProgress(size, update.size)
                    }
                }
            }
        }
        val actualSha = hash.digest().joinToString("") { "%02x".format(it) }
        check(size == update.size && actualSha == update.sha) { "安装包校验失败，请重新下载" }
        @Suppress("DEPRECATION")
        val apk = context.packageManager.getPackageArchiveInfo(
            partial.absolutePath,
            if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES,
        ) ?: error("无法读取安装包")
        val current = installed(context)
        val archiveError = AppUpdatePolicy.verifyDownloadedArchive(
            currentPackageName = context.packageName,
            currentCode = code(current),
            currentSigners = signers(current),
            apkPackageName = apk.packageName,
            apkCode = code(apk),
            apkSigners = signers(apk),
            expectedCode = update.code,
        )
        check(archiveError == null) { archiveError ?: "安装包校验不通过" }
        check(!target.exists() || target.delete()) { "无法替换旧下载文件" }
        check(partial.renameTo(target)) { "无法保存安装包" }
        return target
    } finally {
        http.disconnect()
        partial.delete()
    }
}

private fun cleanupInstalledApkIfConfirmed(
    context: Context,
    preferences: SharedPreferences,
    current: PackageInfo,
    currentSha: String?,
) {
    val expectedCode = preferences.getLong("expectedVersion", 0L)
    if (expectedCode == 0L) return
    val expectedSha = preferences.getString("expectedSha256", null)
    val shaMatched = !expectedSha.isNullOrBlank() && currentSha.equals(expectedSha, ignoreCase = true)
    val confirmed = code(current) > expectedCode ||
        (code(current) == expectedCode && (expectedSha.isNullOrBlank() || shaMatched))
    if (confirmed) {
        runCatching { File(File(context.cacheDir, "updates"), "android.apk").delete() }
    }
}

/**
 * Self-contained companion APK OTA panel (v0.14.0 · FR-3.2 / RL-5).
 * No task API/JWT dependency: works before pairing, prefers active LAN endpoint
 * (RFC1918 HTTP) when available, and supports same-version SHA-256 hotfixes.
 */
@Composable
fun AppUpdatePanel(
    hubUrl: String,
    activeEndpointUrl: String? = null,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val preferences = remember { context.getSharedPreferences("anyharness-update", Context.MODE_PRIVATE) }
    val effectiveHubUrl = remember(hubUrl, activeEndpointUrl) {
        activeEndpointUrl?.takeIf { AppUpdatePolicy.isAllowedUpdateOrigin(it) } ?: hubUrl
    }
    val viaLan = remember(effectiveHubUrl) { AppUpdatePolicy.isLanOrigin(effectiveHubUrl) }

    var update by remember(effectiveHubUrl) { mutableStateOf<Update?>(null) }
    var downloaded by remember(effectiveHubUrl) { mutableStateOf<File?>(null) }
    var busy by remember { mutableStateOf(false) }
    var downloading by remember { mutableStateOf(false) }
    var downloadedBytes by remember { mutableStateOf(0L) }
    var totalBytes by remember { mutableStateOf(0L) }
    var activeJob by remember { mutableStateOf<Job?>(null) }
    var localSha by remember { mutableStateOf<String?>(null) }

    fun installationStatus(currentSha: String? = localSha): String {
        val current = installed(context)
        val expectedCode = preferences.getLong("expectedVersion", 0L)
        val expectedSha = preferences.getString("expectedSha256", null)
        val shaMatched = !expectedSha.isNullOrBlank() && currentSha.equals(expectedSha, ignoreCase = true)
        return "当前安装：v${current.versionName}（${code(current)}）" + when {
            expectedCode == 0L -> ""
            code(current) > expectedCode || (code(current) == expectedCode && (expectedSha.isNullOrBlank() || shaMatched)) -> "；已确认安装更新"
            else -> "；上次安装尚未完成或已取消"
        }
    }

    var status by remember { mutableStateOf(installationStatus()) }

    LaunchedEffect(context) {
        val current = installed(context)
        localSha = runCatching { installedApkSha256(context, preferences, current) }.getOrNull()
        status = installationStatus(localSha)
        cleanupInstalledApkIfConfirmed(context, preferences, current, localSha)
    }

    val installer = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        scope.launch {
            val current = installed(context)
            localSha = runCatching { installedApkSha256(context, preferences, current) }.getOrNull()
            status = installationStatus(localSha)
            cleanupInstalledApkIfConfirmed(context, preferences, current, localSha)
        }
    }

    fun execute(isDownload: Boolean = false, block: suspend () -> Unit) {
        if (busy) return
        busy = true
        downloading = isDownload
        if (isDownload) {
            downloadedBytes = 0L
            totalBytes = update?.size ?: 0L
        }
        val job = scope.launch {
            try {
                block()
            } catch (_: CancellationException) {
                if (isDownload) status = "已取消下载"
            } catch (error: Exception) {
                status = error.message ?: "更新操作失败"
            } finally {
                busy = false
                downloading = false
                activeJob = null
            }
        }
        activeJob = job
    }

    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("手机应用更新", style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            if (effectiveHubUrl.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        text = if (viaLan) "局域网直连 OTA" else "公网 HTTPS OTA",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                }
            }
        }

        Text(
            text = status,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        update?.notes?.let { notes ->
            Text(
                text = "更新说明：$notes",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.tertiary,
            )
        }

        if (downloading && totalBytes > 0L) {
            val fraction = (downloadedBytes.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
            LinearProgressIndicator(
                progress = { fraction },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(5.dp)
                    .clip(RoundedCornerShape(999.dp)),
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = AppUpdatePolicy.formatByteProgress(downloadedBytes, totalBytes),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                TextButton(onClick = { activeJob?.cancel() }) {
                    Text("取消下载", color = MaterialTheme.colorScheme.error)
                }
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            androidx.compose.material3.OutlinedButton(
                enabled = !busy && effectiveHubUrl.isNotBlank(),
                shape = RoundedCornerShape(10.dp),
                onClick = {
                    execute {
                        update = null
                        downloaded = null
                        val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                        val manifest = withContext(Dispatchers.IO) {
                            val http = connection("$originUrl/.well-known/anyharness-update.json")
                            try {
                                check(http.responseCode == 200) { "电脑未提供独立更新入口（HTTP ${http.responseCode}）" }
                                val bytes = http.inputStream.use { input ->
                                    val output = java.io.ByteArrayOutputStream()
                                    val buffer = ByteArray(1024)
                                    while (output.size() <= 16 * 1024) {
                                        val count = input.read(buffer)
                                        if (count < 0) break
                                        output.write(buffer, 0, count)
                                    }
                                    output.toByteArray()
                                }
                                check(bytes.size <= 16 * 1024) { "更新信息过大" }
                                JSONObject(String(bytes, Charsets.UTF_8))
                            } finally {
                                http.disconnect()
                            }
                        }
                        check(manifest.getInt("updateProtocol") == 1) { "暂不支持此更新协议，请从电脑 APK 入口下载" }
                        check(manifest.optBoolean("available")) { manifest.optString("reason", "暂无配套安装包") }
                        check(
                            manifest.getString("packageName") == context.packageName &&
                                manifest.getString("apkPath") == "/anyharness/android.apk",
                        ) { "更新包目标不匹配" }
                        val candidateBase = Update(
                            version = manifest.getString("versionName"),
                            code = manifest.getLong("versionCode"),
                            size = manifest.getLong("size"),
                            sha = manifest.getString("sha256").trim().lowercase(),
                            debug = manifest.getString("buildType") == "debug",
                            builtAt = manifest.optString("builtAt").takeIf { it.isNotBlank() },
                            notes = manifest.optString("notes").takeIf { it.isNotBlank() },
                        )
                        check(candidateBase.size in 1..512L * 1024 * 1024 && candidateBase.sha.matches(Regex("[a-f0-9]{64}"))) {
                            "更新信息无效"
                        }
                        val current = installed(context)
                        val currentSha = localSha ?: runCatching { installedApkSha256(context, preferences, current) }.getOrNull().also {
                            localSha = it
                        }
                        val eval = AppUpdatePolicy.evaluateCandidate(
                            currentCode = code(current),
                            currentSha256 = currentSha,
                            candidateCode = candidateBase.code,
                            candidateSha256 = candidateBase.sha,
                        )
                        if (!eval.canUpdate) {
                            status = installationStatus(currentSha) + "；" + (eval.reason ?: "无需更新")
                        } else {
                            val candidate = candidateBase.copy(isSameVersionHotfix = eval.isSameVersionHotfix)
                            update = candidate
                            val kindTag = if (candidate.isSameVersionHotfix) "同版本热更（指纹已变化）" else "新版本"
                            val buildTag = if (candidate.debug) " · 测试构建" else ""
                            val sizeMb = String.format("%.1f MB", candidate.size / (1024.0 * 1024.0))
                            status = "发现$kindTag：v${candidate.version}（${candidate.code}）· $sizeMb$buildTag"
                        }
                    }
                },
            ) {
                Text(if (busy && !downloading) "检查中…" else "检查配套版本")
            }

            val candidate = update
            if (candidate != null && downloaded == null && !downloading) {
                Button(
                    enabled = !busy,
                    onClick = {
                        execute(isDownload = true) {
                            val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                            status = if (viaLan) "正在经局域网高速下载并校验安装包…" else "正在下载并校验安装包…"
                            downloaded = withContext(Dispatchers.IO) {
                                download(context, originUrl, candidate) { dl, total ->
                                    scope.launch(Dispatchers.Main) {
                                        downloadedBytes = dl
                                        totalBytes = total
                                    }
                                }
                            }
                            status = "下载、SHA-256 指纹与签名核对完成，尚未安装"
                        }
                    },
                ) {
                    Text(if (candidate.isSameVersionHotfix) "下载热更" else "下载更新")
                }
            }
            if (downloaded != null && candidate != null) {
                Button(
                    enabled = !busy,
                    onClick = {
                        execute {
                            if (!context.packageManager.canRequestPackageInstalls()) {
                                installer.launch(
                                    Intent(
                                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                        Uri.parse("package:${context.packageName}"),
                                    ),
                                )
                                status = "请允许此应用安装更新，返回后再次点击安装"
                            } else {
                                val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", downloaded!!)
                                installer.launch(
                                    Intent(Intent.ACTION_VIEW)
                                        .setDataAndType(uri, "application/vnd.android.package-archive")
                                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
                                )
                                preferences.edit()
                                    .putLong("expectedVersion", candidate.code)
                                    .putString("expectedSha256", candidate.sha)
                                    .apply()
                                status = "已交给系统安装；实际版本与指纹将在返回后重新核对"
                            }
                        }
                    },
                ) {
                    Text("交给系统安装")
                }
            }
        }

        androidx.compose.material3.OutlinedButton(
            enabled = effectiveHubUrl.isNotBlank() && !downloading,
            shape = RoundedCornerShape(10.dp),
            onClick = {
                execute {
                    val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$originUrl/anyharness/update")))
                }
            },
        ) {
            Text("在浏览器打开电脑 APK 入口")
        }
    }
}
