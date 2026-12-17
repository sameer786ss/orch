package com.orch.app.notifications

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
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
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.model.PushPlatform
import com.orch.app.protocol.model.PushRegisterRequest
import com.orch.app.protocol.runCatchingSuspend
import androidx.core.net.toUri
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer

class OrchFirebaseMessagingService : FirebaseMessagingService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onNewToken(token: String) {
        val auth = AuthManager.get(applicationContext)
        if (auth.user.value == null) return
        serviceScope.launch {
            val http = OrchNetwork.authenticatedKtor(
                baseUrl = BuildConfig.CLOUD_API_URL,
                tokenLoader = { forceRefresh -> auth.getValidToken(forceRefresh) },
                withStreaming = false,
            )
            try {
                val api = OrchRemoteApi(http = http)
                runCatchingSuspend {
                    api.registerPush(
                        PushRegisterRequest(
                            platform = PushPlatform.ANDROID_FCM,
                            fcmToken = token,
                            deviceLabel = Build.MODEL,
                        )
                    )
                }.onFailure { err ->
                    OrchSentry.captureError(err, area = "notifications", action = "register_new_token")
                }
            } finally {
                http.close()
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
                notificationManager.cancel(interactionTag(interactionId), NOTIF_ID_INTERACTION)
            }
            return
        }

        if (type == "interaction_required" && interactionId.isNotBlank()) {
            val kind = data["kind"] ?: return
            val actionToken = data["actionToken"]?.takeIf { it.isNotBlank() }
            val tag = interactionTag(interactionId)
            val accentColor = ContextCompat.getColor(this, R.color.orch_accent)

            if (kind == "approval") {
                val title = data["title"] ?: "Orch · Command approval"
                val command = data["body"] ?: "Run command"
                val builder = NotificationCompat.Builder(this, "orch_interactions")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setColor(accentColor)
                    .setContentTitle(title)
                    .setContentText(command)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(command))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, "interaction:$interactionId"))
                if (actionToken != null) {
                    builder
                        .addAction(
                            R.drawable.ic_notification,
                            "Allow once",
                            decisionPendingIntent(tag, interactionId, actionToken, "allow_once", 1)
                        )
                        .addAction(
                            R.drawable.ic_notification,
                            "Always allow",
                            decisionPendingIntent(tag, interactionId, actionToken, "always_allow_command", 2)
                        )
                        .addAction(
                            R.drawable.ic_notification,
                            "Deny",
                            decisionPendingIntent(tag, interactionId, actionToken, "deny", 3)
                        )
                }
                notificationManager.notify(tag, NOTIF_ID_INTERACTION, builder.build())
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
                    .setContentTitle(title)
                    .setContentText(question)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(question))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, "interaction:$interactionId"))

                if (actionToken != null && allowFreeText) {
                    val remoteInput = RemoteInput.Builder(NotificationActionReceiver.KEY_TEXT_REPLY)
                        .setLabel("Type your reply…")
                        .build()
                    val replyIntent = Intent(this, NotificationActionReceiver::class.java).apply {
                        action = NotificationActionReceiver.ACTION_REPLY
                        setData("orch://notif/interaction/$interactionId/reply".toUri())
                        putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
                        putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
                        putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_TAG, tag)
                    }
                    val replyPendingIntent = PendingIntent.getBroadcast(
                        this,
                        4,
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

                if (actionToken != null) {
                    options.take(2).forEachIndexed { idx, opt ->
                        builder.addAction(
                            R.drawable.ic_notification,
                            opt.take(28),
                            optionPendingIntent(tag, interactionId, actionToken, opt, 5 + idx)
                        )
                    }
                }

                notificationManager.notify(tag, NOTIF_ID_INTERACTION, builder.build())
                return
            }
        }

        if (type == "run_finished") {
            val status = data["status"] ?: "completed"
            val title = data["title"] ?: if (status == "failed") "Orch · Run failed" else "Orch · Completed"
            val body = data["body"] ?: if (status == "failed") "Tap to view details" else "Task finished"
            val tag = if (threadId.isNotBlank()) "run:$threadId" else "run:${System.currentTimeMillis()}"
            val builder = NotificationCompat.Builder(this, "orch_runs")
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.orch_accent))
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(openThreadIntent(threadId, tag))
            notificationManager.notify(tag, NOTIF_ID_RUN, builder.build())
        }
    }

    private fun openThreadIntent(threadId: String, uniqueKey: String): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            setData("orch://notif/open/$uniqueKey".toUri())
            if (threadId.isNotBlank()) {
                putExtra(EXTRA_THREAD_ID, threadId)
            }
        }
        return PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun decisionPendingIntent(
        tag: String,
        interactionId: String,
        actionToken: String,
        decision: String,
        slot: Int,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_DECISION
            setData("orch://notif/interaction/$interactionId/decision/$slot".toUri())
            putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
            putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
            putExtra(NotificationActionReceiver.EXTRA_DECISION, decision)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_TAG, tag)
        }
        return PendingIntent.getBroadcast(
            this,
            slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun optionPendingIntent(
        tag: String,
        interactionId: String,
        actionToken: String,
        answer: String,
        slot: Int,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java).apply {
            action = NotificationActionReceiver.ACTION_OPTION
            setData("orch://notif/interaction/$interactionId/option/$slot".toUri())
            putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
            putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
            putExtra(NotificationActionReceiver.EXTRA_ANSWER, answer)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_TAG, tag)
        }
        return PendingIntent.getBroadcast(
            this,
            slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun interactionTag(interactionId: String): String = "int:$interactionId"

    companion object {
        const val EXTRA_THREAD_ID = "orch_thread_id"
        const val NOTIF_ID_INTERACTION = 1
        const val NOTIF_ID_RUN = 2
    }
}
