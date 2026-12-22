package com.orch.app.notifications

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import com.orch.app.OrchApplication
import com.orch.app.R
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.OrchNetwork.awaitResponse
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val interactionId = intent.getStringExtra(EXTRA_INTERACTION_ID)?.takeIf { it.isNotBlank() } ?: return
        val actionToken = intent.getStringExtra(EXTRA_ACTION_TOKEN)?.takeIf { it.isNotBlank() } ?: return
        val notificationTag = intent.getStringExtra(EXTRA_NOTIFICATION_TAG) ?: "int:$interactionId"
        val manager = context.getSystemService(NotificationManager::class.java)

        val payload = when (intent.action) {
            ACTION_DECISION -> {
                val decision = intent.getStringExtra(EXTRA_DECISION)?.takeIf { it.isNotBlank() } ?: return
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
                if (reply == null) {
                    postFailure(context, manager, notificationTag, "Reply cannot be empty.")
                    return
                }
                buildJsonObject {
                    put("answer", reply)
                    put("actionToken", actionToken)
                }
            }
            else -> return
        }

        if (!inFlight.add(interactionId)) return
        val pendingResult = goAsync()
        val appContext = context.applicationContext

        receiverScope.launch {
            try {
                withTimeout(BROADCAST_TIMEOUT_MS) {
                    val cleanBase = OrchConstants.DEFAULT_CLOUD_API_URL.trimEnd('/')
                    val encodedId = URLEncoder.encode(interactionId, "UTF-8").replace("+", "%20")
                    val body = payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
                    val req = Request.Builder()
                        .url("$cleanBase/v1/interactions/$encodedId/respond")
                        .post(body)
                        .build()
                    actionOkHttp.newCall(req).awaitResponse().use { resp ->
                        if (resp.isSuccessful || resp.code == 404 || resp.code == 409) {
                            manager?.cancel(notificationTag, OrchFirebaseMessagingService.NOTIF_ID_INTERACTION)
                            manager?.cancel("err:$notificationTag", OrchFirebaseMessagingService.NOTIF_ID_INTERACTION)
                        } else {
                            OrchSentry.captureMessage(
                                message = "Notification action failed with HTTP ${resp.code}",
                                area = "notifications",
                                action = "respond_action",
                                extras = mapOf("statusCode" to resp.code)
                            )
                            postFailure(appContext, manager, notificationTag, "Couldn't send response. Please open Orch to retry.")
                        }
                    }
                }
            } catch (t: Throwable) {
                OrchSentry.captureError(t, area = "notifications", action = "respond_action")
                postFailure(appContext, manager, notificationTag, "Couldn't send response. Check your connection and retry.")
            } finally {
                inFlight.remove(interactionId)
                pendingResult.finish()
            }
        }
    }

    private fun postFailure(
        context: Context,
        manager: NotificationManager?,
        notificationTag: String,
        message: String,
    ) {
        val builder = NotificationCompat.Builder(context, OrchApplication.CHANNEL_INTERACTIONS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ContextCompat.getColor(context, R.color.orch_accent))
            .setContentTitle("Orch · Action failed")
            .setContentText(message)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
        manager?.notify("err:$notificationTag", OrchFirebaseMessagingService.NOTIF_ID_INTERACTION, builder.build())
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

        private const val BROADCAST_TIMEOUT_MS = 8_500L
        private val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val inFlight: MutableSet<String> = ConcurrentHashMap.newKeySet()
        private val actionOkHttp by lazy {
            OrchNetwork.okHttp.newBuilder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(7, TimeUnit.SECONDS)
                .writeTimeout(5, TimeUnit.SECONDS)
                .callTimeout(8, TimeUnit.SECONDS)
                .build()
        }
    }
}
