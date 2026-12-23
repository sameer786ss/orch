package com.orch.app.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.os.Build
import android.provider.Settings
import androidx.core.net.toUri
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.OrchNetwork.awaitResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import kotlin.coroutines.coroutineContext

data class UpdateInfo(
    val versionCode: Long,
    val tag: String,
    val apkUrl: String,
    val sha256: String,
    val sizeBytes: Long
)

class AppUpdater(private val context: Context) {
    private val http: OkHttpClient
        get() = OrchNetwork.okHttp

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
            return info.longVersionCode
        }

    fun isMeteredNetwork(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        return cm.isActiveNetworkMetered
    }

    suspend fun checkLatest(): UpdateInfo? = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(LATEST_MANIFEST_URL).build()).awaitResponse().use { response ->
            if (!response.isSuccessful) return@withContext null
            if (!isAllowedDownloadUrl(response.request.url.toString())) return@withContext null
            val raw = response.body.source().use { source ->
                if (source.request(MAX_MANIFEST_BYTES + 1L)) return@withContext null
                source.readUtf8()
            }
            if (raw.isBlank()) return@withContext null
            val manifest = OrchJson.decodeFromString<GitHubAndroidManifest>(raw)
            if (manifest.abi != null && manifest.abi !in Build.SUPPORTED_ABIS) return@withContext null
            if (manifest.versionCode <= 0L) return@withContext null
            if (!isAllowedDownloadUrl(manifest.apkUrl) || !SHA256_RE.matches(manifest.sha256)) {
                return@withContext null
            }
            val trimmedVersion = manifest.versionName.trim()
            val label = trimmedVersion.takeIf { it.isNotEmpty() }?.let {
                if (it.startsWith("v", ignoreCase = true)) it else "v$it"
            }
                ?: manifest.tag.trim().takeIf { it.isNotEmpty() }
                ?: displayVersion(manifest.versionCode)
            UpdateInfo(
                versionCode = manifest.versionCode,
                tag = label,
                apkUrl = manifest.apkUrl,
                sha256 = manifest.sha256.lowercase(),
                sizeBytes = manifest.sizeBytes
            )
        }
    }

    private fun isAllowedDownloadUrl(rawUrl: String): Boolean {
        val uri = rawUrl.toUri()
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        if (host !in ALLOWED_DOWNLOAD_HOSTS) return false
        if (host == "github.com") {
            val path = uri.encodedPath ?: return false
            return path.startsWith(ALLOWED_GITHUB_PREFIX)
        }
        return true
    }

    suspend fun download(info: UpdateInfo, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        dirMutex.withLock {
            directory.mkdirs()
            val target = File(directory, "Orch-${info.versionCode}.apk")
            if (isValid(target, info) && verifySha256(target, info.sha256)) {
                onProgress(1f)
                return@withLock target
            }

            val partial = File(directory, "Orch-${info.versionCode}.${UUID.randomUUID()}$PART_SUFFIX")
            val digest = MessageDigest.getInstance("SHA-256")
            try {
                http.newCall(Request.Builder().url(info.apkUrl).build()).awaitResponse().use { response ->
                    if (!response.isSuccessful) throw IOException("Download failed (HTTP ${response.code}).")
                    if (!isAllowedDownloadUrl(response.request.url.toString())) {
                        throw IOException("Blocked update download redirect.")
                    }
                    val body = response.body
                    val contentLength = body.contentLength()
                    val maxBytes = if (info.sizeBytes > 0L) minOf(info.sizeBytes, MAX_APK_BYTES) else MAX_APK_BYTES
                    if (contentLength > maxBytes) {
                        throw IOException("The update file exceeded its expected size.")
                    }
                    val total = contentLength.takeIf { it > 0 } ?: info.sizeBytes
                    var copied = 0L
                    var lastReportedProgress = -1f
                    body.byteStream().use { input ->
                        partial.outputStream().use { output ->
                            val buffer = ByteArray(BUFFER_BYTES)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                ensureActive()
                                copied += read
                                if (copied > maxBytes) {
                                    throw IOException("The downloaded update exceeded its expected size.")
                                }
                                digest.update(buffer, 0, read)
                                output.write(buffer, 0, read)
                                if (total > 0) {
                                    val progress = (copied.toFloat() / total).coerceIn(0f, 1f)
                                    if (progress >= 1f || progress - lastReportedProgress >= 0.01f) {
                                        lastReportedProgress = progress
                                        onProgress(progress)
                                    }
                                }
                            }
                        }
                    }
                }
                val actualSha = digest.toHex()
                if (actualSha != info.sha256) {
                    throw IOException("The downloaded update failed verification. Please try again.")
                }
                if (!isValid(partial, info) || !hasMatchingSignature(partial)) {
                    throw IOException("The downloaded update failed package verification. Please try again.")
                }
                val backup = if (target.exists()) File(directory, "${target.name}.bak") else null
                if (backup != null) {
                    backup.delete()
                    if (!target.renameTo(backup)) {
                        throw IOException("Unable to replace the previous update file.")
                    }
                }
                if (!partial.renameTo(target)) {
                    backup?.renameTo(target)
                    throw IOException("Unable to store the update.")
                }
                backup?.delete()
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
                val version = if (file.name.endsWith(PART_SUFFIX)) null else archiveVersion(file)
                if (version == null || version <= installedVersion) file.delete()
            }
        }
    }

    fun canInstall(): Boolean = context.packageManager.canRequestPackageInstalls()

    fun openInstallSettings(): Boolean = runCatching {
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }.isSuccess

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

    private suspend fun verifySha256(file: File, expected: String): Boolean {
        if (!SHA256_RE.matches(expected)) return false
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(BUFFER_BYTES)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                coroutineContext.ensureActive()
                digest.update(buffer, 0, read)
            }
        }
        return digest.toHex() == expected
    }

    private fun isValid(file: File, info: UpdateInfo): Boolean =
        file.isFile && archiveVersion(file) == info.versionCode

    private fun hasMatchingSignature(archive: File): Boolean {
        val pm = context.packageManager
        val flags = PackageManager.GET_SIGNING_CERTIFICATES.toLong()
        val installedInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(flags))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
        }
        val archiveInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(archive.path, PackageManager.PackageInfoFlags.of(flags))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(archive.path, PackageManager.GET_SIGNING_CERTIFICATES)
        } ?: return false
        val installedSigs = installedInfo.signingInfo?.apkContentsSigners?.map { it.toByteArray().toList() }?.toSet().orEmpty()
        val archiveSigs = archiveInfo.signingInfo?.apkContentsSigners?.map { it.toByteArray().toList() }?.toSet().orEmpty()
        return installedSigs.isNotEmpty() && archiveSigs.isNotEmpty() && installedSigs == archiveSigs
    }

    private fun archiveVersion(file: File): Long? {
        if (!file.isFile || file.extension != "apk") return null
        val archive = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageArchiveInfo(file.path, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageArchiveInfo(file.path, 0)
        } ?: return null
        if (archive.packageName != context.packageName) return null
        return archive.longVersionCode
    }

    @Serializable
    private data class GitHubAndroidManifest(
        val versionCode: Long = 0L,
        val versionName: String = "",
        val tag: String = "",
        val abi: String? = null,
        val apkUrl: String = "",
        val sha256: String = "",
        val sizeBytes: Long = 0L
    )

    private companion object {
        const val BUFFER_BYTES = 64 * 1024
        const val PART_SUFFIX = ".part.apk"
        const val MAX_MANIFEST_BYTES = 256 * 1024L
        const val MAX_APK_BYTES = 250L * 1024L * 1024L
        const val ALLOWED_GITHUB_PREFIX = "/sameer786ss/orch/"
        const val LATEST_MANIFEST_URL =
            "https://github.com/sameer786ss/orch/releases/download/android-latest/app-latest.json"

        val ALLOWED_DOWNLOAD_HOSTS = setOf(
            "github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com"
        )

        val SHA256_RE = Regex("^[0-9a-fA-F]{64}$")

        fun MessageDigest.toHex(): String = digest().toHexString()

        fun displayVersion(versionCode: Long): String =
            "v${versionCode / 1_000_000}.${versionCode / 1_000 % 1_000}.${versionCode % 1_000}"
    }
}
