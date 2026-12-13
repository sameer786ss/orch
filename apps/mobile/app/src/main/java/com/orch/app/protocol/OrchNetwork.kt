package com.orch.app.protocol

import com.orch.app.BuildConfig
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.auth.Auth
import io.ktor.client.plugins.auth.providers.BearerTokens
import io.ktor.client.plugins.auth.providers.bearer
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.sse.SSE
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.http.Url
import io.ktor.http.encodedPath
import io.ktor.serialization.kotlinx.json.json
import io.sentry.HttpStatusCodeRange
import io.sentry.okhttp.SentryOkHttpEventListener
import io.sentry.okhttp.SentryOkHttpInterceptor
import kotlinx.coroutines.CancellationException
import okhttp3.OkHttpClient
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

class OrchApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
) : IOException(message) {
    val status: Int get() = statusCode
}

typealias ApiError = OrchApiException

fun apiError(status: Int, message: String, code: String = "HTTP_$status"): OrchApiException =
    OrchApiException(statusCode = status, code = code, message = message)

inline fun <T> runCatchingSuspend(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (ce: CancellationException) {
    throw ce
} catch (t: Throwable) {
    Result.failure(t)
}

fun Throwable.toApiError(): OrchApiException = when (this) {
    is OrchApiException -> this
    is UnknownHostException -> apiError(0, "No internet connection.", "OFFLINE")
    is SocketTimeoutException -> apiError(0, "Request timed out.", "TIMEOUT")
    is IOException -> apiError(0, message ?: "Connection lost.", "IO_ERROR")
    else -> apiError(-1, message ?: "Something went wrong.", "UNKNOWN")
}

object OrchNetwork {
    /**
     * Base OkHttp client for bounded HTTP requests (Coil image loading, APK downloads).
     * Shares connection pool and dispatcher with [streamOkHttp].
     */
    val okHttp: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .eventListener(SentryOkHttpEventListener())
            .addInterceptor(
                SentryOkHttpInterceptor(
                    captureFailedRequests = true,
                    failedRequestStatusCodes = listOf(HttpStatusCodeRange(500, 599)),
                )
            )
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    /**
     * Streaming OkHttp derivative (shares connection pool with [okHttp]) with infinite read timeout
     * so long-lived SSE and WebSocket connections are never killed during idle periods.
     */
    val streamOkHttp: OkHttpClient by lazy {
        okHttp.newBuilder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    }

    val publicKtor: HttpClient by lazy {
        HttpClient(OkHttp) {
            engine { preconfigured = streamOkHttp }
            install(ContentNegotiation) { json(OrchJson) }
            install(WebSockets)
            install(HttpTimeout) {
                connectTimeoutMillis = 15_000L
                socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
            }
        }
    }

    fun authenticatedKtor(
        baseUrl: String = BuildConfig.CLOUD_API_URL,
        tokenLoader: suspend (forceRefresh: Boolean) -> String?,
    ): HttpClient = HttpClient(OkHttp) {
        engine { preconfigured = streamOkHttp }
        install(ContentNegotiation) { json(OrchJson) }
        install(SSE)
        install(WebSockets)
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000L
            socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
            requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
        }
        install(Auth) {
            bearer {
                loadTokens {
                    tokenLoader(false)?.let { BearerTokens(it, "") }
                }
                refreshTokens {
                    tokenLoader(true)?.let { BearerTokens(it, "") }
                }
                sendWithoutRequest { request ->
                    val path = request.url.encodedPath
                    val targetHost = Url(baseUrl).host
                    request.url.host == targetHost &&
                        path != "/health" &&
                        !path.startsWith("/v1/releases/android") &&
                        !path.startsWith("/v1/auth/exchange") &&
                        !path.startsWith("/v1/auth/refresh") &&
                        !path.startsWith("/v1/terminal/ws") &&
                        !path.startsWith("/v1/transcribe/ws")
                }
            }
        }
    }
}
