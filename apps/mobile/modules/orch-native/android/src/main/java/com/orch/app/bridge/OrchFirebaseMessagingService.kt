package com.orch.app.bridge

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONArray

class OrchFirebaseMessagingService : FirebaseMessagingService() {

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    OrchNativeEventBus.emitFcmToken(token)
  }

  override fun onMessageReceived(message: RemoteMessage) {
    super.onMessageReceived(message)
    val data = message.data
    if (data.isEmpty()) return
    OrchNativeBootstrap.createNotificationChannels(this)

    when (data["type"]) {
      "run_progress" -> handleRunProgress(data)
      "interaction_required" -> handleInteractionRequired(data)
      "interaction_resolved" -> handleInteractionResolved(data)
      "run_finished" -> handleRunFinished(data)
    }
  }

  private fun buildOpenThreadIntent(threadId: String, requestCode: Int): PendingIntent {
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      if (threadId.isNotEmpty()) {
        putExtra(OrchNativeBootstrap.EXTRA_THREAD_ID, threadId)
      }
    } ?: Intent().apply {
      setPackage(packageName)
    }
    return PendingIntent.getActivity(
      this,
      requestCode,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun handleRunProgress(data: Map<String, String>) {
    val runId = data["runId"].orEmpty()
    val threadId = data["threadId"].orEmpty()
    if (runId.isEmpty()) return

    val title = data["title"]?.takeIf { it.isNotBlank() } ?: "Running task"
    val text = data["text"]?.takeIf { it.isNotBlank() } ?: data["phase"].orEmpty()
    val progress = data["progress"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
    val max = data["max"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
    val notifId = "progress:$runId".hashCode()
    val smallIcon = OrchNativeBootstrap.resolveAppDrawable(this, "ic_notification")
    val accentColor = OrchNativeBootstrap.resolveAccentColor(this)
    val contentIntent = buildOpenThreadIntent(threadId, notifId)

    val builder = NotificationCompat.Builder(this, OrchNativeBootstrap.CHANNEL_PROGRESS)
      .setSmallIcon(smallIcon)
      .setColor(accentColor)
      .setContentTitle(title)
      .setContentText(text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setTimeoutAfter(20 * 60_000L)
      .setContentIntent(contentIntent)

    if (Build.VERSION.SDK_INT >= 36 && OrchNativeBootstrap.canPostPromoted(this)) {
      builder.setRequestPromotedOngoing(true)
    }

    if (max > 0) {
      builder.setProgress(max, progress.coerceAtMost(max), false)
    } else {
      builder.setProgress(0, 0, true)
    }

    val nm = getSystemService(NotificationManager::class.java) ?: return
    nm.notify(notifId, builder.build())
  }

  private fun handleInteractionRequired(data: Map<String, String>) {
    val interactionId = data["interactionId"].orEmpty()
    if (interactionId.isEmpty()) return
    val threadId = data["threadId"].orEmpty()
    val kind = data["kind"] ?: "approval"
    val title = data["title"]?.takeIf { it.isNotBlank() }
      ?: if (kind == "question") "Input requested" else "Approval required"
    val prompt = data["prompt"].orEmpty()
    val actionToken = data["actionToken"].orEmpty()
    val notifId = "interaction:$interactionId".hashCode()

    val smallIcon = OrchNativeBootstrap.resolveAppDrawable(this, "ic_notification")
    val accentColor = OrchNativeBootstrap.resolveAccentColor(this)
    val contentIntent = buildOpenThreadIntent(threadId, notifId)

    val builder = NotificationCompat.Builder(this, OrchNativeBootstrap.CHANNEL_INTERACTIONS)
      .setSmallIcon(smallIcon)
      .setColor(accentColor)
      .setContentTitle(title)
      .setContentText(prompt)
      .setStyle(NotificationCompat.BigTextStyle().bigText(prompt))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(contentIntent)

    if (actionToken.isNotEmpty()) {
      if (kind == "approval") {
        builder.addAction(
          0,
          "Allow once",
          buildActionPendingIntent(
            notifId,
            1,
            interactionId,
            actionToken,
            kind,
            "allow_once",
            null,
          ),
        )
        builder.addAction(
          0,
          "Deny",
          buildActionPendingIntent(
            notifId,
            2,
            interactionId,
            actionToken,
            kind,
            "deny",
            null,
          ),
        )
      } else {
        val remoteInput = RemoteInput.Builder(NotificationActionReceiver.KEY_REPLY_TEXT)
          .setLabel("Reply")
          .build()
        val replyAction = NotificationCompat.Action.Builder(
          0,
          "Reply",
          buildMutableReplyPendingIntent(notifId, interactionId, actionToken, kind),
        ).addRemoteInput(remoteInput).build()
        builder.addAction(replyAction)

        val optionsRaw = data["optionsJson"].orEmpty()
        if (optionsRaw.isNotEmpty()) {
          try {
            val arr = JSONArray(optionsRaw)
            val count = minOf(arr.length(), 2)
            for (i in 0 until count) {
              val item = arr.optJSONObject(i) ?: continue
              val optLabel = item.optString("label").trim()
              val optValue = item.optString("value").trim().ifEmpty { optLabel }
              if (optLabel.isNotEmpty()) {
                builder.addAction(
                  0,
                  optLabel,
                  buildActionPendingIntent(
                    notifId,
                    10 + i,
                    interactionId,
                    actionToken,
                    kind,
                    "submit",
                    optValue,
                  ),
                )
              }
            }
          } catch (_: Throwable) {
          }
        }
      }
    }

    val nm = getSystemService(NotificationManager::class.java) ?: return
    nm.notify(notifId, builder.build())
  }

  private fun handleInteractionResolved(data: Map<String, String>) {
    val interactionId = data["interactionId"].orEmpty()
    if (interactionId.isEmpty()) return
    val nm = getSystemService(NotificationManager::class.java) ?: return
    nm.cancel("interaction:$interactionId".hashCode())
  }

  private fun handleRunFinished(data: Map<String, String>) {
    val runId = data["runId"].orEmpty()
    val threadId = data["threadId"].orEmpty()
    val nm = getSystemService(NotificationManager::class.java) ?: return
    if (runId.isNotEmpty()) {
      nm.cancel("progress:$runId".hashCode())
    }

    val title = data["title"]?.takeIf { it.isNotBlank() } ?: "Run finished"
    val body = data["body"]?.takeIf { it.isNotBlank() } ?: data["summary"].orEmpty()
    val notifId = "finished:${runId.ifEmpty { threadId }}".hashCode()
    val smallIcon = OrchNativeBootstrap.resolveAppDrawable(this, "ic_notification")
    val accentColor = OrchNativeBootstrap.resolveAccentColor(this)

    val notification = NotificationCompat.Builder(this, OrchNativeBootstrap.CHANNEL_RUNS)
      .setSmallIcon(smallIcon)
      .setColor(accentColor)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setContentIntent(buildOpenThreadIntent(threadId, notifId))
      .build()

    nm.notify(notifId, notification)
  }

  private fun buildActionPendingIntent(
    notifId: Int,
    salt: Int,
    interactionId: String,
    actionToken: String,
    kind: String,
    decision: String,
    replyValue: String?,
  ): PendingIntent {
    val intent = Intent(this, NotificationActionReceiver::class.java).apply {
      action = NotificationActionReceiver.ACTION_RESPOND
      putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
      putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
      putExtra(NotificationActionReceiver.EXTRA_KIND, kind)
      putExtra(NotificationActionReceiver.EXTRA_DECISION, decision)
      putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
      if (!replyValue.isNullOrEmpty()) {
        putExtra(NotificationActionReceiver.EXTRA_REPLY_VALUE, replyValue)
      }
    }
    return PendingIntent.getBroadcast(
      this,
      ("$interactionId:$decision:$salt").hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun buildMutableReplyPendingIntent(
    notifId: Int,
    interactionId: String,
    actionToken: String,
    kind: String,
  ): PendingIntent {
    val intent = Intent(this, NotificationActionReceiver::class.java).apply {
      action = NotificationActionReceiver.ACTION_RESPOND
      putExtra(NotificationActionReceiver.EXTRA_INTERACTION_ID, interactionId)
      putExtra(NotificationActionReceiver.EXTRA_ACTION_TOKEN, actionToken)
      putExtra(NotificationActionReceiver.EXTRA_KIND, kind)
      putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
    return PendingIntent.getBroadcast(this, ("reply:$interactionId").hashCode(), intent, flags)
  }
}

object OrchNativeEventBus {
  private var pendingThreadId: String? = null
  private var pendingFcmToken: String? = null
  private var pendingInstallStatus: Pair<Boolean, String?>? = null

  @Volatile
  private var openThreadHandler: ((String) -> Unit)? = null

  @Volatile
  private var fcmTokenHandler: ((String) -> Unit)? = null

  @Volatile
  private var installStatusHandler: ((Boolean, String?) -> Unit)? = null

  @Synchronized
  fun bind(
    onOpenThread: (String) -> Unit,
    onFcmToken: (String) -> Unit,
    onInstallStatus: (Boolean, String?) -> Unit,
  ) {
    openThreadHandler = onOpenThread
    fcmTokenHandler = onFcmToken
    installStatusHandler = onInstallStatus

    pendingThreadId?.let {
      pendingThreadId = null
      onOpenThread(it)
    }
    pendingFcmToken?.let {
      pendingFcmToken = null
      onFcmToken(it)
    }
    pendingInstallStatus?.let { (success, error) ->
      pendingInstallStatus = null
      onInstallStatus(success, error)
    }
  }

  @Synchronized
  fun unbind() {
    openThreadHandler = null
    fcmTokenHandler = null
    installStatusHandler = null
  }

  @Synchronized
  fun emitOpenThread(threadId: String) {
    if (threadId.isEmpty()) return
    val handler = openThreadHandler
    if (handler != null) {
      handler(threadId)
    } else {
      pendingThreadId = threadId
    }
  }

  @Synchronized
  fun emitFcmToken(token: String) {
    if (token.isEmpty()) return
    val handler = fcmTokenHandler
    if (handler != null) {
      handler(token)
    } else {
      pendingFcmToken = token
    }
  }

  @Synchronized
  fun emitInstallStatus(success: Boolean, error: String?) {
    val handler = installStatusHandler
    if (handler != null) {
      handler(success, error)
    } else {
      pendingInstallStatus = success to error
    }
  }
}
