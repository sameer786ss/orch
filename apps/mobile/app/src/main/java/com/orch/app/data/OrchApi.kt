package com.orch.app.data

import com.google.android.gms.tasks.Tasks
import com.google.firebase.Firebase
import com.google.firebase.auth.auth
import com.orch.app.BuildConfig
import io.sentry.Sentry
import io.sentry.okhttp.SentryOkHttpEventListener
import io.sentry.okhttp.SentryOkHttpInterceptor
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import okhttp3.Authenticator
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import uniffi.orch_client_core.OrchCoreException
import java.io.IOException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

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
) : IOException(message) {
    val retryable: Boolean
        get() = status == 0 || status >= 500 || status == 408
}

fun Throwable.toApiError(): ApiError = when (this) {
    is ApiError -> this
    is OrchCoreException.Api -> ApiError(status?.toInt() ?: 0, detail.ifBlank { "Request failed." }, code)
    is UnknownHostException -> ApiError(0, "No internet connection.")
    is IOException -> ApiError(0, message ?: "Connection lost.")
    else -> ApiError(-1, message ?: "Something went wrong.")
}

fun parseErrorBody(status: Int, body: String): ApiError {
    val root: JsonObject? = runCatching { OrchJson.parseToJsonElement(body).jsonObject }.getOrNull()
    val message = when (val error = root?.get("error")) {
        is JsonObject -> (error["message"] as? JsonPrimitive)?.contentOrNull
        is JsonPrimitive -> error.contentOrNull
        else -> null
    } ?: (root?.get("message") as? JsonPrimitive)?.contentOrNull
    val code = (root?.get("code") as? JsonPrimitive)?.contentOrNull
        ?: ((root?.get("error") as? JsonObject)?.get("code") as? JsonPrimitive)?.contentOrNull
    return ApiError(status, message ?: "Request failed (HTTP $status).", code)
}

private const val RETRY_HEADER = "X-Auth-Retry"
private const val TOKEN_TIMEOUT_SECONDS = 10L
private val refreshLock = Any()

fun fetchFirebaseIdToken(forceRefresh: Boolean): String? =
    Firebase.auth.currentUser?.let {
        Tasks.await(it.getIdToken(forceRefresh), TOKEN_TIMEOUT_SECONDS, TimeUnit.SECONDS).token
    }

private val authInterceptor = Interceptor { chain ->
    val token = runCatching { fetchFirebaseIdToken(false) }.getOrNull()
    val request = chain.request().newBuilder().apply {
        if (token != null) header("Authorization", "Bearer $token")
    }.build()
    chain.proceed(request)
}

private val tokenAuthenticator = Authenticator { _, response: Response ->
    if (response.request.header(RETRY_HEADER) != null) return@Authenticator null
    val rejected = response.request.header("Authorization")?.removePrefix("Bearer ")
    val token = synchronized(refreshLock) {
        runCatching { fetchFirebaseIdToken(false)?.takeIf { it != rejected } ?: fetchFirebaseIdToken(true) }.getOrNull()
    } ?: return@Authenticator null
    response.request.newBuilder()
        .header("Authorization", "Bearer $token")
        .header(RETRY_HEADER, "1")
        .build()
}

class OrchClient {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .addInterceptor(authInterceptor)
        .addInterceptor(SentryOkHttpInterceptor())
        .eventListener(SentryOkHttpEventListener())
        .authenticator(tokenAuthenticator)
        .build()

    val wsHttp: OkHttpClient = http.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    val baseUrl: HttpUrl = (BuildConfig.ORCH_API_BASE_URL.trimEnd('/') + "/").toHttpUrl()
}
