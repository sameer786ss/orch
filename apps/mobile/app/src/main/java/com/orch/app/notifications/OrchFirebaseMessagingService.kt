package com.orch.app.notifications

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.orch.app.BuildConfig
import com.orch.app.MainActivity
import com.orch.app.R
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchRemoteApi
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.model.PushPlatform
import com.orch.app.protocol.model.PushRegisterRequest
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer

class OrchFirebaseMessagingService : FirebaseMessagingService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        val auth = AuthManager.get(applicationContext)
        if (auth.user.value == null) return
        serviceScope.launch {
            val api = OrchRemoteApi(
                http = OrchNetwork.authenticatedKtor(
                    baseUrl = BuildConfig.CLOUD_API_URL,
                    tokenLoader = { forceRefresh -> auth.getValidToken(forceRefresh) },
                )
            )
            runCatchingSuspend {
                api.registerPush(
                    PushRegisterRequest(
                        platform = PushPlatform.ANDROID_FCM,
                        fcmToken = token,
                        deviceLabel = Build.MODEL,
                    )
                )
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        val type = data["type"] ?: return
        val threadId = data["threadId"] ?: ""
        val interactionId = data["interactionId"] ?: ""
        val notificationManager = getSystemService(NotificationManager::class.java) ?: return

        if (type == "interaction_resolved") {
            if (interactionId.isNotBlank()) {
                notificationManager.cancel(notificationIdFor(interactionId))
            }
            return
        }

        if (type == "interaction_required" && interactionId.isNotBlank()) {
            val kind = data["kind"] ?: return
            val actionToken = data["actionToken"] ?: ""
            val notifId = notificationIdFor(interactionId)

            val largeIcon = loadBrandLargeIcon()
            val accentColor = ContextCompat.getColor(this, R.color.orch_accent)

            if (kind == "approval") {
                val title = data["title"] ?: "Orch · Command approval"
                val command = data["body"] ?: "Run command"
                val builder = NotificationCompat.Builder(this, "orch_interactions")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setColor(accentColor)
                    .setLargeIcon(largeIcon)
                    .setContentTitle(title)
                    .setContentText(command)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(command))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, notifId))
                    .addAction(
                        R.drawable.ic_notification,
                        "Allow once",
                        decisionPendingIntent(notifId, interactionId, actionToken, "allow_once", 1)
                    )
                    .addAction(
                        R.drawable.ic_notification,
                        "Always allow",
                        decisionPendingIntent(notifId, interactionId, actionToken, "always_allow_command", 2)
                    )
                    .addAction(
                        R.drawable.ic_notification,
                        "Deny",
                        decisionPendingIntent(notifId, interactionId, actionToken, "deny", 3)
                    )
                notificationManager.notify(notifId, builder.build())
                return
            }

            if (kind == "question") {
                val title = data["title"] ?: "Orch · Question"
                val question = data["body"] ?: "Input needed"
                val allowFreeText = data["allowFreeText"] != "false"
                val options = data["optionsJson"]?.let { raw ->
                    runCatching { OrchJson.decodeFromString(ListSerializer(String.serializer()), raw) }.getOrNull()
                } ?: emptyList()

                val builder = NotificationCompat.Builder(this, "orch_interactions")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setColor(accentColor)
                    .setLargeIcon(largeIcon)
                    .setContentTitle(title)
                    .setContentText(question)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(question))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, notifId))

                if (allowFreeText) {
                    val remoteInput = RemoteInput.Builder(NotificationActionReceiver.KEY_TEXT_REPLY)
                        .setLabel("Type your reply…")
                        .build()
                    val replyIntent = Intent(this, NotificationActionReceiver::class.java).apply {
                        action = NotificationActionReceiver.ACTION_REPLY
                        putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
                        putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
                        putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
                    }
                    val replyPendingIntent = PendingIntent.getBroadcast(
                        this,
                        notifId * 10 + 4,
                        replyIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                    )
                    builder.addAction(
                        NotificationCompat.Action.Builder(
                            R.drawable.ic_notification,
                            "Reply",
                            replyPendingIntent
                        ).addRemoteInput(remoteInput).build()
                    )
                }

                options.take(2).forEachIndexed { idx, opt ->
                    builder.addAction(
                        R.drawable.ic_notification,
                        opt.take(28),
                        optionPendingIntent(notifId, interactionId, actionToken, opt, 5 + idx)
                    )
                }

                notificationManager.notify(notifId, builder.build())
                return
            }
        }

        if (type == "run_finished") {
            val status = data["status"] ?: "completed"
            val title = data["title"] ?: if (status == "failed") "Orch · Run failed" else "Orch · Completed"
            val body = data["body"] ?: if (status == "failed") "Tap to view details" else "Task finished"
            val notifId = if (threadId.isNotBlank()) threadId.hashCode() and 0x7fffffff else (System.currentTimeMillis().toInt() and 0x7fffffff)
            val builder = NotificationCompat.Builder(this, "orch_runs")
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.orch_accent))
                .setLargeIcon(loadBrandLargeIcon())
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(openThreadIntent(threadId, notifId))
            notificationManager.notify(notifId, builder.build())
        }
    }

    private fun loadBrandLargeIcon(): Bitmap? =
        BitmapFactory.decodeResource(resources, R.drawable.ic_orch_logo)

    private fun openThreadIntent(threadId: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (threadId.isNotBlank()) {
                putExtra(EXTRA_THREAD_ID, threadId)
            }
        }
        return PendingIntent.getActivity(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun decisionPendingIntent(
        notifId: Int,
        interactionId: String,
        actionToken: String,
        decision: String,
        slot: Int,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_DECISION
            putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
            putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
            putExtra(NotificationActionReceiver.EXTRA_DECISION, decision)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
        }
        return PendingIntent.getBroadcast(
            this,
            notifId * 10 + slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun optionPendingIntent(
        notifId: Int,
        interactionId: String,
        actionToken: String,
        answer: String,
        slot: Int,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_OPTION
            putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
            putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
            putExtra(NotificationActionReceiver.EXTRA_ANSWER, answer)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
        }
        return PendingIntent.getBroadcast(
            this,
            notifId * 10 + slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun notificationIdFor(interactionId: String): Int =
        interactionId.hashCode() and 0x7fffffff

    companion object {
        const val EXTRA_THREAD_ID = "orch_thread_id"
    }
}
