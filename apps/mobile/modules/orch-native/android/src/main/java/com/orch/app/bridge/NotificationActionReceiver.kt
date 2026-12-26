package com.orch.app.bridge

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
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
    private const val DEFAULT_API_BASE = "https://api.orch.live"

    private fun resolveApiBase(context: Context): String {
      val resId = context.resources.getIdentifier("orch_api_base_url", "string", context.packageName)
      val configured = if (resId != 0) context.getString(resId).trim().trimEnd('/') else ""
      return configured.ifEmpty { DEFAULT_API_BASE }
    }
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
    val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, "interaction:$interactionId".hashCode())
    val apiBase = resolveApiBase(context)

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

        val url = URL("$apiBase/v1/interactions/$interactionId/respond")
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
