package com.orch.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.net.toUri
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.gif.AnimatedImageDecoder
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.svg.SvgDecoder
import com.orch.app.protocol.OrchNetwork
import io.sentry.Breadcrumb
import io.sentry.KeyValueCollectionBehavior
import io.sentry.SentryEvent
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid
import io.sentry.protocol.SentrySpan

private val SECRET_QUERY_REGEX = Regex("(?i)(^|[?&;\\s\"',])(ticket|token|code|code_verifier|code_challenge|refresh_token|access_token|id_token|api_key|apikey|secret|password|state|actionToken|fcmToken)=[^&\\s\"',;}\\])]+")
private val BEARER_REGEX = Regex("(?i)Bearer\\s+[A-Za-z0-9._~+/=-]+")
private val SENSITIVE_KEY_TOKENS = listOf("authorization", "cookie", "token", "secret", "password", "ticket", "verifier", "challenge", "api_key", "apikey")

private fun scrubSecretText(input: String): String =
    BEARER_REGEX.replace(
        SECRET_QUERY_REGEX.replace(input) { match ->
            val prefix = match.groupValues[1]
            val key = match.groupValues[2]
            "$prefix$key=[REDACTED]"
        },
        "Bearer [REDACTED]"
    )

private fun isSensitiveKey(key: String): Boolean {
    val lower = key.lowercase()
    return SENSITIVE_KEY_TOKENS.any { lower.contains(it) }
}

private fun scrubValue(value: Any?): Any? = when (value) {
    is String -> scrubSecretText(value)
    is Map<*, *> -> value.entries.associate { (k, v) ->
        val key = k?.toString().orEmpty()
        key to if (isSensitiveKey(key)) "[REDACTED]" else scrubValue(v)
    }
    is List<*> -> value.map(::scrubValue)
    else -> value
}

private fun scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
    breadcrumb.message?.let { breadcrumb.message = scrubSecretText(it) }
    val keys = breadcrumb.data.keys.toList()
    for (k in keys) {
        val v = breadcrumb.getData(k)
        if (isSensitiveKey(k)) {
            breadcrumb.setData(k, "[REDACTED]")
        } else {
            scrubValue(v)?.let { breadcrumb.setData(k, it) }
        }
    }
    return breadcrumb
}

private fun scrubStringMap(map: MutableMap<String, String>?) {
    map?.entries?.forEach { entry ->
        if (isSensitiveKey(entry.key)) {
            entry.setValue("[REDACTED]")
        } else if (entry.value != null) {
            entry.setValue(scrubSecretText(entry.value))
        }
    }
}

private fun scrubExtras(map: MutableMap<String, Any>?) {
    map?.entries?.forEach { entry ->
        if (isSensitiveKey(entry.key)) {
            entry.setValue("[REDACTED]")
        } else {
            scrubValue(entry.value)?.let { entry.setValue(it) }
        }
    }
}

private fun scrubEvent(event: SentryEvent): SentryEvent {
    event.message?.let { msg ->
        msg.formatted = msg.formatted?.let(::scrubSecretText)
        msg.message = msg.message?.let(::scrubSecretText)
    }
    event.exceptions?.forEach { ex ->
        ex.value = ex.value?.let(::scrubSecretText)
    }
    event.request?.let { req ->
        req.url = req.url?.let(::scrubSecretText)
        req.queryString = req.queryString?.let(::scrubSecretText)
        req.cookies = null
        scrubStringMap(req.headers)
    }
    scrubStringMap(event.tags)
    scrubExtras(event.extras)
    event.breadcrumbs?.forEach(::scrubBreadcrumb)
    return event
}

private fun scrubSpanData(data: Map<String, Any?>?): MutableMap<String, Any>? {
    if (data == null) return null
    val scrubbed = HashMap<String, Any>(data.size)
    for ((k, v) in data) {
        if (isSensitiveKey(k)) {
            scrubbed[k] = "[REDACTED]"
        } else {
            val cleaned = scrubValue(v)
            if (cleaned != null) scrubbed[k] = cleaned
        }
    }
    return scrubbed
}

private fun scrubSpan(span: SentrySpan): SentrySpan {
    val scrubbedData = scrubSpanData(span.data)
    span.setData(scrubbedData)
    val description = span.description
    val scrubbedDescription = description?.let(::scrubSecretText)
    if (scrubbedDescription == description) return span
    return SentrySpan(
        span.startTimestamp,
        span.timestamp,
        span.traceId,
        span.spanId,
        span.parentSpanId,
        span.op,
        scrubbedDescription,
        span.status,
        span.origin,
        span.tags,
        span.measurements,
        scrubbedData
    ).apply {
        setUnknown(span.unknown)
    }
}

class OrchApplication : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        ensureFirebaseApp(this)
        ensureNotificationChannels()
        val apiHost = BuildConfig.CLOUD_API_URL.toUri().host?.takeIf { it.isNotBlank() }
            ?: "api.orch.live"
        SentryAndroid.init(this) { options ->
            options.dsn = BuildConfig.SENTRY_DSN
            options.release = "${BuildConfig.APPLICATION_ID}@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.environment = if (BuildConfig.DEBUG) "development" else "production"
            options.dataCollection.setUserInfo(false)
            options.dataCollection.setCookies(KeyValueCollectionBehavior.off())
            options.dataCollection.httpHeaders.setRequest(KeyValueCollectionBehavior.off())
            options.dataCollection.httpHeaders.setResponse(KeyValueCollectionBehavior.off())
            options.isEnableAutoSessionTracking = true
            options.isAnrEnabled = true
            options.isEnableNdk = true
            options.isAttachStacktrace = true
            options.isAttachViewHierarchy = true
            options.isAttachScreenshot = false
            options.isEnableUserInteractionTracing = true
            options.isEnableTimeToFullDisplayTracing = true
            options.isEnableFramesTracking = true
            options.tracesSampleRate = if (BuildConfig.DEBUG) 1.0 else 0.2
            options.setTracePropagationTargets(listOf(apiHost))
            options.maxBreadcrumbs = 100
            options.beforeSend = SentryOptions.BeforeSendCallback { event, _ ->
                scrubEvent(event)
            }
            options.beforeBreadcrumb = SentryOptions.BeforeBreadcrumbCallback { breadcrumb, _ ->
                scrubBreadcrumb(breadcrumb)
            }
            options.beforeSendTransaction = SentryOptions.BeforeSendTransactionCallback { transaction, _ ->
                val txName = transaction.transaction
                if (txName != null && scrubSecretText(txName) != txName) {
                    return@BeforeSendTransactionCallback null
                }
                transaction.request?.let { req ->
                    req.url = req.url?.let(::scrubSecretText)
                    req.queryString = req.queryString?.let(::scrubSecretText)
                    req.cookies = null
                    scrubStringMap(req.headers)
                }
                val spans = transaction.spans
                for (i in spans.indices) {
                    val span = spans[i]
                    val scrubbed = scrubSpan(span)
                    if (scrubbed !== span) {
                        spans[i] = scrubbed
                    }
                }
                scrubStringMap(transaction.tags)
                scrubExtras(transaction.extras)
                transaction.breadcrumbs?.forEach(::scrubBreadcrumb)
                transaction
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
        manager.createNotificationChannel(interactions)
        manager.createNotificationChannel(runs)
    }

    companion object {
        const val CHANNEL_INTERACTIONS = "orch_interactions"
        const val CHANNEL_RUNS = "orch_runs"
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
                add(OkHttpNetworkFetcherFactory(callFactory = { OrchNetwork.okHttp }))
                add(AnimatedImageDecoder.Factory())
                add(SvgDecoder.Factory())
            }
            .build()
}
