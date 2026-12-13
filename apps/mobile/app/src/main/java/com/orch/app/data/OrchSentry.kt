package com.orch.app.data

import com.orch.app.protocol.OrchApiException
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.CancellationException
import java.net.UnknownHostException

object OrchSentry {
    fun addBreadcrumb(
        category: String,
        message: String,
        data: Map<String, Any?> = emptyMap(),
        level: SentryLevel = SentryLevel.INFO,
    ) {
        Sentry.addBreadcrumb(
            Breadcrumb().apply {
                this.category = category
                this.message = message
                this.level = level
                data.forEach { (key, value) ->
                    if (value != null) setData(key, value.toString())
                }
            }
        )
    }

    fun captureError(
        error: Throwable,
        area: String,
        action: String,
        extras: Map<String, Any?> = emptyMap(),
        level: SentryLevel = SentryLevel.ERROR,
    ) {
        if (error is CancellationException || error is UnknownHostException) return
        if (error is OrchApiException && error.code == "OFFLINE") return

        Sentry.withScope { scope ->
            scope.level = level
            scope.setTag("orch.area", area)
            scope.setTag("orch.action", action)
            if (error is OrchApiException) {
                scope.setTag("orch.error_code", error.code)
                if (error.statusCode > 0) {
                    scope.setTag("http.status_code", error.statusCode.toString())
                }
            }
            extras.forEach { (key, value) ->
                if (value != null) scope.setExtra(key, value.toString())
            }
            Sentry.captureException(error)
        }
    }

    fun captureMessage(
        message: String,
        area: String,
        action: String,
        extras: Map<String, Any?> = emptyMap(),
        level: SentryLevel = SentryLevel.WARNING,
    ) {
        Sentry.withScope { scope ->
            scope.level = level
            scope.setTag("orch.area", area)
            scope.setTag("orch.action", action)
            extras.forEach { (key, value) ->
                if (value != null) scope.setExtra(key, value.toString())
            }
            Sentry.captureMessage(message)
        }
    }
}
