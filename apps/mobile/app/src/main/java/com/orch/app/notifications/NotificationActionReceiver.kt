package com.orch.app.notifications

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import com.orch.app.MainActivity
import com.orch.app.OrchApplication
import com.orch.app.R
import com.orch.app.data.httpStatus
import com.orch.app.data.runCoreCatching
import com.orch.app.data.unauthedMobileClient
import io.sentry.Sentry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import uniffi.orch_protocol.ApprovalDecision
import java.util.concurrent.ConcurrentHashMap

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val interactionId = intent.getStringExtra(EXTRA_INTERACTION_ID)?.takeIf { it.isNotBlank() } ?: return
        val actionToken = intent.getStringExtra(EXTRA_ACTION_TOKEN)?.takeIf { it.isNotBlank() } ?: return
        val notificationTag = intent.getStringExtra(EXTRA_NOTIFICATION_TAG) ?: "int:$interactionId"
        val threadId = intent.getStringExtra(EXTRA_THREAD_ID).orEmpty()
        val manager = context.getSystemService(NotificationManager::class.java)

        var decision: ApprovalDecision? = null
        var answer: String? = null
        when (intent.action) {
            ACTION_DECISION -> {
                decision = when (intent.getStringExtra(EXTRA_DECISION)?.trim()?.lowercase()) {
                    "allow_once" -> ApprovalDecision.ALLOW_ONCE
                    "always_allow_command" -> ApprovalDecision.ALWAYS_ALLOW_COMMAND
                    "always_allow_workspace" -> ApprovalDecision.ALWAYS_ALLOW_WORKSPACE
                    "deny" -> ApprovalDecision.DENY
                    else -> return
                }
            }
            ACTION_OPTION -> {
                answer = intent.getStringExtra(EXTRA_ANSWER)?.trim()?.takeIf { it.isNotEmpty() } ?: return
            }
            ACTION_REPLY -> {
                val reply = RemoteInput.getResultsFromIntent(intent)
                    ?.getCharSequence(KEY_TEXT_REPLY)
                    ?.toString()
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                if (reply == null) {
                    postFailure(context, manager, notificationTag, threadId, "Reply cannot be empty.")
                    return
                }
                answer = reply
            }
            else -> return
        }

        if (!inFlight.add(interactionId)) return
        val pendingResult = goAsync()
        val appContext = context.applicationContext

        receiverScope.launch {
            try {
                withTimeout(BROADCAST_TIMEOUT_MS) {
                    runCoreCatching {
                        unauthedMobileClient.respondInteraction(
                            interactionId = interactionId,
                            decision = decision,
                            answer = answer,
                            actionToken = actionToken
                        )
                    }.onSuccess {
                        manager?.cancel(notificationTag, OrchFirebaseMessagingService.NOTIF_ID_INTERACTION)
                    }.onFailure { err ->
                        val status = err.httpStatus()
                        if (status == 404 || status == 409) {
                            manager?.cancel(notificationTag, OrchFirebaseMessagingService.NOTIF_ID_INTERACTION)
                        } else {
                            Sentry.captureException(err) { scope ->
                                scope.setTag("orch.area", "notifications")
                                scope.setTag("orch.action", "respond_action")
                            }
                            postFailure(appContext, manager, notificationTag, threadId, "Couldn't send response. Tap to open Orch.")
                        }
                    }
                }
            } catch (t: Throwable) {
                Sentry.captureException(t) { scope ->
                    scope.setTag("orch.area", "notifications")
                    scope.setTag("orch.action", "respond_action")
                }
                postFailure(appContext, manager, notificationTag, threadId, "Couldn't send response. Tap to open Orch.")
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
        threadId: String,
        message: String,
    ) {
        val openIntent = Intent(context, MainActivity::class.java).apply {
            setData("orch://notif/open/err:$notificationTag".toUri())
            if (threadId.isNotBlank()) {
                putExtra(OrchFirebaseMessagingService.EXTRA_THREAD_ID, threadId)
            }
        }
        val contentIntent = PendingIntent.getActivity(
            context,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val builder = NotificationCompat.Builder(context, OrchApplication.CHANNEL_INTERACTIONS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ContextCompat.getColor(context, R.color.orch_accent))
            .setContentTitle("Orch · Action failed")
            .setContentText(message)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)
        manager?.notify(notificationTag, OrchFirebaseMessagingService.NOTIF_ID_INTERACTION, builder.build())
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
        const val EXTRA_THREAD_ID = "thread_id"
        const val KEY_TEXT_REPLY = "key_text_reply"

        private const val BROADCAST_TIMEOUT_MS = 8_500L
        private val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val inFlight: MutableSet<String> = ConcurrentHashMap.newKeySet()
    }
}
