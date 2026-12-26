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
import androidx.browser.auth.AuthTabIntent
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.sqrt

class OrchNativeModule : Module() {
  private val ioScope = CoroutineScope(Dispatchers.IO)
  private var audioJob: Job? = null
  private var audioRecord: AudioRecord? = null
  private var authCounter = AtomicInteger(0)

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
      OrchNativeEventBus.onOpenThread = { threadId ->
        sendEvent("onOpenThread", mapOf("threadId" to threadId))
      }
      OrchNativeEventBus.onFcmToken = { token ->
        sendEvent("onFcmToken", mapOf("token" to token))
      }
      OrchNativeEventBus.onInstallStatus = { success, error ->
        sendEvent(
          "onInstallStatus",
          mapOf("success" to success, "error" to error),
        )
      }
    }

    OnDestroy {
      stopRecordingInternal()
      OrchNativeEventBus.onOpenThread = null
      OrchNativeEventBus.onFcmToken = null
      OrchNativeEventBus.onInstallStatus = null
    }

    OnNewIntent { intent ->
      val threadId = intent.getStringExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)?.trim().orEmpty()
      if (threadId.isNotEmpty()) {
        sendEvent("onOpenThread", mapOf("threadId" to threadId))
      }
    }

    Function("getInitialThreadId") {
      val activity = appContext.currentActivity ?: return@Function null
      val threadId = activity.intent?.getStringExtra(OrchNativeBootstrap.EXTRA_THREAD_ID)?.trim()
      if (!threadId.isNullOrEmpty()) threadId else null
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
      try {
        FirebaseMessaging.getInstance().token
          .addOnSuccessListener { token -> promise.resolve(token) }
          .addOnFailureListener { err -> promise.reject("ERR_FCM_TOKEN", err.message, err) }
      } catch (t: Throwable) {
        promise.resolve(null)
      }
    }

    AsyncFunction("openAuthTab") { url: String, redirectHost: String, redirectPath: String, promise: Promise ->
      val activity = appContext.currentActivity as? ComponentActivity
      if (activity == null) {
        promise.reject("ERR_NO_ACTIVITY", "Current activity is unavailable", null)
        return@AsyncFunction
      }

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
          val authIntent = AuthTabIntent.Builder().build()
          authIntent.launch(launcher, Uri.parse(url), redirectHost, redirectPath)
        } catch (t: Throwable) {
          promise.reject("ERR_AUTH_TAB", t.message ?: "Failed to open Auth Tab", t)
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
          val file = resolveLocalFile(filePath)
          ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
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
              promise.resolve(
                mapOf(
                  "pageCount" to count,
                  "pages" to pages,
                ),
              )
            }
          }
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
          val file = resolveLocalFile(filePath)
          val outDir = File(context.cacheDir, "pdf_pages").apply { mkdirs() }
          val key = sha256Hex("${file.absolutePath}:${file.lastModified()}:$pageIndex:$targetWidthPx").take(24)
          val outFile = File(outDir, "p_${key}.png")
          if (!outFile.exists() || outFile.length() == 0L) {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
              PdfRenderer(pfd).use { renderer ->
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
              }
            }
          }
          promise.resolve(Uri.fromFile(outFile).toString())
        } catch (t: Throwable) {
          promise.reject("ERR_PDF_RENDER", t.message ?: "Failed to render PDF page", t)
        }
      }
    }

    AsyncFunction("downloadAndVerifyUpdate") { apkUrl: String, expectedSha256: String, expectedSizeBytes: Double, promise: Promise ->
      ioScope.launch {
        try {
          val context = appContext.reactContext
            ?: throw IllegalStateException("React context unavailable")
          val updateDir = File(context.cacheDir, "updates").apply { mkdirs() }
          val targetFile = File(updateDir, "Orch-update.apk")
          if (targetFile.exists()) targetFile.delete()

          val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 30_000
            instanceFollowRedirects = true
          }
          try {
            val status = conn.responseCode
            if (status !in 200..299) {
              throw IllegalStateException("Download failed with HTTP $status")
            }
            val total = conn.contentLengthLong.takeIf { it > 0 } ?: expectedSizeBytes.toLong()
            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L
            var lastEmit = 0L
            conn.inputStream.use { input ->
              FileOutputStream(targetFile).use { output ->
                val buf = ByteArray(32 * 1024)
                while (true) {
                  val read = input.read(buf)
                  if (read <= 0) break
                  output.write(buf, 0, read)
                  digest.update(buf, 0, read)
                  downloaded += read
                  val now = System.currentTimeMillis()
                  if (now - lastEmit > 120) {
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
            if (expectedSha256.isNotBlank() && !actualSha.equals(expectedSha256.trim(), ignoreCase = true)) {
              targetFile.delete()
              throw SecurityException("APK SHA-256 mismatch")
            }
            if (expectedSizeBytes > 0 && downloaded != expectedSizeBytes.toLong()) {
              targetFile.delete()
              throw IllegalStateException("APK size mismatch")
            }
            promise.resolve(targetFile.absolutePath)
          } finally {
            conn.disconnect()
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
          val installer = context.packageManager.packageInstaller
          val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
          val sessionId = installer.createSession(params)
          installer.openSession(sessionId).use { session ->
            FileInputStream(apkFile).use { input ->
              session.openWrite("orch-update", 0, apkFile.length()).use { output ->
                val buf = ByteArray(32 * 1024)
                while (true) {
                  val read = input.read(buf)
                  if (read <= 0) break
                  output.write(buf, 0, read)
                }
                session.fsync(output)
              }
            }
            val callbackIntent = Intent(context, UpdateInstallReceiver::class.java)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val sender = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags).intentSender
            session.commit(sender)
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

  @SuppressLint("MissingPermission")
  private fun startRecordingInternal() {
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
    record.startRecording()

    audioJob = ioScope.launch {
      val byteBuffer = ByteArray(1280) // 40ms @ 16kHz 16-bit mono
      while (isActive && record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
        val read = record.read(byteBuffer, 0, byteBuffer.size)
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
        }
      }
    }
  }

  private fun stopRecordingInternal() {
    audioJob?.cancel()
    audioJob = null
    val record = audioRecord
    audioRecord = null
    if (record != null) {
      try {
        if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
          record.stop()
        }
      } catch (_: Throwable) {
      }
      try {
        record.release()
      } catch (_: Throwable) {
      }
    }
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
