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
import app.hapi.companion.feature.settings.SettingsDisclosure
import app.hapi.data.auth.HubUrls
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import javax.net.ssl.SSLException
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
    val notes: String? = null,
    val isSameVersionHotfix: Boolean = false,
)

internal data class UpdateEvaluation(
    val canUpdate: Boolean,
    val isSameVersionHotfix: Boolean,
    val reason: String? = null,
)

internal enum class UpdateStage(val retryHint: String) {
    CHECK("未能检查更新。请确认电脑服务已启动，网络正常后重试。"),
    DOWNLOAD("下载未完成。请检查网络与手机存储空间，再重新下载。"),
    INSTALL("未能打开系统安装界面。请检查安装权限，或重新下载安装包。"),
    BROWSER("未能打开下载页面。请检查默认浏览器，或直接在这里检查更新。"),
}

private class UpdateProblem(val hint: String) : Exception()

private fun checkUpdate(condition: Boolean, hint: String) {
    if (!condition) throw UpdateProblem(hint)
}

internal fun updateFailureHint(stage: UpdateStage, failure: Exception): String = when {
    failure is UpdateProblem -> failure.hint
    failure is SSLException -> "无法确认电脑的连接安全。请核对电脑地址和手机时间，再重试。"
    stage == UpdateStage.CHECK && failure is org.json.JSONException ->
        "电脑提供的更新信息不完整。请先在电脑上更新 AnyHarness，再重试。"
    else -> stage.retryHint
}

private val versionPattern = Regex("""[0-9]+(?:\.[0-9]+){1,3}(?:[-+][a-zA-Z0-9._+-]+)?""")

internal fun updateVersionLabel(raw: String?): String {
    val version = raw?.trim()?.removePrefix("v")
    return if (version != null && version.length <= 80 && version.matches(versionPattern)) "v$version" else "版本未知"
}

internal fun availableUpdateLabel(version: String, bytes: Long, sameVersion: Boolean): String {
    val size = String.format("%.1f MB", bytes / (1024.0 * 1024.0))
    val kind = if (sameVersion) "同版本修复" else "新版本"
    return "$kind ${updateVersionLabel(version)} · $size"
}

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
            return UpdateEvaluation(false, false, "安装包校验信息无效，请在电脑上检查安装包。")
        }
        if (candidateCode < currentCode) {
            return UpdateEvaluation(false, false, "电脑上的版本较旧，无法降级。请先更新电脑端。")
        }
        if (candidateCode > currentCode) {
            return UpdateEvaluation(true, false, null)
        }
        val normalizedCurrentSha = currentSha256?.trim()?.lowercase()?.takeIf { SHA256_REGEX.matches(it) }
        return when (normalizedCurrentSha) {
            null -> UpdateEvaluation(false, false, "无法核对当前安装包，暂不能安装同版本修复。请稍后重试。")
            normalizedCandidateSha -> UpdateEvaluation(false, false, "与电脑提供的安装包一致，无需更新。")
            else -> UpdateEvaluation(true, true, null)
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
            return "安装包与电脑提供的版本不符。请重新检查版本后下载。"
        }
        if (apkCode < currentCode) {
            return "安装包版本较旧，无法降级。请先更新电脑端。"
        }
        if (apkSigners.isEmpty() || apkSigners != currentSigners) {
            return "安装包签名与当前应用不同，无法覆盖安装。请在电脑上核对安装包来源。"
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
        checkUpdate(http.responseCode == 200, "电脑暂未提供安装包。请确认电脑服务已启动，再重新检查版本。")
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
                    checkUpdate(size <= update.size, "安装包大小不符，请重新检查版本后下载。")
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
        checkUpdate(size == update.size && actualSha == update.sha, "安装包校验失败。请重新检查版本后下载。")
        @Suppress("DEPRECATION")
        val apk = context.packageManager.getPackageArchiveInfo(
            partial.absolutePath,
            if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES,
        ) ?: throw UpdateProblem("手机无法识别这个安装包。请在电脑上核对安装包后重新下载。")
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
        if (archiveError != null) throw UpdateProblem(archiveError)
        checkUpdate(!target.exists() || target.delete(), "无法替换旧安装包，请检查手机存储空间后重试。")
        checkUpdate(partial.renameTo(target), "无法保存安装包，请检查手机存储空间后重试。")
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
    var running by remember { mutableStateOf<UpdateStage?>(null) }
    val busy = running != null
    val downloading = running == UpdateStage.DOWNLOAD
    var downloadedBytes by remember { mutableStateOf(0L) }
    var totalBytes by remember { mutableStateOf(0L) }
    var activeJob by remember { mutableStateOf<Job?>(null) }
    var localSha by remember { mutableStateOf<String?>(null) }

    var installedInfo by remember(context) { mutableStateOf(installed(context)) }
    var status by remember(effectiveHubUrl) { mutableStateOf<String?>(null) }
    var requestingPermission by remember { mutableStateOf(false) }

    fun installationStatus(current: PackageInfo, currentSha: String?): String? {
        val expectedCode = preferences.getLong("expectedVersion", 0L)
        val expectedSha = preferences.getString("expectedSha256", null)
        val shaMatched = !expectedSha.isNullOrBlank() && currentSha.equals(expectedSha, ignoreCase = true)
        return when {
            expectedCode == 0L -> null
            code(current) > expectedCode || (code(current) == expectedCode && (expectedSha.isNullOrBlank() || shaMatched)) ->
                "已确认安装更新。"
            else -> "上次安装尚未确认，请检查配套版本。"
        }
    }

    LaunchedEffect(context) {
        val current = installedInfo
        localSha = runCatching { installedApkSha256(context, preferences, current) }.getOrNull()
        if (running == null && status == null && update == null) status = installationStatus(current, localSha)
        cleanupInstalledApkIfConfirmed(context, preferences, current, localSha)
    }

    val installer = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        scope.launch {
            val current = installed(context)
            installedInfo = current
            localSha = runCatching { installedApkSha256(context, preferences, current) }.getOrNull()
            status = if (requestingPermission) {
                requestingPermission = false
                val allowed = runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
                if (allowed) "已允许安装，请再点一次「交给系统安装」。"
                else "还未允许安装。可再次点「交给系统安装」查看系统设置。"
            } else {
                installationStatus(current, localSha)
            }
            cleanupInstalledApkIfConfirmed(context, preferences, current, localSha)
        }
    }

    fun execute(stage: UpdateStage, block: suspend () -> Unit) {
        if (running != null) return
        running = stage
        if (stage == UpdateStage.DOWNLOAD) {
            downloadedBytes = 0L
            totalBytes = update?.size ?: 0L
        }
        val job = scope.launch {
            try {
                block()
            } catch (_: CancellationException) {
                if (stage == UpdateStage.DOWNLOAD) status = "已取消下载"
            } catch (error: Exception) {
                status = updateFailureHint(stage, error)
            } finally {
                running = null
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
            Text(
                "手机应用更新", modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium,
            )
            if (effectiveHubUrl.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        text = if (viaLan) "局域网直连" else "远程连接",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                    )
                }
            }
        }

        Text(
            text = "当前安装 ${updateVersionLabel(installedInfo.versionName)}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        update?.let { candidate ->
            Text(
                text = availableUpdateLabel(candidate.version, candidate.size, candidate.isSameVersionHotfix),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
            )
            candidate.notes?.let { notes ->
                Text("更新说明", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.tertiary)
                Text(notes, style = MaterialTheme.typography.bodySmall)
            }
        }
        status?.let { message ->
            Text(message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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

        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            androidx.compose.material3.OutlinedButton(
                modifier = Modifier.fillMaxWidth(),
                enabled = !busy && effectiveHubUrl.isNotBlank(),
                shape = RoundedCornerShape(10.dp),
                onClick = {
                    execute(UpdateStage.CHECK) {
                        status = null
                        update = null
                        downloaded = null
                        val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                        val manifest = withContext(Dispatchers.IO) {
                            val http = connection("$originUrl/.well-known/anyharness-update.json")
                            try {
                                checkUpdate(http.responseCode == 200, "电脑未提供更新信息。请确认电脑服务已启动并检查配套版本。")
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
                                checkUpdate(bytes.size <= 16 * 1024, "更新信息过大。请在电脑上检查安装包和更新说明。")
                                JSONObject(String(bytes, Charsets.UTF_8))
                            } finally {
                                http.disconnect()
                            }
                        }
                        checkUpdate(manifest.getInt("updateProtocol") == 1, "暂不支持电脑上的更新格式。请在浏览器打开下载页面。")
                        checkUpdate(manifest.optBoolean("available"), "电脑暂无可下载的安装包。请在电脑上检查手机安装包。")
                        checkUpdate(
                            manifest.getString("packageName") == context.packageName &&
                                manifest.getString("apkPath") == "/anyharness/android.apk",
                            "安装包与当前应用不匹配。请在电脑上核对手机安装包。",
                        )
                        val candidateBase = Update(
                            version = manifest.getString("versionName"),
                            code = manifest.getLong("versionCode"),
                            size = manifest.getLong("size"),
                            sha = manifest.getString("sha256").trim().lowercase(),
                            debug = manifest.getString("buildType") == "debug",
                            notes = (manifest.opt("notes") as? String)?.trim()?.takeIf { it.isNotBlank() },
                        )
                        checkUpdate(
                            candidateBase.size in 1..512L * 1024 * 1024 && candidateBase.sha.matches(Regex("[a-f0-9]{64}")),
                            "安装包信息无效，请在电脑上重新准备手机安装包。",
                        )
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
                            status = eval.reason ?: "无需更新。"
                        } else {
                            update = candidateBase.copy(isSameVersionHotfix = eval.isSameVersionHotfix)
                            status = if (eval.isSameVersionHotfix) "版本号相同，但电脑提供的安装包已更新。" else null
                        }
                    }
                },
            ) {
                Text(if (running == UpdateStage.CHECK) "检查中…" else "检查配套版本")
            }

            val candidate = update
            if (candidate != null && downloaded == null && !downloading) {
                Button(
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !busy,
                    onClick = {
                        execute(UpdateStage.DOWNLOAD) {
                            val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                            status = "正在下载并校验安装包…"
                            downloaded = withContext(Dispatchers.IO) {
                                download(context, originUrl, candidate) { dl, total ->
                                    scope.launch(Dispatchers.Main) {
                                        downloadedBytes = dl
                                        totalBytes = total
                                    }
                                }
                            }
                            status = "安装包和签名已核对，尚未安装。"
                        }
                    },
                ) {
                    Text(if (candidate.isSameVersionHotfix) "下载同版本修复" else "下载更新")
                }
            }
            if (downloaded != null && candidate != null) {
                Button(
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !busy,
                    onClick = {
                        execute(UpdateStage.INSTALL) {
                            if (!context.packageManager.canRequestPackageInstalls()) {
                                installer.launch(
                                    Intent(
                                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                        Uri.parse("package:${context.packageName}"),
                                    ),
                                )
                                requestingPermission = true
                                status = "请在系统设置中允许安装更新，返回后再点「交给系统安装」。"
                            } else {
                                requestingPermission = false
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
                                status = "已交给系统安装，返回后会核对安装结果。"
                            }
                        }
                    },
                ) {
                    Text("交给系统安装")
                }
            }
        }

        TextButton(
            enabled = effectiveHubUrl.isNotBlank() && !busy,
            onClick = {
                execute(UpdateStage.BROWSER) {
                    val originUrl = AppUpdatePolicy.resolveUpdateOrigin(effectiveHubUrl)
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("$originUrl/anyharness/update")))
                }
            },
        ) {
            Text("在浏览器打开下载页面")
        }
        SettingsDisclosure(
            title = "版本详情",
            subtitle = if (update == null) "查看手机版本编号" else "查看版本编号和安装包类型",
            resetKey = update,
        ) {
            Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("手机版本编号 ${code(installedInfo)}", style = MaterialTheme.typography.bodySmall)
                update?.let { candidate ->
                    val type = if (candidate.debug) "测试版" else "发行版"
                    Text("电脑提供的版本编号 ${candidate.code} · $type", style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
