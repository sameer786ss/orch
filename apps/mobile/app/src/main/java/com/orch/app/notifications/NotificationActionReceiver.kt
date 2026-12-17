package com.orch.app.notifications

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import com.orch.app.BuildConfig
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.apiError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val interactionId = intent.getStringExtra(EXTRA_INTERACTION_ID)?.takeIf { it.isNotBlank() } ?: return
        val actionToken = intent.getStringExtra(EXTRA_ACTION_TOKEN)?.takeIf { it.isNotBlank() } ?: return
        val notificationTag = intent.getStringExtra(EXTRA_NOTIFICATION_TAG) ?: "int:$interactionId"

        val payload = when (intent.action) {
            ACTION_DECISION -> {
                val decision = intent.getStringExtra(EXTRA_DECISION) ?: return
                buildJsonObject {
                    put("decision", decision)
                    put("actionToken", actionToken)
                }
            }
            ACTION_OPTION -> {
                val answer = intent.getStringExtra(EXTRA_ANSWER)?.trim()?.takeIf { it.isNotEmpty() } ?: return
                buildJsonObject {
                    put("answer", answer)
                    put("actionToken", actionToken)
                }
            }
            ACTION_REPLY -> {
                val reply = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(KEY_TEXT_REPLY)
                    ?.toString()
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: return
                buildJsonObject {
                    put("answer", reply)
                    put("actionToken", actionToken)
                }
            }
            else -> return
        }

        val pendingResult = goAsync()
        val manager = context.getSystemService(NotificationManager::class.java)

        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val cleanBase = BuildConfig.CLOUD_API_URL.trimEnd('/')
                val encodedId = URLEncoder.encode(interactionId, "UTF-8").replace("+", "%20")
                val body = payload.toString().toRequestBody("application/json".toMediaType())
                val req = Request.Builder()
                    .url("$cleanBase/v1/interactions/$encodedId/respond")
                    .post(body)
                    .build()
                OrchNetwork.okHttp.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful || resp.code == 404 || resp.code == 409) {
                        manager?.cancel(notificationTag, OrchFirebaseMessagingService.NOTIF_ID_INTERACTION)
                    } else {
                        throw apiError(resp.code, "HTTP ${resp.code}")
                    }
                }
            } catch (t: Throwable) {
                OrchSentry.captureError(t, area = "notifications", action = "respond_action")
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val ACTION_DECISION = "com.orch.app.notifications.ACTION_DECISION"
        const val ACTION_OPTION = "com.orch.app.notifications.ACTION_OPTION"
        const val ACTION_REPLY = "com.orch.app.notifications.ACTION_REPLY"
        const val EXTRA_INTERACTION_ID = "interaction_id"
        const val EXTRA_ACTION_TOKEN = "action_token"
        const val EXTRA_DECISION = "decision"
        const val EXTRA_ANSWER = "answer"
        const val EXTRA_NOTIFICATION_TAG = "notification_tag"
        const val KEY_TEXT_REPLY = "key_text_reply"
    }
}
