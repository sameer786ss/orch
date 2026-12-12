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
import com.orch.app.protocol.AndroidReleaseDto
import com.orch.app.protocol.OrchNetwork
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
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

    fun fromRelease(dto: AndroidReleaseDto): UpdateInfo? {
        if (dto.versionCode <= 0L) return null
        if (!isAllowedDownloadUrl(dto.downloadUrl) || !SHA256_RE.matches(dto.sha256)) return null

        val label = dto.versionName.takeIf { it.isNotBlank() }?.let { "v$it" }
            ?: dto.tag.takeIf { it.isNotBlank() }
            ?: displayVersion(dto.versionCode)
        return UpdateInfo(
            versionCode = dto.versionCode,
            tag = label,
            apkUrl = dto.downloadUrl,
            sha256 = dto.sha256.lowercase(),
            sizeBytes = dto.sizeBytes
        )
    }

    private fun isAllowedDownloadUrl(rawUrl: String): Boolean {
        val uri = rawUrl.toUri()
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        val cloudHost = com.orch.app.BuildConfig.CLOUD_API_URL.toUri().host?.lowercase()
        return host in ALLOWED_DOWNLOAD_HOSTS || (cloudHost != null && host == cloudHost)
    }

    suspend fun download(info: UpdateInfo, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        dirMutex.withLock {
            directory.mkdirs()
            val target = File(directory, "Orch-${info.versionCode}.apk")
            if (isValid(target, info) && verifySha256(target, info.sha256)) return@withLock target

            val partial = File(directory, "${target.name}.${UUID.randomUUID()}.part")
            val digest = MessageDigest.getInstance("SHA-256")
            try {
                val call = http.newCall(Request.Builder().url(info.apkUrl).build())
                val cancelHandle = coroutineContext[Job]?.invokeOnCompletion { call.cancel() }
                try {
                    call.execute().use { response ->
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
                } finally {
                    cancelHandle?.dispose()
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
        return archive.longVersionCode
    }

    private companion object {
        const val BUFFER_BYTES = 64 * 1024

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
