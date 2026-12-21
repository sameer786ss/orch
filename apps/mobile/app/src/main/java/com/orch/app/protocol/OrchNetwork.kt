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
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

class OrchApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
) : IOException(message)

fun apiError(status: Int, message: String, code: String = "HTTP_$status"): OrchApiException =
    OrchApiException(statusCode = status, code = code, message = message)

inline fun <T> runCatchingSuspend(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (ce: CancellationException) {
    throw ce
} catch (t: Throwable) {
    Result.failure(t)
}

fun Throwable.toApiError(): OrchApiException {
    if (this is CancellationException) throw this
    for (cause in generateSequence(this) { it.cause }) {
        when (cause) {
            is OrchApiException -> return cause
            is UnknownHostException -> return apiError(0, "No internet connection.", "OFFLINE")
            is SocketTimeoutException -> return apiError(0, "Request timed out.", "TIMEOUT")
            is ConnectException,
            is SocketException,
            is EOFException -> return apiError(0, "Connection lost. Please check your network.", "OFFLINE")
        }
    }
    return when (this) {
        is IOException -> apiError(0, message ?: "Connection lost.", "IO_ERROR")
        else -> apiError(-1, message ?: "Something went wrong.", "UNKNOWN")
    }
}

object OrchNetwork {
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

    val streamOkHttp: OkHttpClient by lazy {
        okHttp.newBuilder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    }

    // Ktor's OkHttpEngine.close() shuts down dispatcher.executorService and evicts connectionPool,
    // so each Ktor client needs isolated instances instead of sharing okHttp/streamOkHttp's pool.
    private fun isolatedClient(base: OkHttpClient): OkHttpClient = base.newBuilder()
        .dispatcher(Dispatcher())
        .connectionPool(ConnectionPool())
        .build()

    private val targetUrlCache = java.util.concurrent.ConcurrentHashMap<String, Url>()

    fun authenticatedKtor(
        baseUrl: String = BuildConfig.CLOUD_API_URL,
        tokenLoader: suspend (forceRefresh: Boolean) -> String,
        withStreaming: Boolean = true,
    ): HttpClient {
        val targetUrl = targetUrlCache.getOrPut(baseUrl) { Url(baseUrl) }
        return HttpClient(OkHttp) {
            engine { preconfigured = isolatedClient(if (withStreaming) streamOkHttp else okHttp) }
            install(ContentNegotiation) { json(OrchJson) }
            if (withStreaming) {
                install(SSE)
                install(WebSockets)
            }
            install(HttpTimeout) {
                connectTimeoutMillis = 15_000L
                socketTimeoutMillis = 60_000L
                requestTimeoutMillis = 60_000L
            }
            install(Auth) {
                bearer {
                    loadTokens {
                        BearerTokens(tokenLoader(false), "")
                    }
                    refreshTokens {
                        BearerTokens(tokenLoader(true), "")
                    }
                    sendWithoutRequest { request ->
                        val path = request.url.encodedPath
                        request.url.protocol == targetUrl.protocol &&
                            request.url.host == targetUrl.host &&
                            request.url.port == targetUrl.port &&
                            path != "/health" &&
                            path != "/v1/auth/exchange" &&
                            path != "/v1/auth/logout"
                    }
                }
            }
        }
    }

    fun publicWsKtor(): HttpClient = HttpClient(OkHttp) {
        engine { preconfigured = isolatedClient(streamOkHttp) }
        install(WebSockets)
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000L
            socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
        }
    }
}
