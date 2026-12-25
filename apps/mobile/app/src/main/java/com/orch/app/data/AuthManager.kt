package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.core.net.toUri
import com.google.android.gms.tasks.Task
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.messaging.FirebaseMessaging
import com.orch.app.OrchApplication
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchErrorCodes
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.AuthExchangeRequest
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class AuthUser(
    val id: String,
    val email: String?,
    val displayName: String?,
    val photoUrl: String? = null
)

private data class PendingPkce(
    val codeVerifier: String,
    val state: String
)

private data class GeneratedPkce(
    val codeVerifier: String,
    val codeChallenge: String,
    val state: String
)

class AuthManager private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val profileMutex = Mutex()
    private val pkceMutex = Mutex()
    private val stateLock = Any()
    val preferences = OrchPreferences(appContext)
    val api = OrchRemoteApi(
        tokenLoader = { forceRefresh -> getValidToken(forceRefresh) },
    )
    private val firebaseAuth: FirebaseAuth

    private val _user = MutableStateFlow<AuthUser?>(null)
    val user: StateFlow<AuthUser?> = _user.asStateFlow()

    private val _initialized = MutableStateFlow(false)
    val initialized: StateFlow<Boolean> = _initialized.asStateFlow()

    private val _signingIn = MutableStateFlow(false)
    val signingIn: StateFlow<Boolean> = _signingIn.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    @Volatile
    private var pendingPkce: PendingPkce? = null
    @Volatile
    private var profileSynced = false
    private var authJob: Job? = null
    private var profileJob: Job? = null
    @Volatile
    private var sessionResetOwner: Any? = null
    @Volatile
    private var onSessionResetListener: (() -> Unit)? = null

    init {
        OrchApplication.ensureFirebaseApp(appContext)
        firebaseAuth = FirebaseAuth.getInstance()
        val existing = firebaseAuth.currentUser
        if (existing != null) {
            _user.value = existing.toAuthUser()
            _initialized.value = true
            profileJob = scope.launch { refreshProfileInternal() }
        } else {
            _initialized.value = true
        }
    }

    fun setOnSessionResetListener(owner: Any, listener: () -> Unit) {
        synchronized(stateLock) {
            sessionResetOwner = owner
            onSessionResetListener = listener
        }
    }

    fun clearOnSessionResetListener(owner: Any) {
        synchronized(stateLock) {
            if (sessionResetOwner === owner) {
                sessionResetOwner = null
                onSessionResetListener = null
            }
        }
    }

    suspend fun createSignInUri(): Uri? {
        val deferred = synchronized(stateLock) {
            if (_signingIn.value) return null
            _error.value = null
            _signingIn.value = true
            scope.async {
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "auth"
                        message = "Starting mobile OAuth sign-in"
                    }
                )
                val pkce = generatePkce()
                val attempt = PendingPkce(
                    codeVerifier = pkce.codeVerifier,
                    state = pkce.state
                )
                pkceMutex.withLock {
                    ensureActive()
                    preferences.setPendingPkce(attempt.codeVerifier, attempt.state)
                    pendingPkce = attempt
                }
                buildSigninUri(
                    webBase = OrchNetwork.webAppBaseUrl,
                    platform = "android",
                    redirectUri = callbackUri(),
                    codeChallenge = pkce.codeChallenge,
                    state = pkce.state
                )
            }.also { authJob = it }
        }
        return try {
            deferred.await().also {
                synchronized(stateLock) {
                    if (authJob === deferred) authJob = null
                }
            }
        } catch (ce: CancellationException) {
            synchronized(stateLock) {
                if (authJob === deferred) {
                    authJob = null
                    _signingIn.value = false
                }
            }
            deferred.cancel()
            throw ce
        } catch (err: Throwable) {
            Sentry.captureException(err) { scope ->
                scope.setTag("orch.area", "auth")
                scope.setTag("orch.action", "start_sign_in")
            }
            synchronized(stateLock) {
                if (authJob === deferred) {
                    authJob = null
                    _signingIn.value = false
                    _error.value = err.localizedMessage ?: "Unable to start sign-in."
                }
            }
            null
        }
    }

    fun cancelSignIn() {
        synchronized(stateLock) {
            authJob?.cancel()
            authJob = null
            _signingIn.value = false
        }
        scheduleClearPendingPkce()
    }

    fun failSignIn(message: String) {
        synchronized(stateLock) {
            authJob?.cancel()
            authJob = null
            _signingIn.value = false
            _error.value = message
        }
        scheduleClearPendingPkce()
    }

    fun handleAuthCallback(uri: Uri) {
        Sentry.addBreadcrumb(
            Breadcrumb().apply {
                category = "auth"
                message = "Received mobile auth tab callback"
            }
        )
        val err = uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error")
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        synchronized(stateLock) {
            authJob?.cancel()
            _error.value = null
            _signingIn.value = true
            lateinit var job: Job
            job = scope.launch {
                val attempt = consumePendingPkce()
                if (attempt == null || state.isNullOrBlank() || state != attempt.state) {
                    Sentry.captureMessage("Mobile sign-in PKCE verification failed") { scope ->
                        scope.level = SentryLevel.WARNING
                        scope.setTag("orch.area", "auth")
                        scope.setTag("orch.action", "callback_pkce_mismatch")
                        scope.setExtra("hasAttempt", (attempt != null).toString())
                        scope.setExtra("hasCode", (!code.isNullOrBlank()).toString())
                        scope.setExtra("stateMatches", (state != null && state == attempt?.state).toString())
                    }
                    finishCallbackFailure("Sign-in verification failed. Please try again.", job)
                    return@launch
                }
                if (!err.isNullOrBlank()) {
                    Sentry.captureMessage("OAuth callback returned error") { scope ->
                        scope.level = SentryLevel.WARNING
                        scope.setTag("orch.area", "auth")
                        scope.setTag("orch.action", "callback_error")
                    }
                    finishCallbackFailure(err, job)
                    return@launch
                }
                if (code.isNullOrBlank()) {
                    finishCallbackFailure("Sign-in verification failed. Please try again.", job)
                    return@launch
                }
                var signedInFirebase = false
                try {
                    val exchanged = api.exchangeAuth(
                        AuthExchangeRequest(code = code, codeVerifier = attempt.codeVerifier)
                    )
                    val result = awaitTask(firebaseAuth.signInWithCustomToken(exchanged.customToken))
                    signedInFirebase = true
                    val fbUser = result.user ?: firebaseAuth.currentUser
                        ?: throw apiError(401, "Failed to establish Firebase session", OrchErrorCodes.UNAUTHENTICATED)
                    awaitTask(fbUser.getIdToken(true))
                    val authUser = AuthUser(
                        id = exchanged.user.id,
                        email = exchanged.user.email?.takeIf { it.isNotBlank() } ?: fbUser.email,
                        displayName = exchanged.user.displayName?.takeIf { it.isNotBlank() } ?: fbUser.displayName,
                        photoUrl = exchanged.user.photoUrl?.trim()?.takeIf { it.isNotEmpty() } ?: fbUser.photoUrl?.toString()
                    )
                    withContext(Dispatchers.Main.immediate) {
                        synchronized(stateLock) {
                            if (authJob !== job) return@withContext
                            authJob = null
                            profileSynced = true
                            onSessionResetListener?.invoke()
                            _user.value = authUser
                            _signingIn.value = false
                        }
                    }
                } catch (ce: CancellationException) {
                    if (signedInFirebase && _user.value == null && !_signingIn.value) {
                        firebaseAuth.signOut()
                    }
                    throw ce
                } catch (failure: Throwable) {
                    if (signedInFirebase && _user.value == null && !_signingIn.value) {
                        firebaseAuth.signOut()
                    }
                    Sentry.captureException(failure) { scope ->
                        scope.setTag("orch.area", "auth")
                        scope.setTag("orch.action", "exchange_auth")
                    }
                    finishCallbackFailure(failure.toApiError().message, job)
                }
            }
            authJob = job
        }
    }

    private fun finishCallbackFailure(message: String, job: Job) {
        synchronized(stateLock) {
            if (authJob === job) {
                authJob = null
                _signingIn.value = false
                _error.value = message
            }
        }
    }

    suspend fun getValidToken(forceRefresh: Boolean = false): String {
        val currentUser = firebaseAuth.currentUser
            ?: throw apiError(401, "Authentication required.", OrchErrorCodes.UNAUTHENTICATED)
        return try {
            val res = awaitTask(currentUser.getIdToken(forceRefresh))
            res.token?.takeIf { it.isNotBlank() }
                ?: throw apiError(401, "Authentication required.", OrchErrorCodes.UNAUTHENTICATED)
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: OrchApiException) {
            throw err
        } catch (err: FirebaseAuthException) {
            Sentry.captureException(err) { scope ->
                scope.setTag("orch.area", "auth")
                scope.setTag("orch.action", "get_id_token")
            }
            throw apiError(401, "Authentication expired. Please sign in again.", OrchErrorCodes.UNAUTHENTICATED)
        }
    }

    fun syncProfileIfNeeded() {
        if (profileSynced || _user.value == null) return
        synchronized(stateLock) {
            if (profileJob?.isActive == true) return
            profileJob = scope.launch { refreshProfileInternal() }
        }
    }

    private suspend fun refreshProfileInternal() {
        profileMutex.withLock {
            if (profileSynced) return
            val current = _user.value ?: return
            val fetchedDto = runCatchingSuspend {
                api.authMe()
            }.onFailure { err ->
                if (err is OrchApiException && (err.statusCode == 401 || err.statusCode == 403)) {
                    if (_user.value?.id == current.id) {
                        withContext(Dispatchers.Main.immediate) {
                            signOut(err.message)
                        }
                    }
                    return@withLock
                }
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "auth")
                    scope.setTag("orch.action", "sync_profile")
                }
            }.getOrNull() ?: return
            val fetched = AuthUser(
                id = fetchedDto.id,
                email = fetchedDto.email?.takeIf { it.isNotBlank() },
                displayName = fetchedDto.displayName?.takeIf { it.isNotBlank() },
                photoUrl = fetchedDto.photoUrl?.trim()?.takeIf { it.isNotEmpty() }
            )
            if (_user.value?.id != current.id || fetched.id != current.id) return
            if (fetched != current) {
                _user.value = fetched
            }
            profileSynced = true
        }
    }

    @Suppress("DEPRECATION")
    suspend fun getFcmToken(): String? =
        runCatchingSuspend { awaitTask(FirebaseMessaging.getInstance().token) }.getOrNull()

    fun signOut(errorMessage: String? = null) {
        synchronized(stateLock) {
            authJob?.cancel()
            authJob = null
            profileJob?.cancel()
            profileJob = null
            profileSynced = false
            _user.value = null
            _signingIn.value = false
            _error.value = errorMessage
        }
        scheduleClearPendingPkce()
        firebaseAuth.signOut()
        onSessionResetListener?.invoke()
    }

    private suspend fun consumePendingPkce(): PendingPkce? = pkceMutex.withLock {
        val inMem = pendingPkce
        pendingPkce = null
        val persisted = preferences.consumePendingPkce()
        if (inMem != null) {
            inMem
        } else {
            persisted?.let { PendingPkce(codeVerifier = it.first, state = it.second) }
        }
    }

    private fun scheduleClearPendingPkce() {
        pendingPkce = null
        scope.launch {
            pkceMutex.withLock {
                pendingPkce = null
                preferences.clearPendingPkce()
            }
        }
    }

    private fun FirebaseUser.toAuthUser(): AuthUser = AuthUser(
        id = uid,
        email = email?.takeIf { it.isNotBlank() },
        displayName = displayName?.takeIf { it.isNotBlank() },
        photoUrl = photoUrl?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    )

    private suspend fun <T> awaitTask(task: Task<T>): T =
        suspendCancellableCoroutine { cont ->
            task.addOnSuccessListener { result ->
                if (cont.isActive) cont.resume(result)
            }.addOnFailureListener { err ->
                if (cont.isActive) cont.resumeWithException(err)
            }.addOnCanceledListener {
                cont.cancel()
            }
        }

    companion object {
        private fun callbackUri(): String =
            "${OrchNetwork.webAppBaseUrl}/auth/android-callback"

        private val rng = SecureRandom()

        private fun base64UrlNoPad(bytes: ByteArray): String =
            Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

        private fun generatePkce(): GeneratedPkce {
            val verifierBytes = ByteArray(32).also { rng.nextBytes(it) }
            val verifier = base64UrlNoPad(verifierBytes)
            val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
            val challenge = base64UrlNoPad(digest)
            val stateBytes = ByteArray(16).also { rng.nextBytes(it) }
            return GeneratedPkce(
                codeVerifier = verifier,
                codeChallenge = challenge,
                state = base64UrlNoPad(stateBytes)
            )
        }

        private fun buildSigninUri(
            webBase: String,
            platform: String,
            redirectUri: String,
            codeChallenge: String,
            state: String
        ): Uri = webBase.trimEnd('/').toUri().buildUpon()
            .appendPath("signin")
            .appendQueryParameter("platform", platform)
            .appendQueryParameter("redirect_uri", redirectUri)
            .appendQueryParameter("code_challenge", codeChallenge)
            .appendQueryParameter("state", state)
            .build()

        @Volatile
        private var instance: AuthManager? = null

        fun get(context: Context): AuthManager =
            instance ?: synchronized(this) {
                instance ?: AuthManager(context.applicationContext).also { instance = it }
            }
    }
}
