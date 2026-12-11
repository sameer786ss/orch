package com.orch.app.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.net.toUri
import com.orch.app.BuildConfig
import com.orch.app.data.OrchHttp
import com.orch.app.data.OrchHttp.executeCancellable
import com.orch.app.data.OrchJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID

data class UpdateInfo(
    val versionCode: Long,
    val tag: String,
    val apkUrl: String,
    val sha256: String,
    val sizeBytes: Long
)

@Serializable
private data class ReleaseManifest(
    val versionCode: Long = 0,
    val versionName: String = "",
    val tag: String = "",
    val abi: String = "",
    val apkUrl: String = "",
    val sha256: String = "",
    val sizeBytes: Long = 0
)

@Serializable
private data class GithubReleaseSummary(
    @SerialName("tag_name") val tagName: String = "",
    val draft: Boolean = false,
    val prerelease: Boolean = false
)

class AppUpdater(private val context: Context) {
    private val http: OkHttpClient
        get() = OrchHttp.client

    private val directory = File(context.cacheDir, "update")
    private val dirMutex = Mutex()

    val installedVersion: Long
        get() {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(0)
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0)
            }
            return PackageInfoCompat.getLongVersionCode(info)
        }

    fun isMeteredNetwork(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        return cm.isActiveNetworkMetered
    }

    suspend fun latest(): UpdateInfo? = withContext(Dispatchers.IO) {
        val body = fetchLatestAppTag()?.let { fetchManifestBody(it) }
            ?: return@withContext null
        val manifest = OrchJson.decodeFromString<ReleaseManifest>(body)
        if (manifest.versionCode <= 0L) return@withContext null
        if (manifest.abi != TARGET_ABI) return@withContext null
        if (!manifest.apkUrl.startsWith("https://") || !SHA256_RE.matches(manifest.sha256)) return@withContext null

        val label = manifest.versionName.takeIf { it.isNotBlank() }?.let { "v$it" }
            ?: displayVersion(manifest.versionCode)
        UpdateInfo(
            versionCode = manifest.versionCode,
            tag = label,
            apkUrl = manifest.apkUrl,
            sha256 = manifest.sha256.lowercase(),
            sizeBytes = manifest.sizeBytes
        )
    }

    private suspend fun fetchManifestBody(tag: String): String? {
        val request = Request.Builder()
            .url("https://github.com/${BuildConfig.ORCH_UPDATE_REPO}/releases/download/$tag/$MANIFEST_NAME")
            .header("Accept", "application/json")
            .build()
        return http.executeCancellable(request) { response ->
            if (response.isSuccessful) response.body.string() else null
        }
    }

    private suspend fun fetchLatestAppTag(): String? {
        var nextUrl: String? = "https://api.github.com/repos/${BuildConfig.ORCH_UPDATE_REPO}/releases?per_page=100"
        var page = 0
        while (nextUrl != null && page < MAX_RELEASE_PAGES) {
            page += 1
            val apiRequest = Request.Builder()
                .url(nextUrl)
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "Orch-Android/${BuildConfig.VERSION_NAME}")
                .build()
            val (found, linkNext) = http.executeCancellable(apiRequest) { response ->
                if (!response.isSuccessful) {
                    throw IOException("Update check failed (HTTP ${response.code}).")
                }
                val list = OrchJson.decodeFromString<List<GithubReleaseSummary>>(response.body.string())
                val tag = list.firstOrNull { !it.draft && !it.prerelease && it.tagName.startsWith("app-v") }?.tagName
                    ?.takeIf { it.isNotBlank() }
                val next = parseNextLink(response.header("Link"))
                tag to next
            }
            if (found != null) return found
            nextUrl = linkNext
        }
        return null
    }

    suspend fun download(info: UpdateInfo, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        dirMutex.withLock {
            directory.mkdirs()
            val target = File(directory, "Orch-${info.versionCode}-$TARGET_ABI.apk")
            if (isValid(target, info) && verifySha256(target, info.sha256)) return@withLock target

            val partial = File(directory, "${target.name}.${UUID.randomUUID()}.part")
            val digest = MessageDigest.getInstance("SHA-256")
            try {
                http.executeCancellable(Request.Builder().url(info.apkUrl).build()) { response ->
                    if (!response.isSuccessful) throw IOException("Download failed (HTTP ${response.code}).")
                    val body = response.body
                    val total = body.contentLength().takeIf { it > 0 } ?: info.sizeBytes
                    var copied = 0L
                    body.byteStream().use { input ->
                        partial.outputStream().use { output ->
                            val buffer = ByteArray(BUFFER_BYTES)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                ensureActive()
                                digest.update(buffer, 0, read)
                                output.write(buffer, 0, read)
                                copied += read
                                if (total > 0) onProgress((copied.toFloat() / total).coerceIn(0f, 1f))
                            }
                        }
                    }
                }
                val actualSha = digest.toHex()
                if (actualSha != info.sha256) {
                    throw IOException("The downloaded update failed verification. Please try again.")
                }
                if (target.exists() && !target.delete()) {
                    throw IOException("Unable to replace the previous update file.")
                }
                if (!partial.renameTo(target)) {
                    throw IOException("Unable to store the update.")
                }
                if (!isValid(target, info)) {
                    target.delete()
                    throw IOException("The downloaded update failed package verification. Please try again.")
                }
                directory.listFiles()?.forEach { file ->
                    if (file != target) file.delete()
                }
                target
            } finally {
                if (partial.exists()) runCatching { partial.delete() }
            }
        }
    }

    suspend fun cleanStale() = withContext(Dispatchers.IO) {
        dirMutex.withLock {
            directory.listFiles()?.forEach { file ->
                val version = archiveVersion(file)
                if (version == null || version <= installedVersion) file.delete()
            }
        }
    }

    fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    fun openInstallSettings() {
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    fun install(apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val sessionId = installer.createSession(params)
        val session = try {
            installer.openSession(sessionId)
        } catch (failure: Throwable) {
            runCatching { installer.abandonSession(sessionId) }
            throw failure
        }
        session.use { activeSession ->
            try {
                apk.inputStream().use { input ->
                    activeSession.openWrite(apk.name, 0, apk.length()).use { output ->
                        input.copyTo(output)
                        activeSession.fsync(output)
                    }
                }
                val callback = PendingIntent.getBroadcast(
                    context,
                    sessionId,
                    Intent(context, UpdateInstallReceiver::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                )
                activeSession.commit(callback.intentSender)
            } catch (failure: Throwable) {
                runCatching { activeSession.abandon() }
                throw failure
            }
        }
    }

    private fun verifySha256(file: File, expected: String): Boolean {
        if (!SHA256_RE.matches(expected)) return false
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(BUFFER_BYTES)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.toHex() == expected
    }

    private fun isValid(file: File, info: UpdateInfo): Boolean =
        file.isFile && archiveVersion(file) == info.versionCode

    private fun archiveVersion(file: File): Long? {
        if (!file.isFile || file.extension != "apk") return null
        val archive = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageArchiveInfo(file.path, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageArchiveInfo(file.path, 0)
        } ?: return null
        if (archive.packageName != context.packageName) return null
        return PackageInfoCompat.getLongVersionCode(archive)
    }

    private companion object {
        const val TARGET_ABI = "arm64-v8a"
        const val MANIFEST_NAME = "app-latest.json"
        const val BUFFER_BYTES = 64 * 1024
        const val MAX_RELEASE_PAGES = 5

        val NEXT_LINK_RE = Regex("""<([^>]+)>;\s*rel="next"""")
        val SHA256_RE = Regex("^[0-9a-fA-F]{64}$")

        fun parseNextLink(linkHeader: String?): String? =
            linkHeader?.let { NEXT_LINK_RE.find(it)?.groupValues?.getOrNull(1) }

        fun MessageDigest.toHex(): String = digest().toHexString()

        fun displayVersion(versionCode: Long): String =
            "v${versionCode / 1_000_000}.${versionCode / 1_000 % 1_000}.${versionCode % 1_000}"
    }
}
