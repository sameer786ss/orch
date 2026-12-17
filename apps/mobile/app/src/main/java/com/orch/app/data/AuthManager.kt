package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.core.net.toUri
import com.google.android.gms.tasks.Task
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.messaging.FirebaseMessaging
import com.orch.app.BuildConfig
import com.orch.app.OrchApplication
import com.orch.app.protocol.OrchApiException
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

    fun setOnSessionResetListener(listener: (() -> Unit)?) {
        onSessionResetListener = listener
    }

    suspend fun createSignInUri(): Uri? {
        _error.value = null
        val epoch = synchronized(this) { ++authEpoch }
        return try {
            OrchSentry.addBreadcrumb("auth", "Starting mobile OAuth sign-in")
            val pkce = generatePkce()
            val attempt = PendingPkce(
                codeVerifier = pkce.codeVerifier,
                state = pkce.state
            )
            withContext(Dispatchers.IO) {
                preferences.setPendingPkce(attempt.codeVerifier, attempt.state)
            }
            if (authEpoch != epoch) return null
            pendingPkce = attempt
            buildSigninUri(
                webBase = BuildConfig.ORCH_WEB_BASE_URL,
                platform = "android",
                redirectUri = CALLBACK_URI,
                codeChallenge = pkce.codeChallenge,
                state = pkce.state
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: Throwable) {
            OrchSentry.captureError(err, area = "auth", action = "start_sign_in")
            _error.value = err.localizedMessage ?: "Unable to start sign-in."
            null
        }
    }

    fun cancelSignIn() {
        synchronized(this) { authEpoch += 1 }
        clearPendingPkce()
        _signingIn.value = false
    }

    fun failSignIn(message: String) {
        synchronized(this) { authEpoch += 1 }
        clearPendingPkce()
        _signingIn.value = false
        _error.value = message
    }

    fun handleAuthCallback(uri: Uri) {
        OrchSentry.addBreadcrumb("auth", "Received mobile App Link auth callback")
        val err = uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error")
        if (!err.isNullOrBlank()) {
            OrchSentry.captureMessage(err, area = "auth", action = "callback_error")
            failSignIn(err)
            return
        }
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        val epoch = synchronized(this) { ++authEpoch }

        _error.value = null
        _signingIn.value = true
        scope.launch {
            val attempt = consumePendingPkce()
            if (authEpoch != epoch) return@launch
            if (attempt == null || state.isNullOrBlank() || state != attempt.state || code.isNullOrBlank()) {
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
                _signingIn.value = false
                _error.value = "Sign-in verification failed. Please try again."
                return@launch
            }
            runCatchingSuspend {
                val exchanged = withContext(Dispatchers.IO) {
                    authedClient.exchangeAuth(
                        AuthExchangeRequest(code = code, codeVerifier = attempt.codeVerifier)
                    )
                }
                val result = awaitTask(firebaseAuth.signInWithCustomToken(exchanged.customToken))
                val fbUser = result.user ?: firebaseAuth.currentUser
                    ?: throw apiError(401, "Failed to establish Firebase session")
                awaitTask(fbUser.getIdToken(true))
                AuthUser(
                    id = exchanged.user.id,
                    email = exchanged.user.email?.takeIf { it.isNotBlank() } ?: fbUser.email,
                    displayName = exchanged.user.displayName?.takeIf { it.isNotBlank() } ?: fbUser.displayName,
                    photoUrl = exchanged.user.photoUrl?.trim()?.takeIf { it.isNotEmpty() } ?: fbUser.photoUrl?.toString()
                )
            }.onSuccess { authUser ->
                if (authEpoch != epoch) return@onSuccess
                profileSynced = true
                onSessionResetListener?.invoke()
                _user.value = authUser
                _signingIn.value = false
            }.onFailure { failure ->
                if (authEpoch != epoch) return@onFailure
                OrchSentry.captureError(failure, area = "auth", action = "exchange_auth")
                _signingIn.value = false
                _error.value = failure.toApiError().message
            }
        }
    }

    suspend fun getValidToken(forceRefresh: Boolean = false): String {
        val currentUser = firebaseAuth.currentUser
            ?: throw apiError(401, "Authentication required.", "unauthenticated")
        return try {
            val res = awaitTask(currentUser.getIdToken(forceRefresh))
            res.token?.takeIf { it.isNotBlank() }
                ?: throw apiError(401, "Authentication required.", "unauthenticated")
        } catch (ce: CancellationException) {
            throw ce
        } catch (err: OrchApiException) {
            throw err
        } catch (err: Throwable) {
            OrchSentry.captureError(err, area = "auth", action = "get_id_token")
            throw apiError(401, "Authentication expired. Please sign in again.", "unauthenticated")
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
            if (_user.value?.id != current.id || fetched.id != current.id) return
            if (fetched != current) {
                _user.value = fetched
            }
            profileSynced = true
        }
    }

    suspend fun getFcmToken(): String? =
        runCatching { awaitTask(FirebaseMessaging.getInstance().token) }.getOrNull()

    fun signOut(errorMessage: String? = null) {
        synchronized(this) { authEpoch += 1 }
        clearPendingPkce()
        profileSynced = false
        firebaseAuth.signOut()
        authedClient.clearAuthCache()
        onSessionResetListener?.invoke()
        _user.value = null
        _signingIn.value = false
        _error.value = errorMessage
    }

    private suspend fun consumePendingPkce(): PendingPkce? {
        val inMem = pendingPkce
        pendingPkce = null
        if (inMem != null) {
            preferences.clearPendingPkce()
            return inMem
        }
        val persisted = preferences.consumePendingPkce() ?: return null
        return PendingPkce(codeVerifier = persisted.first, state = persisted.second)
    }

    private fun clearPendingPkce() {
        pendingPkce = null
        scope.launch { preferences.clearPendingPkce() }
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
        private const val CALLBACK_URI = "https://orch.live/auth/android-callback"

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
