package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.core.net.toUri
import com.google.android.gms.tasks.Task
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthInvalidUserException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.messaging.FirebaseMessaging
import com.orch.app.BuildConfig
import com.orch.app.OrchApplication
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchErrorCodes
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.AuthExchangeRequest
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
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
    private val preferences = OrchPreferences(appContext)
    private val authedClient = OrchRemoteApi(
        http = OrchNetwork.authenticatedKtor(
            baseUrl = BuildConfig.CLOUD_API_URL,
            tokenLoader = { forceRefresh -> getValidToken(forceRefresh) },
            withStreaming = false,
        )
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
    @Volatile
    private var authEpoch = 0L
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
            scope.launch { refreshProfileInternal() }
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
        val epoch = synchronized(stateLock) {
            if (_signingIn.value) return null
            _error.value = null
            _signingIn.value = true
            ++authEpoch
        }
        return try {
            OrchSentry.addBreadcrumb("auth", "Starting mobile OAuth sign-in")
            val pkce = generatePkce()
            val attempt = PendingPkce(
                codeVerifier = pkce.codeVerifier,
                state = pkce.state
            )
            val saved = pkceMutex.withLock {
                if (authEpoch != epoch) return@withLock false
                withContext(Dispatchers.IO) {
                    preferences.setPendingPkce(attempt.codeVerifier, attempt.state)
                }
                if (authEpoch != epoch) {
                    withContext(Dispatchers.IO) {
                        preferences.clearPendingPkce()
                    }
                    return@withLock false
                }
                pendingPkce = attempt
                true
            }
            if (!saved) {
                synchronized(stateLock) {
                    if (authEpoch == epoch) _signingIn.value = false
                }
                return null
            }
            buildSigninUri(
                webBase = BuildConfig.ORCH_WEB_BASE_URL,
                platform = "android",
                redirectUri = callbackUri(),
                codeChallenge = pkce.codeChallenge,
                state = pkce.state
            )
        } catch (ce: CancellationException) {
            synchronized(stateLock) {
                if (authEpoch == epoch) _signingIn.value = false
            }
            throw ce
        } catch (err: Throwable) {
            OrchSentry.captureError(err, area = "auth", action = "start_sign_in")
            synchronized(stateLock) {
                if (authEpoch == epoch) {
                    _signingIn.value = false
                    _error.value = err.localizedMessage ?: "Unable to start sign-in."
                }
            }
            null
        }
    }

    fun cancelSignIn() {
        synchronized(stateLock) {
            authEpoch += 1
            _signingIn.value = false
        }
        scheduleClearPendingPkce()
    }

    fun failSignIn(message: String) {
        synchronized(stateLock) {
            authEpoch += 1
            _signingIn.value = false
            _error.value = message
        }
        scheduleClearPendingPkce()
    }

    fun handleAuthCallback(uri: Uri) {
        OrchSentry.addBreadcrumb("auth", "Received mobile auth tab callback")
        val err = uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error")
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        val epoch = synchronized(stateLock) {
            _error.value = null
            _signingIn.value = true
            ++authEpoch
        }

        scope.launch {
            val attempt = consumePendingPkce()
            if (authEpoch != epoch) return@launch
            if (attempt == null || state.isNullOrBlank() || state != attempt.state) {
                OrchSentry.captureMessage(
                    message = "Mobile sign-in PKCE verification failed",
                    area = "auth",
                    action = "callback_pkce_mismatch",
                    extras = mapOf(
                        "hasAttempt" to (attempt != null),
                        "hasCode" to !code.isNullOrBlank(),
                        "stateMatches" to (state != null && state == attempt?.state)
                    )
                )
                synchronized(stateLock) {
                    if (authEpoch == epoch) {
                        _signingIn.value = false
                        _error.value = "Sign-in verification failed. Please try again."
                    }
                }
                return@launch
            }
            if (!err.isNullOrBlank()) {
                OrchSentry.captureMessage("OAuth callback returned error", area = "auth", action = "callback_error")
                synchronized(stateLock) {
                    if (authEpoch == epoch) {
                        _signingIn.value = false
                        _error.value = err
                    }
                }
                return@launch
            }
            if (code.isNullOrBlank()) {
                synchronized(stateLock) {
                    if (authEpoch == epoch) {
                        _signingIn.value = false
                        _error.value = "Sign-in verification failed. Please try again."
                    }
                }
                return@launch
            }
            var signedInFirebase = false
            runCatchingSuspend {
                val exchanged = withContext(Dispatchers.IO) {
                    authedClient.exchangeAuth(
                        AuthExchangeRequest(code = code, codeVerifier = attempt.codeVerifier)
                    )
                }
                val result = awaitTask(firebaseAuth.signInWithCustomToken(exchanged.customToken))
                signedInFirebase = true
                val fbUser = result.user ?: firebaseAuth.currentUser
                    ?: throw apiError(401, "Failed to establish Firebase session", OrchErrorCodes.UNAUTHENTICATED)
                awaitTask(fbUser.getIdToken(true))
                AuthUser(
                    id = exchanged.user.id,
                    email = exchanged.user.email?.takeIf { it.isNotBlank() } ?: fbUser.email,
                    displayName = exchanged.user.displayName?.takeIf { it.isNotBlank() } ?: fbUser.displayName,
                    photoUrl = exchanged.user.photoUrl?.trim()?.takeIf { it.isNotEmpty() } ?: fbUser.photoUrl?.toString()
                )
            }.onSuccess { authUser ->
                if (authEpoch != epoch) {
                    if (signedInFirebase) firebaseAuth.signOut()
                    return@onSuccess
                }
                authedClient.clearAuthCache()
                profileSynced = true
                withContext(Dispatchers.Main.immediate) {
                    if (authEpoch != epoch) {
                        firebaseAuth.signOut()
                        return@withContext
                    }
                    onSessionResetListener?.invoke()
                    _user.value = authUser
                    _signingIn.value = false
                }
            }.onFailure { failure ->
                if (signedInFirebase) firebaseAuth.signOut()
                if (authEpoch != epoch) return@onFailure
                OrchSentry.captureError(failure, area = "auth", action = "exchange_auth")
                synchronized(stateLock) {
                    if (authEpoch == epoch) {
                        _signingIn.value = false
                        _error.value = failure.toApiError().message
                    }
                }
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
        } catch (err: FirebaseAuthInvalidUserException) {
            OrchSentry.captureError(err, area = "auth", action = "get_id_token")
            throw apiError(401, "Authentication expired. Please sign in again.", OrchErrorCodes.UNAUTHENTICATED)
        }
    }

    fun syncProfileIfNeeded() {
        if (profileSynced || _user.value == null) return
        scope.launch {
            refreshProfileInternal()
        }
    }

    private suspend fun refreshProfileInternal() {
        profileMutex.withLock {
            if (profileSynced) return
            val epoch = authEpoch
            val current = _user.value ?: return
            val fetchedDto = runCatchingSuspend {
                withContext(Dispatchers.IO) { authedClient.authMe() }
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "auth", action = "sync_profile")
            }.getOrNull() ?: return
            val fetched = AuthUser(
                id = fetchedDto.id,
                email = fetchedDto.email?.takeIf { it.isNotBlank() },
                displayName = fetchedDto.displayName?.takeIf { it.isNotBlank() },
                photoUrl = fetchedDto.photoUrl?.trim()?.takeIf { it.isNotEmpty() }
            )
            if (authEpoch != epoch || _user.value?.id != current.id || fetched.id != current.id) return
            if (fetched != current) {
                _user.value = fetched
            }
            profileSynced = true
        }
    }

    // FCM registration token APIs are deprecated in favor of FIDs (register/onRegistered),
    // which require backend push-target changes before migrating.
    @Suppress("DEPRECATION")
    suspend fun getFcmToken(): String? =
        runCatchingSuspend { awaitTask(FirebaseMessaging.getInstance().token) }.getOrNull()

    fun signOut(errorMessage: String? = null) {
        synchronized(stateLock) {
            authEpoch += 1
            profileSynced = false
            _user.value = null
            _signingIn.value = false
            _error.value = errorMessage
        }
        scheduleClearPendingPkce()
        firebaseAuth.signOut()
        authedClient.clearAuthCache()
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
            "${BuildConfig.ORCH_WEB_BASE_URL.trimEnd('/')}/auth/android-callback"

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
