package com.orch.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.ImageDecoder
import androidx.core.net.toUri
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.asImage
import coil3.decode.DecodeResult
import coil3.decode.Decoder
import coil3.decode.ImageSource
import coil3.fetch.SourceFetchResult
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.Options
import coil3.size.Dimension
import coil3.svg.SvgDecoder
import com.orch.app.protocol.OrchNetwork
import io.sentry.Breadcrumb
import io.sentry.KeyValueCollectionBehavior
import io.sentry.SentryAttributeType
import io.sentry.SentryEvent
import io.sentry.SentryLogEventAttributeValue
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid
import io.sentry.protocol.SentrySpan
import kotlinx.coroutines.runInterruptible
import okio.BufferedSource
import okio.ByteString.Companion.encodeUtf8
import java.nio.ByteBuffer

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
        } else {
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
            options.logs.isEnabled = true
            options.logs.setBeforeSend { logEvent ->
                logEvent.body = scrubSecretText(logEvent.body)
                logEvent.attributes?.toMap()?.forEach { (key, attr) ->
                    if (isSensitiveKey(key)) {
                        logEvent.setAttribute(
                            key,
                            SentryLogEventAttributeValue(SentryAttributeType.STRING, "[REDACTED]")
                        )
                    } else {
                        val raw = attr.value as? String
                        if (raw != null) {
                            val clean = scrubSecretText(raw)
                            if (clean != raw) {
                                logEvent.setAttribute(
                                    key,
                                    SentryLogEventAttributeValue(attr.type, clean)
                                )
                            }
                        }
                    }
                }
                logEvent
            }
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
                add(NativeAnimatedImageDecoder.Factory())
                add(SvgDecoder.Factory())
            }
            .build()
}

private class NativeAnimatedImageDecoder(
    private val source: ImageSource,
    private val options: Options,
) : Decoder {
    override suspend fun decode(): DecodeResult = runInterruptible {
        val bytes = source.use { it.source().readByteArray() }
        val buffer = ByteBuffer.allocateDirect(bytes.size).apply {
            put(bytes)
            rewind()
        }
        val imgSource = ImageDecoder.createSource(buffer)
        var isSampled = false
        val drawable = ImageDecoder.decodeDrawable(imgSource) { decoder, info, _ ->
            val srcW = info.size.width
            val srcH = info.size.height
            val dstW = (options.size.width as? Dimension.Pixels)?.px ?: srcW
            val dstH = (options.size.height as? Dimension.Pixels)?.px ?: srcH
            if (srcW > 0 && srcH > 0 && (dstW < srcW || dstH < srcH)) {
                val sampleW = (srcW / dstW.coerceAtLeast(1)).coerceAtLeast(1)
                val sampleH = (srcH / dstH.coerceAtLeast(1)).coerceAtLeast(1)
                val sample = minOf(sampleW, sampleH)
                if (sample > 1) {
                    decoder.setTargetSampleSize(sample)
                    isSampled = true
                }
            }
        }
        DecodeResult(
            image = drawable.asImage(),
            isSampled = isSampled,
        )
    }

    class Factory : Decoder.Factory {
        override fun create(
            result: SourceFetchResult,
            options: Options,
            imageLoader: ImageLoader,
        ): Decoder? {
            if (!isAnimatedSource(result.source.source())) return null
            return NativeAnimatedImageDecoder(result.source, options)
        }

        private fun isAnimatedSource(bufferedSource: BufferedSource): Boolean {
            val header = bufferedSource.peek()
            if (header.rangeEquals(0, GIF_HEADER_89A) || header.rangeEquals(0, GIF_HEADER_87A)) {
                return true
            }
            if (header.rangeEquals(0, WEBP_RIFF) && header.rangeEquals(8, WEBP_VP8X) && header.request(21)) {
                val vp8xHeader = ByteArray(21)
                header.readFully(vp8xHeader)
                // VP8X flags byte is at offset 20; bit 1 (0x02) marks animated WebP.
                return (vp8xHeader[20].toInt() and 0x02) != 0
            }
            return false
        }

        private companion object {
            val GIF_HEADER_89A = "GIF89a".encodeUtf8()
            val GIF_HEADER_87A = "GIF87a".encodeUtf8()
            val WEBP_RIFF = "RIFF".encodeUtf8()
            val WEBP_VP8X = "WEBPVP8X".encodeUtf8()
        }
    }
}
