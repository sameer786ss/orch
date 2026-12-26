package com.orch.app.bridge

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.browser.auth.AuthTabColorSchemeParams
import androidx.browser.auth.AuthTabIntent
import androidx.core.content.ContextCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.coroutineContext
import kotlin.math.sqrt

class OrchNativeModule : Module() {
  private val ioScope = CoroutineScope(Dispatchers.IO)
  private val audioLock = Any()
  private val recordingActive = AtomicBoolean(false)
  private var audioJob: Job? = null
  private var audioRecord: AudioRecord? = null
  private var authCounter = AtomicInteger(0)

  private val pdfLock = Any()
  private var activePdfKey: String? = null
  private var activePdfPfd: ParcelFileDescriptor? = null
  private var activePdfRenderer: PdfRenderer? = null

  companion object {
    private const val MAX_APK_BYTES = 250L * 1024L * 1024L
    private const val MAX_REDIRECTS = 5
    private const val PART_SUFFIX = ".part.apk"
    private const val MAX_CACHED_PDF_PAGES = 60
    private const val ALLOWED_GITHUB_PREFIX = "/sameer786ss/orch/"
    private val ALLOWED_DOWNLOAD_HOSTS = setOf(
      "github.com",
      "objects.githubusercontent.com",
      "release-assets.githubusercontent.com",
    )
    private val SHA256_RE = Regex("^[0-9a-fA-F]{64}$")
  }

  override fun definition() = ModuleDefinition {
    Name("OrchNative")

    Events(
      "onAudioChunk",
      "onOpenThread",
      "onFcmToken",
      "onUpdateProgress",
      "onInstallStatus",
    )

    OnCreate {
      OrchNativeEventBus.bind(
        onOpenThread = { threadId ->
          sendEvent("onOpenThread", mapOf("threadId" to threadId))
        },
        onFcmToken = { token ->
          sendEvent("onFcmToken", mapOf("token" to token))
        },
        onInstallStatus = { success, error ->
          sendEvent(
            "onInstallStatus",
            mapOf("success" to success, "error" to error),
          )
        },
      )
    }

    OnDestroy {
      stopRecordingInternal()
      closeCachedPdfRenderer()
      OrchNativeEventBus.unbind()
    }

    OnNewIntent { intent ->
      val threadId = intent.getStringExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)?.trim().orEmpty()
      if (threadId.isNotEmpty()) {
        intent.removeExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)
        sendEvent("onOpenThread", mapOf("threadId" to threadId))
      }
    }

    Function("getInitialThreadId") {
      val activity = appContext.currentActivity ?: return@Function null
      val threadId = activity.intent?.getStringExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)?.trim()
      if (!threadId.isNullOrEmpty()) {
        activity.intent?.removeExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)
        threadId
      } else {
        null
      }
    }

    Function("getInstalledVersionCode") {
      val context = appContext.reactContext ?: return@Function 0L
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      info.longVersionCode
    }

    Function("isMeteredNetwork") {
      val context = appContext.reactContext ?: return@Function false
      val cm = context.getSystemService(ConnectivityManager::class.java) ?: return@Function false
      cm.isActiveNetworkMetered
    }

    Function("canInstallPackages") {
      val context = appContext.reactContext ?: return@Function false
      context.packageManager.canRequestPackageInstalls()
    }

    Function("openInstallSettings") {
      val activity = appContext.currentActivity ?: return@Function false
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${activity.packageName}"),
      ).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
      true
    }

    Function("openAppNotificationSettings") {
      val activity = appContext.currentActivity ?: return@Function false
      val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
      true
    }

    Function("setSystemNightMode") { mode: String ->
      val context = appContext.reactContext ?: return@Function Unit
      val uiMode = context.getSystemService(UiModeManager::class.java) ?: return@Function Unit
      val nightMode = when (mode) {
        "dark" -> UiModeManager.MODE_NIGHT_YES
        "light" -> UiModeManager.MODE_NIGHT_NO
        else -> UiModeManager.MODE_NIGHT_AUTO
      }
      uiMode.setApplicationNightMode(nightMode)
    }

    AsyncFunction("getFcmToken") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null || FirebaseApp.getApps(context).isEmpty()) {
        promise.resolve(null)
        return@AsyncFunction
      }
      try {
        FirebaseMessaging.getInstance().token
          .addOnSuccessListener { token -> promise.resolve(token) }
          .addOnFailureListener { err -> promise.reject("ERR_FCM_TOKEN", err.message, err) }
      } catch (_: Throwable) {
        promise.resolve(null)
      }
    }

    AsyncFunction("openAuthTab") { url: String, redirectHost: String, redirectPath: String, promise: Promise ->
      val activity = appContext.currentActivity as? ComponentActivity
      if (activity == null) {
        promise.reject("ERR_NO_ACTIVITY", "Current activity is unavailable", null)
        return@AsyncFunction
      }

      val settled = AtomicBoolean(false)
      activity.runOnUiThread {
        try {
          val key = "orch_auth_${authCounter.incrementAndGet()}_${UUID.randomUUID()}"
          var launcherRef: ActivityResultLauncher<Intent>? = null
          val contract = AuthTabIntent.AuthenticateUserResultContract()
          val launcher = activity.activityResultRegistry.register(key, contract) { result ->
            try {
              launcherRef?.unregister()
            } catch (_: Throwable) {
            }
            if (!settled.compareAndSet(false, true)) return@register
            when (result.resultCode) {
              AuthTabIntent.RESULT_OK -> {
                promise.resolve(
                  mapOf(
                    "type" to "success",
                    "url" to result.resultUri?.toString(),
                  ),
                )
              }
              AuthTabIntent.RESULT_CANCELED -> {
                promise.resolve(mapOf("type" to "cancel"))
              }
              AuthTabIntent.RESULT_VERIFICATION_FAILED -> {
                promise.reject("ERR_AUTH_VERIFICATION", "Callback verification failed", null)
              }
              AuthTabIntent.RESULT_VERIFICATION_TIMED_OUT -> {
                promise.reject("ERR_AUTH_TIMEOUT", "Authentication timed out", null)
              }
              else -> {
                promise.resolve(mapOf("type" to "cancel"))
              }
            }
          }
          launcherRef = launcher
          val builder = AuthTabIntent.Builder()
          val bgRes = activity.resources.getIdentifier("orch_background", "color", activity.packageName)
          if (bgRes != 0) {
            val colors = AuthTabColorSchemeParams.Builder()
              .setToolbarColor(ContextCompat.getColor(activity, bgRes))
              .build()
            builder.setDefaultColorSchemeParams(colors)
          }
          val authIntent = builder.build()
          authIntent.launch(launcher, Uri.parse(url), redirectHost, redirectPath)
        } catch (t: Throwable) {
          if (settled.compareAndSet(false, true)) {
            promise.reject("ERR_AUTH_TAB", t.message ?: "Failed to open Auth Tab", t)
          }
        }
      }
    }

    AsyncFunction("startAudioCapture") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "React context unavailable", null)
        return@AsyncFunction
      }
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        promise.reject("ERR_AUDIO_PERMISSION", "Microphone permission not granted", null)
        return@AsyncFunction
      }

      stopRecordingInternal()
      try {
        startRecordingInternal()
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("ERR_AUDIO_START", t.message ?: "Failed to start audio capture", t)
      }
    }

    Function("stopAudioCapture") {
      stopRecordingInternal()
      true
    }

    AsyncFunction("getPdfInfo") { filePath: String, promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
            ?: throw IllegalStateException("React context unavailable")
          val info = synchronized(pdfLock) {
            val renderer = obtainPdfRenderer(context, filePath)
            val count = renderer.pageCount
            val pages = ArrayList<Map<String, Any>>(count)
            for (i in 0 until count) {
              renderer.openPage(i).use { page ->
                val w = page.width
                val h = page.height
                val aspect = if (h > 0) w.toDouble() / h.toDouble() else 0.77
                pages.add(
                  mapOf(
                    "width" to w,
                    "height" to h,
                    "aspectRatio" to aspect,
                  ),
                )
              }
            }
            mapOf(
              "pageCount" to count,
              "pages" to pages,
            )
          }
          promise.resolve(info)
        } catch (t: Throwable) {
          promise.reject("ERR_PDF_INFO", t.message ?: "Failed to open PDF", t)
        }
      }
    }

    AsyncFunction("renderPdfPage") { filePath: String, pageIndex: Int, targetWidthPx: Int, promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
            ?: throw IllegalStateException("React context unavailable")
          val outDir = File(context.cacheDir, "pdf_pages").apply { mkdirs() }
          val stamp = if (filePath.startsWith("content://")) 0L else resolveLocalFile(filePath).lastModified()
          val key = sha256Hex("$filePath:$stamp:$pageIndex:$targetWidthPx").take(24)
          val outFile = File(outDir, "p_${key}.png")
          if (!outFile.exists() || outFile.length() == 0L) {
            synchronized(pdfLock) {
              if (!outFile.exists() || outFile.length() == 0L) {
                val renderer = obtainPdfRenderer(context, filePath)
                val clampedIdx = pageIndex.coerceIn(0, (renderer.pageCount - 1).coerceAtLeast(0))
                renderer.openPage(clampedIdx).use { page ->
                  val width = targetWidthPx.coerceIn(320, 2048)
                  val height = ((width.toDouble() * page.height.toDouble()) / page.width.coerceAtLeast(1))
                    .toInt()
                    .coerceAtLeast(1)
                  val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                  try {
                    bitmap.eraseColor(Color.WHITE)
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    FileOutputStream(outFile).use { fos ->
                      bitmap.compress(Bitmap.CompressFormat.PNG, 95, fos)
                    }
                  } finally {
                    bitmap.recycle()
                  }
                }
                prunePdfCache(outDir)
              }
            }
          } else {
            outFile.setLastModified(System.currentTimeMillis())
          }
          promise.resolve(Uri.fromFile(outFile).toString())
        } catch (t: Throwable) {
          promise.reject("ERR_PDF_RENDER", t.message ?: "Failed to render PDF page", t)
        }
      }
    }

    AsyncFunction("cleanStaleUpdates") { promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
          if (context != null) {
            val installedVersion = context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode
            val updateDir = File(context.cacheDir, "updates")
            updateDir.listFiles()?.forEach { file ->
              val ver = if (file.name.endsWith(PART_SUFFIX)) null else archiveVersion(context, file)
              if (ver == null || ver <= installedVersion) {
                file.delete()
              }
            }
          }
          promise.resolve(null)
        } catch (_: Throwable) {
          promise.resolve(null)
        }
      }
    }

    AsyncFunction("downloadAndVerifyUpdate") { apkUrl: String, expectedSha256: String, expectedSizeBytes: Double, expectedVersionCode: Double, promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
            ?: throw IllegalStateException("React context unavailable")
          val cleanSha = expectedSha256.trim().lowercase()
          if (!SHA256_RE.matches(cleanSha)) {
            throw SecurityException("Invalid update SHA-256 digest")
          }
          if (!isAllowedDownloadUrl(apkUrl)) {
            throw SecurityException("Blocked untrusted update URL")
          }

          val expectedVersion = expectedVersionCode.toLong()
          val updateDir = File(context.cacheDir, "updates").apply { mkdirs() }
          val fileName = if (expectedVersion > 0L) "Orch-${expectedVersion}.apk" else "Orch-update.apk"
          val targetFile = File(updateDir, fileName)

          if (isValidArchive(context, targetFile, expectedVersion) &&
            verifyFileSha256(targetFile, cleanSha) &&
            hasMatchingSignature(context, targetFile)
          ) {
            val len = targetFile.length().toDouble()
            sendEvent(
              "onUpdateProgress",
              mapOf("downloadedBytes" to len, "totalBytes" to len),
            )
            promise.resolve(targetFile.absolutePath)
            return@launch
          }

          val partialFile = File(updateDir, "Orch-${expectedVersion}.${UUID.randomUUID()}$PART_SUFFIX")
          val conn = openAllowedConnection(apkUrl)
          try {
            val status = conn.responseCode
            if (status !in 200..299) {
              throw IllegalStateException("Download failed with HTTP $status")
            }
            val contentLength = conn.contentLengthLong
            val maxBytes = if (expectedSizeBytes > 0) minOf(expectedSizeBytes.toLong(), MAX_APK_BYTES) else MAX_APK_BYTES
            if (contentLength > maxBytes) {
              throw IllegalStateException("Update file exceeded expected size")
            }
            val total = contentLength.takeIf { it > 0 } ?: expectedSizeBytes.toLong()
            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            var lastEmit = 0L

            conn.inputStream.use { input ->
              FileOutputStream(partialFile).use { output ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                  val read = input.read(buf)
                  if (read < 0) break
                  coroutineContext.ensureActive()
                  downloaded += read
                  if (downloaded > maxBytes) {
                    throw IllegalStateException("Downloaded update exceeded expected size")
                  }
                  output.write(buf, 0, read)
                  digest.update(buf, 0, read)
                  val now = System.currentTimeMillis()
                  if (now - lastEmit > 100) {
                    lastEmit = now
                    sendEvent(
                      "onUpdateProgress",
                      mapOf(
                        "downloadedBytes" to downloaded.toDouble(),
                        "totalBytes" to total.toDouble(),
                      ),
                    )
                  }
                }
              }
            }
            sendEvent(
              "onUpdateProgress",
              mapOf(
                "downloadedBytes" to downloaded.toDouble(),
                "totalBytes" to total.toDouble(),
              ),
            )

            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (actualSha != cleanSha) {
              throw SecurityException("The downloaded update failed SHA-256 verification")
            }
            if (expectedSizeBytes > 0 && downloaded != expectedSizeBytes.toLong()) {
              throw IllegalStateException("The downloaded update size did not match")
            }
            if (!isValidArchive(context, partialFile, expectedVersion) || !hasMatchingSignature(context, partialFile)) {
              throw SecurityException("The downloaded APK failed package signature verification")
            }

            if (targetFile.exists()) {
              targetFile.delete()
            }
            if (!partialFile.renameTo(targetFile)) {
              throw IllegalStateException("Unable to store verified update APK")
            }
            updateDir.listFiles()?.forEach { file ->
              if (file != targetFile) file.delete()
            }
            promise.resolve(targetFile.absolutePath)
          } finally {
            conn.disconnect()
            if (partialFile.exists()) {
              runCatching { partialFile.delete() }
            }
          }
        } catch (t: Throwable) {
          promise.reject("ERR_UPDATE_DOWNLOAD", t.message ?: "Update download failed", t)
        }
      }
    }

    AsyncFunction("installUpdateApk") { filePath: String, promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
            ?: throw IllegalStateException("React context unavailable")
          val apkFile = resolveLocalFile(filePath)
          if (!apkFile.isFile || !hasMatchingSignature(context, apkFile)) {
            throw SecurityException("Update APK is missing or failed signature check")
          }

          val installer = context.packageManager.packageInstaller
          val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
          }
          val sessionId = installer.createSession(params)
          val session = try {
            installer.openSession(sessionId)
          } catch (t: Throwable) {
            runCatching { installer.abandonSession(sessionId) }
            throw t
          }

          session.use { activeSession ->
            try {
              FileInputStream(apkFile).use { input ->
                activeSession.openWrite("orch-update", 0, apkFile.length()).use { output ->
                  val buf = ByteArray(64 * 1024)
                  while (true) {
                    val read = input.read(buf)
                    if (read < 0) break
                    output.write(buf, 0, read)
                  }
                  activeSession.fsync(output)
                }
              }
              val callbackIntent = Intent(context, UpdateInstallReceiver::class.java)
              val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
              val sender = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags).intentSender
              activeSession.commit(sender)
            } catch (t: Throwable) {
              runCatching { activeSession.abandon() }
              throw t
            }
          }
          withContext(Dispatchers.Main) {
            promise.resolve(true)
          }
        } catch (t: Throwable) {
          promise.reject("ERR_UPDATE_INSTALL", t.message ?: "Install failed", t)
        }
      }
    }
  }

  private fun openAllowedConnection(startUrl: String): HttpURLConnection {
    var currentUrl = startUrl
    for (hop in 0..MAX_REDIRECTS) {
      if (!isAllowedDownloadUrl(currentUrl)) {
        throw SecurityException("Blocked redirect to untrusted host")
      }
      val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
        instanceFollowRedirects = false
      }
      val status = conn.responseCode
      if (status in 300..399) {
        val location = conn.getHeaderField("Location")?.trim()
        conn.disconnect()
        if (location.isNullOrEmpty()) {
          throw IllegalStateException("Redirect missing Location header")
        }
        currentUrl = URL(URL(currentUrl), location).toString()
        continue
      }
      return conn
    }
    throw IllegalStateException("Too many redirects while downloading update")
  }

  private fun isAllowedDownloadUrl(rawUrl: String): Boolean {
    val uri = Uri.parse(rawUrl)
    if (!uri.scheme.equals("https", ignoreCase = true)) return false
    val host = uri.host?.lowercase() ?: return false
    if (host !in ALLOWED_DOWNLOAD_HOSTS) return false
    if (host == "github.com") {
      val path = uri.encodedPath ?: return false
      return path.startsWith(ALLOWED_GITHUB_PREFIX)
    }
    return true
  }

  private suspend fun verifyFileSha256(file: File, expectedLowerHex: String): Boolean {
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(file).use { input ->
      val buf = ByteArray(64 * 1024)
      while (true) {
        val read = input.read(buf)
        if (read < 0) break
        coroutineContext.ensureActive()
        digest.update(buf, 0, read)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) } == expectedLowerHex
  }

  private fun archiveVersion(context: Context, file: File): Long? {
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

  private fun isValidArchive(context: Context, file: File, expectedVersionCode: Long): Boolean {
    val ver = archiveVersion(context, file) ?: return false
    return expectedVersionCode <= 0L || ver == expectedVersionCode
  }

  private fun hasMatchingSignature(context: Context, archive: File): Boolean {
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

  @SuppressLint("MissingPermission")
  private fun startRecordingInternal() {
    synchronized(audioLock) {
      val sampleRate = 16000
      val minBuf = AudioRecord.getMinBufferSize(
        sampleRate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      )
      val bufferBytes = maxOf(minBuf, 1280 * 4)
      val record = AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION,
        sampleRate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        bufferBytes,
      )
      if (record.state != AudioRecord.STATE_INITIALIZED) {
        record.release()
        throw IllegalStateException("AudioRecord failed to initialize")
      }
      audioRecord = record
      recordingActive.set(true)
      record.startRecording()

      audioJob = ioScope.launch {
        val byteBuffer = ByteArray(1280) // 40ms @ 16kHz 16-bit mono
        try {
          while (isActive && recordingActive.get() && record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
            val read = try {
              record.read(byteBuffer, 0, byteBuffer.size)
            } catch (_: Throwable) {
              break
            }
            if (!recordingActive.get()) break
            if (read > 0) {
              val slice = if (read == byteBuffer.size) byteBuffer else byteBuffer.copyOf(read)
              var sumSquares = 0.0
              val sampleCount = read / 2
              var i = 0
              while (i + 1 < read) {
                val lo = slice[i].toInt() and 0xFF
                val hi = slice[i + 1].toInt()
                val sample = (hi shl 8) or lo
                val norm = sample.toDouble() / 32768.0
                sumSquares += norm * norm
                i += 2
              }
              val rms = if (sampleCount > 0) sqrt(sumSquares / sampleCount) else 0.0
              val level = (rms * 4.5).coerceIn(0.0, 1.0)
              val b64 = Base64.encodeToString(slice, Base64.NO_WRAP)
              sendEvent(
                "onAudioChunk",
                mapOf(
                  "pcmBase64" to b64,
                  "level" to level,
                ),
              )
            } else if (read < 0) {
              break
            }
          }
        } finally {
          synchronized(audioLock) {
            if (audioRecord === record) {
              audioRecord = null
            }
            runCatching {
              if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                record.stop()
              }
            }
            runCatching { record.release() }
          }
        }
      }
    }
  }

  private fun stopRecordingInternal() {
    synchronized(audioLock) {
      recordingActive.set(false)
      val job = audioJob
      audioJob = null
      val record = audioRecord
      if (record != null) {
        runCatching {
          if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
            record.stop()
          }
        }
        if (job == null) {
          audioRecord = null
          runCatching { record.release() }
        }
      }
      job?.cancel()
    }
  }

  private fun obtainPdfRenderer(context: Context, filePath: String): PdfRenderer {
    val stamp = if (filePath.startsWith("content://")) 0L else resolveLocalFile(filePath).lastModified()
    val key = "$filePath:$stamp"
    val existing = activePdfRenderer
    if (existing != null && activePdfKey == key) {
      return existing
    }
    closeCachedPdfRendererLocked()
    val pfd = openPdfDescriptor(context, filePath)
    val renderer = try {
      PdfRenderer(pfd)
    } catch (t: Throwable) {
      runCatching { pfd.close() }
      throw t
    }
    activePdfKey = key
    activePdfPfd = pfd
    activePdfRenderer = renderer
    return renderer
  }

  private fun closeCachedPdfRenderer() {
    synchronized(pdfLock) {
      closeCachedPdfRendererLocked()
    }
  }

  private fun closeCachedPdfRendererLocked() {
    activePdfKey = null
    runCatching { activePdfRenderer?.close() }
    activePdfRenderer = null
    runCatching { activePdfPfd?.close() }
    activePdfPfd = null
  }

  private fun prunePdfCache(outDir: File) {
    val files = outDir.listFiles() ?: return
    if (files.size <= MAX_CACHED_PDF_PAGES) return
    val sorted = files.sortedBy { it.lastModified() }
    val excess = sorted.size - MAX_CACHED_PDF_PAGES
    for (i in 0 until excess) {
      runCatching { sorted[i].delete() }
    }
  }

  private fun openPdfDescriptor(context: Context, raw: String): ParcelFileDescriptor {
    if (raw.startsWith("content://")) {
      return context.contentResolver.openFileDescriptor(Uri.parse(raw), "r")
        ?: throw IllegalStateException("Unable to open PDF content URI")
    }
    return ParcelFileDescriptor.open(resolveLocalFile(raw), ParcelFileDescriptor.MODE_READ_ONLY)
  }

  private fun resolveLocalFile(raw: String): File {
    val clean = if (raw.startsWith("file://")) {
      Uri.parse(raw).path ?: raw.removePrefix("file://")
    } else {
      raw
    }
    return File(clean)
  }

  private fun sha256Hex(value: String): String {
    val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    return bytes.joinToString("") { "%02x".format(it) }
  }
}
