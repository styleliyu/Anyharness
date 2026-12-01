package app.hapi.companion.feature.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest

private data class Update(val version: String, val code: Long, val size: Long, val sha: String, val debug: Boolean)
private fun origin(value: String): String {
    val uri = URI(value.trim())
    require(uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null &&
        uri.query == null && uri.fragment == null && (uri.path.isNullOrEmpty() || uri.path == "/")) { "请输入电脑的 HTTPS 根地址" }
    return value.trim().trimEnd('/')
}
private fun connection(url: String): HttpURLConnection = (URI(url).toURL().openConnection() as HttpURLConnection).apply {
    instanceFollowRedirects = false
    connectTimeout = 15_000
    readTimeout = 60_000
    useCaches = false
    setRequestProperty("Accept-Encoding", "identity")
}
@Suppress("DEPRECATION")
private fun installed(context: Context): PackageInfo = context.packageManager.getPackageInfo(context.packageName,
    if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES)
@Suppress("DEPRECATION")
private fun code(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
@Suppress("DEPRECATION")
private fun signers(info: PackageInfo): Set<String> = (if (Build.VERSION.SDK_INT >= 28)
    info.signingInfo?.apkContentsSigners else info.signatures).orEmpty().map { digest(it.toByteArray()) }.toSet()

private fun download(context: Context, base: String, update: Update): File {
    val directory = File(context.cacheDir, "updates").apply { mkdirs() }
    val partial = File(directory, "android.apk.part")
    val target = File(directory, "android.apk")
    val http = connection("$base/anyharness/android.apk")
    try {
        check(http.responseCode == 200) { "下载失败：HTTP ${http.responseCode}" }
        val hash = MessageDigest.getInstance("SHA-256")
        var size = 0L
        http.inputStream.use { input -> partial.outputStream().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                size += count
                check(size <= update.size) { "安装包大小不符，请重新检查版本" }
                hash.update(buffer, 0, count)
                output.write(buffer, 0, count)
            }
        } }
        check(size == update.size && hash.digest().joinToString("") { "%02x".format(it) } == update.sha) { "安装包校验失败，请重新下载" }
        @Suppress("DEPRECATION")
        val apk = context.packageManager.getPackageArchiveInfo(partial.absolutePath,
            if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES)
            ?: error("无法读取安装包")
        val current = installed(context)
        check(apk.packageName == context.packageName && code(apk) == update.code && code(apk) > code(current)) { "包名或版本不匹配，不能安装" }
        check(signers(apk).isNotEmpty() && signers(apk) == signers(current)) { "签名与当前应用不同，不能覆盖安装；请在电脑确认配套构建" }
        check(!target.exists() || target.delete()) { "无法替换旧下载文件" }
        check(partial.renameTo(target)) { "无法保存安装包" }
        return target
    } finally { http.disconnect(); partial.delete() }
}

/** No task API/JWT dependency: also available before pairing or on protocol mismatch. */
@Composable
fun AppUpdatePanel(hubUrl: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val preferences = remember { context.getSharedPreferences("anyharness-update", Context.MODE_PRIVATE) }
    var update by remember(hubUrl) { mutableStateOf<Update?>(null) }
    var downloaded by remember(hubUrl) { mutableStateOf<File?>(null) }
    var busy by remember { mutableStateOf(false) }
    fun installationStatus(): String {
        val current = installed(context)
        val expected = preferences.getLong("expectedVersion", 0)
        return "当前安装：${current.versionName}（${code(current)}）" + when {
            expected == 0L -> ""
            code(current) >= expected -> "；已确认安装更新"
            else -> "；上次安装尚未完成或已取消"
        }
    }
    var status by remember { mutableStateOf(installationStatus()) }
    val installer = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        status = installationStatus()
    }
    fun execute(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            try { block() }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { status = error.message ?: "更新操作失败" }
            finally { busy = false }
        }
    }
    Column {
        Text("手机应用更新")
        Text(status)
        TextButton(enabled = !busy && hubUrl.isNotBlank(), onClick = { execute {
            update = null; downloaded = null
            val manifest = withContext(Dispatchers.IO) {
                val http = connection(origin(hubUrl) + "/.well-known/anyharness-update.json")
                try {
                    check(http.responseCode == 200) { "电脑未提供独立更新入口" }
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
                } finally { http.disconnect() }
            }
            check(manifest.getInt("updateProtocol") == 1) { "暂不支持此更新协议，请从电脑 APK 入口下载" }
            check(manifest.optBoolean("available")) { manifest.optString("reason", "暂无配套安装包") }
            check(manifest.getString("packageName") == context.packageName && manifest.getString("apkPath") == "/anyharness/android.apk") { "更新包目标不匹配" }
            val candidate = Update(manifest.getString("versionName"), manifest.getLong("versionCode"), manifest.getLong("size"),
                manifest.getString("sha256"), manifest.getString("buildType") == "debug")
            check(candidate.size in 1..512L * 1024 * 1024 && candidate.sha.matches(Regex("[a-f0-9]{64}"))) { "更新信息无效" }
            if (candidate.code <= code(installed(context))) status = installationStatus() + "；电脑提供的版本无需更新"
            else { update = candidate; status = "可更新到 ${candidate.version}（${candidate.code}）" + if (candidate.debug) " · 本机测试构建" else "" }
        } }) { Text(if (busy) "处理中…" else "检查配套版本") }
        val candidate = update
        if (candidate != null && downloaded == null) Button(enabled = !busy, onClick = { execute {
            status = "正在下载并校验安装包…"
            downloaded = withContext(Dispatchers.IO) { download(context, origin(hubUrl), candidate) }
            status = "下载与签名核对完成，尚未安装"
        } }) { Text("下载更新") }
        if (downloaded != null && candidate != null) Button(enabled = !busy, onClick = { execute {
            if (!context.packageManager.canRequestPackageInstalls()) {
                installer.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
                status = "请允许此应用安装更新，返回后再次点击安装"
            } else {
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", downloaded!!)
                installer.launch(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                preferences.edit().putLong("expectedVersion", candidate.code).apply()
                status = "已交给系统安装；实际版本将在返回后重新核对"
            }
        } }) { Text("交给系统安装") }
        TextButton(enabled = hubUrl.isNotBlank(), onClick = { execute {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(origin(hubUrl) + "/anyharness/update")))
        } }) { Text("在浏览器打开电脑 APK 入口") }
    }
}
