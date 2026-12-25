package com.orch.app.notifications

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.text.style.TypefaceSpan
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.core.text.buildSpannedString
import androidx.core.text.inSpans
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.orch.app.MainActivity
import com.orch.app.OrchApplication
import com.orch.app.R
import com.orch.app.data.AuthManager
import io.sentry.Sentry
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.model.PushPlatform
import com.orch.app.protocol.model.PushRegisterRequest
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer

@Serializable
private data class ProgressStep(val title: String, val status: String)

class OrchFirebaseMessagingService : FirebaseMessagingService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Deprecated("Deprecated in FirebaseMessagingService")
    override fun onNewToken(token: String) {
        val auth = AuthManager.get(applicationContext)
        if (auth.user.value == null) return
        serviceScope.launch {
            runCatchingSuspend {
                withTimeout(10_000L) {
                    auth.api.registerPush(
                        PushRegisterRequest(
                            platform = PushPlatform.ANDROID_FCM,
                            fcmToken = token,
                            deviceLabel = Build.MODEL,
                        )
                    )
                }
            }.onFailure { err ->
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "notifications")
                    scope.setTag("orch.action", "register_new_token")
                }
            }
        }
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        val type = data["type"] ?: return
        val threadId = data["threadId"] ?: ""
        val interactionId = data["interactionId"] ?: ""
        val notificationManager = getSystemService(NotificationManager::class.java) ?: return

        if (type == "run_progress") {
            if (threadId.isBlank()) return
            val steps = data["stepsJson"]?.let { raw ->
                runCatching {
                    OrchJson.decodeFromString(ListSerializer(ProgressStep.serializer()), raw)
                }.onFailure { err ->
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "notifications")
                        scope.setTag("orch.action", "decode_progress")
                    }
                }.getOrNull()
            }.orEmpty()
            if (steps.isEmpty()) {
                notificationManager.cancel(progressTag(threadId), NOTIF_ID_PROGRESS)
            } else {
                notificationManager.notify(
                    progressTag(threadId),
                    NOTIF_ID_PROGRESS,
                    progressNotification(
                        threadId = threadId,
                        title = data["title"].orEmpty(),
                        workspaceLabel = data["workspaceLabel"].orEmpty(),
                        statusTitle = data["statusTitle"].orEmpty(),
                        steps = steps
                    )
                )
            }
            return
        }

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
            val encodedInteractionId = Uri.encode(interactionId)

            if (kind == "approval") {
                val title = data["title"] ?: "Orch · Command approval"
                val commandTruncated = data["commandTruncated"] == "true"
                val bodyText = if (commandTruncated) {
                    "${data["body"] ?: "Run command"}\nOpen Orch to review the full command."
                } else {
                    data["body"] ?: "Run command"
                }
                val command = buildSpannedString {
                    inSpans(TypefaceSpan("monospace")) { append(bodyText) }
                }
                val builder = NotificationCompat.Builder(this, OrchApplication.CHANNEL_INTERACTIONS)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setColor(accentColor)
                    .setContentTitle(title)
                    .setContentText(command)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(command))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, "interaction:$encodedInteractionId"))
                if (actionToken != null && !commandTruncated) {
                    builder
                        .addAction(
                            R.drawable.ic_notification,
                            "Allow once",
                            actionPendingIntent(
                                action = NotificationActionReceiver.ACTION_DECISION,
                                tag = tag,
                                threadId = threadId,
                                interactionId = interactionId,
                                uri = "orch://notif/interaction/$encodedInteractionId/decision/1",
                                actionToken = actionToken,
                                extraKey = NotificationActionReceiver.EXTRA_DECISION,
                                extraValue = "allow_once",
                                slot = 1,
                            )
                        )
                        .addAction(
                            R.drawable.ic_notification,
                            "Deny",
                            actionPendingIntent(
                                action = NotificationActionReceiver.ACTION_DECISION,
                                tag = tag,
                                threadId = threadId,
                                interactionId = interactionId,
                                uri = "orch://notif/interaction/$encodedInteractionId/decision/3",
                                actionToken = actionToken,
                                extraKey = NotificationActionReceiver.EXTRA_DECISION,
                                extraValue = "deny",
                                slot = 3,
                            )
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
                    runCatching {
                        OrchJson.decodeFromString(ListSerializer(String.serializer()), raw)
                    }.onFailure { err ->
                        Sentry.captureException(err) { scope ->
                            scope.setTag("orch.area", "notifications")
                            scope.setTag("orch.action", "decode_options")
                        }
                    }.getOrNull()
                }?.mapNotNull { it.trim().takeIf(String::isNotEmpty) } ?: emptyList()

                val builder = NotificationCompat.Builder(this, OrchApplication.CHANNEL_INTERACTIONS)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setColor(accentColor)
                    .setContentTitle(title)
                    .setContentText(question)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(question))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(openThreadIntent(threadId, "interaction:$encodedInteractionId"))

                if (actionToken != null && allowFreeText) {
                    val remoteInput = RemoteInput.Builder(NotificationActionReceiver.KEY_TEXT_REPLY)
                        .setLabel("Type your reply…")
                        .build()
                    val replyIntent = Intent(this, NotificationActionReceiver::class.java).apply {
                        action = NotificationActionReceiver.ACTION_REPLY
                        setData("orch://notif/interaction/$encodedInteractionId/reply".toUri())
                        putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
                        putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
                        putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_TAG, tag)
                        putExtra(NotificationActionReceiver.EXTRA_THREAD_ID, threadId)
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
                    val maxOptions = if (allowFreeText) 2 else 3
                    options.take(maxOptions).forEachIndexed { idx, opt ->
                        val slot = 5 + idx
                        builder.addAction(
                            R.drawable.ic_notification,
                            opt.take(28),
                            actionPendingIntent(
                                action = NotificationActionReceiver.ACTION_OPTION,
                                tag = tag,
                                threadId = threadId,
                                interactionId = interactionId,
                                uri = "orch://notif/interaction/$encodedInteractionId/option/$slot",
                                actionToken = actionToken,
                                extraKey = NotificationActionReceiver.EXTRA_ANSWER,
                                extraValue = opt,
                                slot = slot,
                            )
                        )
                    }
                }

                notificationManager.notify(tag, NOTIF_ID_INTERACTION, builder.build())
                return
            }
        }

        if (type == "run_finished") {
            val status = data["status"] ?: "completed"
            if (threadId.isNotBlank()) {
                notificationManager.cancel(progressTag(threadId), NOTIF_ID_PROGRESS)
            }
            if (status == "cancelled") return
            val title = data["title"] ?: if (status == "failed") "Orch · Run failed" else "Orch · Completed"
            val body = data["body"] ?: if (status == "failed") "Tap to view details" else "Task finished"
            val tag = if (threadId.isNotBlank()) "run:$threadId" else "run:${System.currentTimeMillis()}"
            val encodedTag = if (threadId.isNotBlank()) "run:${Uri.encode(threadId)}" else tag
            val builder = NotificationCompat.Builder(this, OrchApplication.CHANNEL_RUNS)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.orch_accent))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(openThreadIntent(threadId, encodedTag))
            notificationManager.notify(tag, NOTIF_ID_RUN, builder.build())
        }
    }

    private fun progressNotification(
        threadId: String,
        title: String,
        workspaceLabel: String,
        statusTitle: String,
        steps: List<ProgressStep>
    ): Notification {
        val accent = ContextCompat.getColor(this, R.color.orch_accent)
        val failure = ContextCompat.getColor(this, R.color.orch_error)
        val done = steps.count { it.status == STEP_COMPLETED }
        val failed = steps.count { it.status == STEP_FAILED }
        val headline = steps.firstOrNull { it.status == STEP_IN_PROGRESS }?.title
            ?: statusTitle.takeIf { it.isNotBlank() }
            ?: steps.last().title
        val progressText = if (failed > 0) {
            "$headline · $failed failed, $done of ${steps.size} done"
        } else {
            "$headline · $done of ${steps.size} done"
        }
        val style = NotificationCompat.ProgressStyle()
            .setStyledByProgress(true)
            .setProgressSegments(
                steps.map { step ->
                    NotificationCompat.ProgressStyle.Segment(1).setColor(if (step.status == STEP_FAILED) failure else accent)
                }
            )
            .setProgress(done)
        val builder = NotificationCompat.Builder(this, OrchApplication.CHANNEL_PROGRESS)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(accent)
            .setContentTitle(title.ifBlank { "Orch run" })
            .setContentText(progressText)
            .setSubText(workspaceLabel.takeIf { it.isNotBlank() })
            .setShortCriticalText("$done/${steps.size}")
            .setStyle(style)
            .setOngoing(true)
            .setRequestPromotedOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setTimeoutAfter(PROGRESS_TIMEOUT_MS)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openThreadIntent(threadId, "progress:${Uri.encode(threadId)}"))
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.BAKLAVA) {
            builder.setProgress(steps.size, done, false)
        }
        return builder.build()
    }

    private fun openThreadIntent(threadId: String, uniqueKey: String): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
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

    private fun actionPendingIntent(
        action: String,
        tag: String,
        threadId: String,
        interactionId: String,
        uri: String,
        actionToken: String,
        extraKey: String,
        extraValue: String,
        slot: Int,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java).apply {
            this.action = action
            setData(uri.toUri())
            putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
            putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
            putExtra(extraKey, extraValue)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_TAG, tag)
            putExtra(NotificationActionReceiver.EXTRA_THREAD_ID, threadId)
        }
        return PendingIntent.getBroadcast(
            this,
            slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun interactionTag(interactionId: String): String = "int:$interactionId"

    private fun progressTag(threadId: String): String = "progress:$threadId"

    companion object {
        const val EXTRA_THREAD_ID = "orch_thread_id"
        const val NOTIF_ID_INTERACTION = 1
        const val NOTIF_ID_RUN = 2
        const val NOTIF_ID_PROGRESS = 3
        private const val STEP_COMPLETED = "completed"
        private const val STEP_IN_PROGRESS = "in_progress"
        private const val STEP_FAILED = "failed"
        private const val PROGRESS_TIMEOUT_MS = 60 * 60 * 1000L
    }
}
