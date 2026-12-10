package com.orch.app

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.svg.SvgDecoder
import io.sentry.Breadcrumb
import io.sentry.SentryEvent
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid

private val SECRET_QUERY_REGEX = Regex("(?i)(ticket|token|code|code_verifier|refresh_token|access_token|id_token|api_key|secret)=[^&\\s]+")
private val BEARER_REGEX = Regex("(?i)Bearer\\s+[A-Za-z0-9._~+/=-]+")
private val SENSITIVE_KEY_TOKENS = listOf("authorization", "cookie", "token", "secret", "password", "ticket", "verifier", "api_key", "apikey")

private fun scrubSecretText(input: String): String =
    BEARER_REGEX.replace(
        SECRET_QUERY_REGEX.replace(input) { match ->
            val key = match.groupValues[1]
            "$key=[REDACTED]"
        },
        "Bearer [REDACTED]"
    )

private fun isSensitiveKey(key: String): Boolean {
    val lower = key.lowercase()
    return SENSITIVE_KEY_TOKENS.any { lower.contains(it) }
}

private fun scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
    breadcrumb.message?.let { breadcrumb.message = scrubSecretText(it) }
    val keys = breadcrumb.data.keys.toList()
    for (k in keys) {
        val v = breadcrumb.getData(k)
        if (isSensitiveKey(k)) {
            breadcrumb.setData(k, "[REDACTED]")
        } else if (v is String) {
            breadcrumb.setData(k, scrubSecretText(v))
        }
    }
    return breadcrumb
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
        req.headers?.entries?.forEach { entry ->
            if (isSensitiveKey(entry.key)) {
                entry.setValue("[REDACTED]")
            } else if (entry.value != null) {
                entry.setValue(scrubSecretText(entry.value))
            }
        }
    }
    event.breadcrumbs?.forEach(::scrubBreadcrumb)
    return event
}

class OrchApplication : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        SentryAndroid.init(this) { options ->
            options.dsn = BuildConfig.SENTRY_DSN
            options.release = "${BuildConfig.APPLICATION_ID}@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.environment = if (BuildConfig.DEBUG) "development" else "production"
            options.isEnableAutoSessionTracking = true
            options.isAnrEnabled = true
            options.isEnableNdk = true
            options.isAttachStacktrace = true
            options.isAttachViewHierarchy = true
            options.isAttachScreenshot = true
            options.isSendDefaultPii = false
            options.maxBreadcrumbs = 100
            options.tracesSampleRate = if (BuildConfig.DEBUG) 1.0 else 0.5
            options.profilesSampleRate = if (BuildConfig.DEBUG) 1.0 else 0.5
            options.isEnableUserInteractionTracing = true
            options.isEnableUserInteractionBreadcrumbs = true
            options.isEnableTimeToFullDisplayTracing = true
            options.isEnableFramesTracking = true
            options.sessionReplay.sessionSampleRate = 0.1
            options.sessionReplay.onErrorSampleRate = 1.0
            options.setTracePropagationTargets(
                listOf(
                    BuildConfig.GCP_FUNCTIONS_URL.trimEnd('/'),
                    "orchapi.duckdns.org",
                    "orch.live"
                )
            )
            options.beforeSend = SentryOptions.BeforeSendCallback { event, _ ->
                scrubEvent(event)
            }
            options.beforeBreadcrumb = SentryOptions.BeforeBreadcrumbCallback { breadcrumb, _ ->
                scrubBreadcrumb(breadcrumb)
            }
        }
        System.loadLibrary("orch_client_core")
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components { add(SvgDecoder.Factory()) }
            .build()
}
