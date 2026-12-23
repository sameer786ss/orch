package com.orch.app.protocol

import io.sentry.HttpStatusCodeRange
import io.sentry.okhttp.SentryOkHttpEventListener
import io.sentry.okhttp.SentryOkHttpInterceptor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OrchApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
    cause: Throwable? = null,
) : IOException(message, cause)

fun apiError(status: Int, message: String, code: String = "HTTP_$status", cause: Throwable? = null): OrchApiException =
    OrchApiException(statusCode = status, code = code, message = message, cause = cause)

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
            is UnknownHostException -> return apiError(0, "No internet connection.", "OFFLINE", cause)
            is SocketTimeoutException -> return apiError(0, "Request timed out.", "TIMEOUT", cause)
            is ConnectException,
            is SocketException,
            is EOFException -> return apiError(0, "Connection lost. Please check your network.", "OFFLINE", cause)
        }
    }
    return when (this) {
        is IOException -> apiError(0, message ?: "Connection lost.", "IO_ERROR", this)
        else -> apiError(-1, message ?: "Something went wrong.", "UNKNOWN", this)
    }
}

sealed interface WsFrame {
    data class Text(val text: String) : WsFrame
    data class Binary(val bytes: ByteArray) : WsFrame
}

class OkHttpWebSocketSession internal constructor(
    private val socket: WebSocket,
    val incoming: Channel<WsFrame>,
) {
    fun sendText(text: String): Boolean = socket.send(text)

    fun sendBytes(bytes: ByteArray): Boolean = socket.send(bytes.toByteString())

    fun close(code: Int = 1000, reason: String = "Closed") {
        socket.close(code, reason)
        incoming.close()
    }

    fun cancel() {
        socket.cancel()
        incoming.close()
    }
}

object OrchNetwork {
    val cloudApiBaseUrl: String = OrchConstants.DEFAULT_CLOUD_API_URL.trimEnd('/')
    val cloudApiHost: String = cloudApiBaseUrl.toHttpUrl().host
    val webAppBaseUrl: String = OrchConstants.DEFAULT_WEB_APP_URL.trimEnd('/')
    val webAppHost: String = webAppBaseUrl.toHttpUrl().host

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

    suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (!cont.isActive) {
                    response.close()
                    return
                }
                cont.resume(response)
            }
        })
    }

    suspend fun openWebSocket(
        client: OkHttpClient,
        request: Request,
    ): OkHttpWebSocketSession {
        val opened = CompletableDeferred<OkHttpWebSocketSession>()
        val incoming = Channel<WsFrame>(Channel.UNLIMITED)
        val socket = client.newWebSocket(
            request,
            object : WebSocketListener() {
                private lateinit var session: OkHttpWebSocketSession

                override fun onOpen(webSocket: WebSocket, response: Response) {
                    response.close()
                    session = OkHttpWebSocketSession(webSocket, incoming)
                    if (!opened.complete(session)) {
                        session.cancel()
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    incoming.trySend(WsFrame.Text(text))
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    incoming.trySend(WsFrame.Binary(bytes.toByteArray()))
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    incoming.close()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val failure = if (response != null) {
                        val code = response.code
                        response.close()
                        OrchApiException(code, "HTTP_$code", "WebSocket handshake failed ($code)", t)
                    } else {
                        t
                    }
                    if (!opened.isCompleted) {
                        opened.completeExceptionally(failure)
                    } else {
                        incoming.close(failure)
                    }
                }
            },
        )
        try {
            return opened.await()
        } catch (ce: CancellationException) {
            socket.cancel()
            incoming.close()
            throw ce
        }
    }
}
