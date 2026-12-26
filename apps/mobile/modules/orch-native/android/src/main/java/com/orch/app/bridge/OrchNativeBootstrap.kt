package com.orch.app.bridge

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions

object OrchNativeBootstrap {
  const val CHANNEL_INTERACTIONS = "orch_interactions"
  const val CHANNEL_RUNS = "orch_runs"
  const val CHANNEL_PROGRESS = "orch_progress"
  const val EXTRA_THREAD_ID = "orch_thread_id"

  @Volatile
  private var initialized = false

  fun init(
    application: Application,
    apiKey: String,
    projectId: String,
    appId: String,
    senderId: String,
  ) {
    if (initialized) return
    initialized = true
    initFirebase(application, apiKey, projectId, appId, senderId)
    createNotificationChannels(application)
  }

  private fun initFirebase(
    application: Application,
    apiKey: String,
    projectId: String,
    appId: String,
    senderId: String,
  ) {
    if (FirebaseApp.getApps(application).isNotEmpty()) return
    if (apiKey.isBlank() || projectId.isBlank() || appId.isBlank()) return
    val builder = FirebaseOptions.Builder()
      .setApiKey(apiKey)
      .setProjectId(projectId)
      .setApplicationId(appId)
    if (senderId.isNotBlank()) {
      builder.setGcmSenderId(senderId)
    }
    FirebaseApp.initializeApp(application, builder.build())
  }

  fun createNotificationChannels(context: Context) {
    val nm = context.getSystemService(NotificationManager::class.java) ?: return
    val channels = listOf(
      NotificationChannel(
        CHANNEL_INTERACTIONS,
        "Approvals and questions",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Requests that need your approval or reply before a run continues"
      },
      NotificationChannel(
        CHANNEL_RUNS,
        "Run completions",
        NotificationManager.IMPORTANCE_DEFAULT,
      ).apply {
        description = "Alerts when a run finishes or needs attention"
      },
      NotificationChannel(
        CHANNEL_PROGRESS,
        "Live progress",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = "Ongoing progress notifications for running tasks"
        setShowBadge(false)
      },
    )
    nm.createNotificationChannels(channels)
  }

  fun resolveAppDrawable(context: Context, name: String): Int {
    val resId = context.resources.getIdentifier(name, "drawable", context.packageName)
    return if (resId != 0) resId else android.R.drawable.stat_notify_more
  }

  fun resolveAccentColor(context: Context): Int {
    val resId = context.resources.getIdentifier("orch_accent", "color", context.packageName)
    return if (resId != 0) context.getColor(resId) else 0xFFFC461A.toInt()
  }

  fun canPostPromoted(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < 36) return false
    val nm = context.getSystemService(NotificationManager::class.java) ?: return false
    return try {
      nm.canPostPromotedNotifications()
    } catch (_: Throwable) {
      false
    }
  }
}
