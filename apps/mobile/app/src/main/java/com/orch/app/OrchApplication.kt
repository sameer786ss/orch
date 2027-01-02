package com.orch.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.gif.AnimatedImageDecoder
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.svg.SvgDecoder
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.orch.app.data.errorCode
import com.orch.app.data.httpStatus
import com.orch.app.data.sharedOkHttp
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid
import kotlinx.coroutines.CancellationException
import com.orch.app.model.ClientException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class OrchApplication : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        ensureFirebaseApp(this)
        ensureNotificationChannels()
        if (!BuildConfig.DEBUG) {
            SentryAndroid.init(this) { options ->
                options.dsn = BuildConfig.SENTRY_DSN
                options.release = "${BuildConfig.APPLICATION_ID}@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
                options.environment = "production"
                options.isEnableAutoSessionTracking = true
                options.isAnrEnabled = true
                options.isEnableNdk = false
                options.isTombstoneEnabled = true
                options.isAttachStacktrace = true
                options.maxBreadcrumbs = 100
                options.beforeSend = SentryOptions.BeforeSendCallback { event, _ ->
                    val throwable = event.throwable
                    if (throwable != null && generateSequence(throwable) { it.cause }.any {
                            it is CancellationException ||
                                it is ClientException.Cancelled ||
                                it is UnknownHostException ||
                                it is SocketTimeoutException ||
                                it is ConnectException
                        }
                    ) {
                        return@BeforeSendCallback null
                    }
                    val status = throwable?.httpStatus()
                    if (status != null) {
                        if (status in 400..499) {
                            return@BeforeSendCallback null
                        }
                        throwable.errorCode()?.let { event.setTag("orch.error_code", it) }
                        if (status > 0) {
                            event.setTag("http.status_code", status.toString())
                        }
                    }
                    event
                }
            }
        }
    }

    private fun ensureNotificationChannels() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val interactions = NotificationChannel(
            CHANNEL_INTERACTIONS,
            "Approvals & Questions",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Command approvals and agent questions requiring your input"
            enableVibration(true)
        }
        val runs = NotificationChannel(
            CHANNEL_RUNS,
            "Task Updates",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Completed and failed background tasks"
        }
        val progress = NotificationChannel(
            CHANNEL_PROGRESS,
            "Live progress",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Step-by-step progress of running tasks"
            setShowBadge(false)
        }
        manager.createNotificationChannel(interactions)
        manager.createNotificationChannel(runs)
        manager.createNotificationChannel(progress)
    }

    companion object {
        const val CHANNEL_INTERACTIONS = "orch_interactions"
        const val CHANNEL_RUNS = "orch_runs"
        const val CHANNEL_PROGRESS = "orch_progress"
        private val firebaseLock = Any()

        fun ensureFirebaseApp(context: Context) {
            val appCtx = context.applicationContext
            synchronized(firebaseLock) {
                if (FirebaseApp.getApps(appCtx).isNotEmpty()) return
                val options = FirebaseOptions.Builder()
                    .setApiKey(BuildConfig.FIREBASE_API_KEY)
                    .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                    .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
                    .setGcmSenderId(BuildConfig.FIREBASE_MESSAGING_SENDER_ID)
                    .build()
                FirebaseApp.initializeApp(appCtx, options)
            }
        }
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components {
                add(OkHttpNetworkFetcherFactory(callFactory = { sharedOkHttp }))
                add(AnimatedImageDecoder.Factory())
                add(SvgDecoder.Factory())
            }
            .build()
}
