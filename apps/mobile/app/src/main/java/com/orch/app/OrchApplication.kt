package com.orch.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.ImageDecoder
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
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchNetwork
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runInterruptible
import okio.BufferedSource
import okio.ByteString.Companion.encodeUtf8
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.ByteBuffer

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
                                it is UnknownHostException ||
                                it is SocketTimeoutException ||
                                it is ConnectException
                        }
                    ) {
                        return@BeforeSendCallback null
                    }
                    val apiErr = throwable?.let { t ->
                        generateSequence(t) { it.cause }.filterIsInstance<OrchApiException>().firstOrNull()
                    }
                    if (apiErr != null) {
                        if (apiErr.statusCode in 400..499) {
                            return@BeforeSendCallback null
                        }
                        event.setTag("orch.error_code", apiErr.code)
                        if (apiErr.statusCode > 0) {
                            event.setTag("http.status_code", apiErr.statusCode.toString())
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
            val buffered = result.source.source()
            if (!isAnimatedSource(buffered)) return null
            if (buffered.peek().request(MAX_ANIMATED_BYTES + 1L)) return null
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
                return (vp8xHeader[20].toInt() and VP8X_ANIMATION_FLAG) != 0
            }
            return false
        }

        private companion object {
            const val MAX_ANIMATED_BYTES = 24L * 1024L * 1024L
            val GIF_HEADER_89A = "GIF89a".encodeUtf8()
            val GIF_HEADER_87A = "GIF87a".encodeUtf8()
            val WEBP_RIFF = "RIFF".encodeUtf8()
            val WEBP_VP8X = "WEBPVP8X".encodeUtf8()
            const val VP8X_ANIMATION_FLAG = 0x02
        }
    }
}
