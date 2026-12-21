package com.orch.app.data

import com.orch.app.protocol.OrchApiException
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.CancellationException
import java.io.EOFException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

private fun Throwable.isTransientNetworkFailure(): Boolean {
    for (cause in generateSequence(this) { it.cause }) {
        when (cause) {
            is CancellationException,
            is UnknownHostException,
            is SocketException,
            is ConnectException,
            is SocketTimeoutException,
            is EOFException -> return true
            is OrchApiException -> if (cause.code == "OFFLINE" || cause.code == "TIMEOUT") return true
        }
    }
    return false
}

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
        if (error.isTransientNetworkFailure()) return

        Sentry.withScope { scope ->
            scope.level = level
            scope.setTag("orch.area", area)
            scope.setTag("orch.action", action)
            val apiErr = generateSequence(error) { it.cause }.filterIsInstance<OrchApiException>().firstOrNull()
            if (apiErr != null) {
                scope.setTag("orch.error_code", apiErr.code)
                if (apiErr.statusCode > 0) {
                    scope.setTag("http.status_code", apiErr.statusCode.toString())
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
