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

  fun init(application: Application) {
    if (initialized) return
    initialized = true
    initFirebase(application)
    createNotificationChannels(application)
  }

  private fun readBuildConfigString(application: Application, fieldName: String): String {
    return try {
      val cls = Class.forName("${application.packageName}.BuildConfig")
      val field = cls.getField(fieldName)
      (field.get(null) as? String)?.trim().orEmpty()
    } catch (_: Throwable) {
      ""
    }
  }

  private fun initFirebase(application: Application) {
    if (FirebaseApp.getApps(application).isNotEmpty()) return
    val apiKey = readBuildConfigString(application, "FIREBASE_API_KEY")
    val projectId = readBuildConfigString(application, "FIREBASE_PROJECT_ID")
    val appId = readBuildConfigString(application, "FIREBASE_APP_ID")
    val senderId = readBuildConfigString(application, "FIREBASE_MESSAGING_SENDER_ID")
    if (apiKey.isEmpty() || projectId.isEmpty() || appId.isEmpty()) return

    val builder = FirebaseOptions.Builder()
      .setApiKey(apiKey)
      .setProjectId(projectId)
      .setApplicationId(appId)
    if (senderId.isNotEmpty()) {
      builder.setGcmSenderId(senderId)
    }
    try {
      FirebaseApp.initializeApp(application, builder.build())
    } catch (_: Throwable) {
      // Already initialized by google-services.json if present
    }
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
