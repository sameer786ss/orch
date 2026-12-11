package com.orch.app.data

import com.orch.app.protocol.ApiErrorEnvelope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

inline fun <T> runCatchingSuspend(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (failure: Throwable) {
    if (failure is CancellationException) throw failure
    Result.failure(failure)
}

class ApiError(
    val status: Int,
    override val message: String,
    val code: String? = null
) : Exception(message)

fun Throwable.toApiError(): ApiError = when (this) {
    is ApiError -> this
    is UnknownHostException -> ApiError(0, "No internet connection.")
    is SocketTimeoutException -> ApiError(0, "Request timed out.")
    is IOException -> ApiError(0, message ?: "Connection lost.")
    else -> ApiError(-1, message ?: "Something went wrong.")
}

val OrchJson: Json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
}

object OrchHttp {
    private val pool = ConnectionPool(8, 5, TimeUnit.MINUTES)

    val client: OkHttpClient = OkHttpClient.Builder()
        .connectionPool(pool)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    val streamingClient: OkHttpClient = client.newBuilder()
        .readTimeout(0, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) {
                    cont.resume(response)
                } else {
                    response.close()
                }
            }
        })
    }

    suspend fun <T> OkHttpClient.executeCancellable(
        request: Request,
        block: suspend (Response) -> T
    ): T {
        val call = newCall(request)
        val ctx = currentCoroutineContext()
        val handle = ctx.job.invokeOnCompletion { call.cancel() }
        return try {
            call.await().use { response ->
                block(response)
            }
        } catch (failure: IOException) {
            if (!ctx.isActive) throw CancellationException("Request cancelled", failure)
            throw failure
        } finally {
            handle.dispose()
        }
    }

    private fun looksLikeJson(text: String): Boolean {
        val trimmed = text.trim()
        return trimmed.startsWith("{") || trimmed.startsWith("[")
    }

    fun parseError(status: Int, body: String): ApiError {
        val fallback = "Request failed ($status)."
        val trimmed = body.trim()
        if (trimmed.isBlank()) return ApiError(status, fallback)
        return runCatching {
            val env = OrchJson.decodeFromString<ApiErrorEnvelope>(trimmed)
            val errObj = env.error as? JsonObject
            val errStr = (env.error as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val objMsg = (errObj?.get("message") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val objCode = (errObj?.get("code") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val rawMsg = objMsg?.takeIf { it.isNotBlank() }
                ?: errStr?.takeIf { it.isNotBlank() }
                ?: env.message?.takeIf { it.isNotBlank() }
            val msg = rawMsg?.trim()?.takeIf { it.isNotBlank() && !looksLikeJson(it) }
                ?: if (looksLikeJson(trimmed)) fallback else trimmed.take(240)
            val code = objCode?.takeIf { it.isNotBlank() }
                ?: env.code?.takeIf { it.isNotBlank() }
            ApiError(status, msg, code)
        }.getOrElse {
            val msg = if (looksLikeJson(trimmed)) fallback else trimmed.take(240).ifBlank { fallback }
            ApiError(status, msg)
        }
    }
}
