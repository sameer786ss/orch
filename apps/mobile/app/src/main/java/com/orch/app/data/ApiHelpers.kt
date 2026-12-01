package com.orch.app.data

import io.sentry.Sentry
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import uniffi.orch_client_core.OrchCoreException
import java.io.IOException
import java.net.UnknownHostException

val OrchJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = true
}

inline fun <T> runCatchingSuspend(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (failure: Throwable) {
    if (failure !is IOException && failure !is OrchCoreException) {
        Sentry.captureException(failure)
    }
    Result.failure(failure)
}

class ApiError(
    val status: Int,
    override val message: String,
    val code: String? = null
) : IOException(message)

fun Throwable.toApiError(): ApiError = when (this) {
    is ApiError -> this
    is OrchCoreException.Api -> ApiError(status?.toInt() ?: 0, detail.ifBlank { "Request failed." }, code)
    is UnknownHostException -> ApiError(0, "No internet connection.")
    is IOException -> ApiError(0, message ?: "Connection lost.")
    else -> ApiError(-1, message ?: "Something went wrong.")
}
