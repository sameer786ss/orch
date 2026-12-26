package com.orch.app.bridge

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.net.HttpURLConnection
import java.net.URL

class NotificationActionReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION_RESPOND = "com.orch.app.ACTION_INTERACTION_RESPOND"
    const val EXTRA_INTERACTION_ID = "interaction_id"
    const val EXTRA_ACTION_TOKEN = "action_token"
    const val EXTRA_KIND = "kind"
    const val EXTRA_DECISION = "decision"
    const val EXTRA_REPLY_VALUE = "reply_value"
    const val EXTRA_NOTIFICATION_ID = "notification_id"
    const val KEY_REPLY_TEXT = "key_reply_text"
    private const val API_BASE = "https://api.orch.live"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION_RESPOND) return
    val interactionId = intent.getStringExtra(EXTRA_INTERACTION_ID)?.trim().orEmpty()
    val actionToken = intent.getStringExtra(EXTRA_ACTION_TOKEN)?.trim().orEmpty()
    if (interactionId.isEmpty() || actionToken.isEmpty()) return

    val kind = intent.getStringExtra(EXTRA_KIND)?.trim().orEmpty()
    val decision = intent.getStringExtra(EXTRA_DECISION)?.trim().orEmpty()
    val presetReply = intent.getStringExtra(EXTRA_REPLY_VALUE)?.trim().orEmpty()
    val remoteText = android.app.RemoteInput.getResultsFromIntent(intent)
      ?.getCharSequence(KEY_REPLY_TEXT)
      ?.toString()
      ?.trim()
      .orEmpty()
    val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, interactionId.hashCode())

    val pending = goAsync()
    CoroutineScope(Dispatchers.IO).launch {
      try {
        val payload = JSONObject().apply {
          put("actionToken", actionToken)
          if (kind == "question") {
            val answerText = remoteText.ifEmpty { presetReply }
            if (answerText.isNotEmpty()) {
              put("answer", answerText)
            } else {
              put("decision", decision.ifEmpty { "allow_once" })
            }
          } else {
            put("decision", decision.ifEmpty { "allow_once" })
          }
        }

        val url = URL("$API_BASE/v1/interactions/$interactionId/respond")
        val conn = (url.openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          connectTimeout = 10_000
          readTimeout = 15_000
          doOutput = true
          setRequestProperty("Content-Type", "application/json")
        }
        try {
          val bytes = payload.toString().toByteArray(Charsets.UTF_8)
          BufferedOutputStream(conn.outputStream).use { out ->
            out.write(bytes)
          }
          val status = conn.responseCode
          if (status in 200..299 || status == 409 || status == 404) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm?.cancel(notificationId)
          }
        } finally {
          conn.disconnect()
        }
      } catch (_: Throwable) {
        // Leave notification visible on transient network failure
      } finally {
        pending.finish()
      }
    }
  }
}

class UpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra(Intent.EXTRA_INTENT)
      }
      if (confirmIntent != null) {
        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          context.startActivity(confirmIntent)
        } catch (_: Throwable) {
        }
      }
    } else if (status == PackageInstaller.STATUS_SUCCESS) {
      OrchNativeEventBus.emitInstallStatus(true, null)
    } else {
      val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
      OrchNativeEventBus.emitInstallStatus(false, message ?: "Install failed ($status)")
    }
  }
}
