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
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.OrchNetwork
import io.sentry.android.core.SentryAndroid
import kotlinx.coroutines.runInterruptible
import okio.BufferedSource
import okio.ByteString.Companion.encodeUtf8
import java.nio.ByteBuffer

class OrchApplication : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        ensureFirebaseApp(this)
        ensureNotificationChannels()
        val apiHost = requireNotNull(OrchConstants.DEFAULT_CLOUD_API_URL.toUri().host?.takeIf { it.isNotBlank() })
        SentryAndroid.init(this) { options ->
            options.dsn = BuildConfig.SENTRY_DSN
            options.release = "${BuildConfig.APPLICATION_ID}@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.environment = if (BuildConfig.DEBUG) "development" else "production"
            options.dataCollection.forceDataCollection()
            options.logs.isEnabled = true
            options.isEnableAutoSessionTracking = true
            options.isAnrEnabled = true
            options.isEnableNdk = true
            options.isAttachStacktrace = true
            options.isAttachViewHierarchy = true
            options.isAttachScreenshot = true
            options.isEnableUserInteractionTracing = true
            options.isEnableTimeToFullDisplayTracing = true
            options.isEnableFramesTracking = true
            options.tracesSampleRate = 1.0
            options.setTracePropagationTargets(listOf(apiHost))
            options.maxBreadcrumbs = 100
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
