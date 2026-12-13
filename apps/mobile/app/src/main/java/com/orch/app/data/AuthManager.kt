package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.core.net.toUri
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.google.crypto.tink.Aead
import com.google.crypto.tink.KeyTemplates
import com.google.crypto.tink.RegistryConfiguration
import com.google.crypto.tink.aead.AeadConfig
import com.google.crypto.tink.integration.android.AndroidKeysetManager
import com.orch.app.BuildConfig
import com.orch.app.protocol.AuthExchangeRequestDto
import com.orch.app.protocol.AuthRefreshRequestDto
import com.orch.app.protocol.AuthUserDto
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchClient
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.apiError
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.ui.components.openOAuthBrowser
import io.ktor.client.call.body
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.http.HttpHeaders
import io.sentry.Sentry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom

private val Context.authDataStore: DataStore<Preferences> by preferencesDataStore("orch_auth")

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
    private val store = appContext.authDataStore
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val tokenMutex = Mutex()
    private val profileMutex = Mutex()
    private val initReady = CompletableDeferred<Unit>()
    private val publicClient = OrchClient(http = OrchNetwork.publicKtor)

    private val aead: Aead by lazy {
        AeadConfig.register()
        AndroidKeysetManager.Builder()
            .withSharedPref(appContext, TINK_KEYSET_NAME, TINK_PREF_FILE)
            .withKeyTemplate(KeyTemplates.get("AES256_GCM"))
            .withMasterKeyUri(TINK_MASTER_KEY_URI)
            .build()
            .keysetHandle
            .getPrimitive(RegistryConfiguration.get(), Aead::class.java)
    }

    private val _user = MutableStateFlow<AuthUser?>(null)
    val user: StateFlow<AuthUser?> = _user.asStateFlow()

    private val _initialized = MutableStateFlow(false)
    val initialized: StateFlow<Boolean> = _initialized.asStateFlow()

    private val _signingIn = MutableStateFlow(false)
    val signingIn: StateFlow<Boolean> = _signingIn.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    @Volatile
    private var cachedIdToken: String? = null
    @Volatile
    private var cachedTokenExpiresAtMs: Long = 0L
    @Volatile
    private var pendingPkce: PendingPkce? = null
    @Volatile
    private var profileSynced = false
    @Volatile
    private var onSessionResetListener: (() -> Unit)? = null

    init {
        scope.launch {
            var signedIn = false
            try {
                val prefs = readPrefs()
                val uid = prefs[KEY_UID]
                val encRefresh = prefs[KEY_REFRESH_TOKEN]
                val refresh = if (!encRefresh.isNullOrBlank()) {
                    try {
                        decryptToken(encRefresh)
                    } catch (err: GeneralSecurityException) {
                        Sentry.captureException(err)
                        clearCorruptedCredentials()
                        null
                    } catch (err: IllegalArgumentException) {
                        Sentry.captureException(err)
                        clearCorruptedCredentials()
                        null
                    }
                } else {
                    null
                }
                if (!uid.isNullOrBlank() && !refresh.isNullOrBlank()) {
                    _user.value = AuthUser(
                        id = uid,
                        email = prefs[KEY_EMAIL],
                        displayName = prefs[KEY_NAME],
                        photoUrl = prefs[KEY_PHOTO_URL]
                    )
                    signedIn = true
                }
            } finally {
                _initialized.value = true
                initReady.complete(Unit)
            }
            if (signedIn) {
                refreshProfileInternal()
            }
        }
    }

    fun setOnSessionResetListener(listener: (() -> Unit)?) {
        onSessionResetListener = listener
    }

    fun startSignIn(context: Context) {
        _error.value = null
        try {
            OrchSentry.addBreadcrumb("auth", "Starting mobile OAuth sign-in")
            val pkce = generatePkce()
            val url = buildSigninUrl(
                webBase = BuildConfig.ORCH_WEB_BASE_URL,
                platform = "android",
                redirectUri = CALLBACK_URI,
                codeChallenge = pkce.codeChallenge,
                state = pkce.state
            )
            val attempt = PendingPkce(
                codeVerifier = pkce.codeVerifier,
                state = pkce.state
            )
            pendingPkce = attempt
            scope.launch { persistPendingPkce(attempt) }
            openOAuthBrowser(context, url)
        } catch (err: Throwable) {
            OrchSentry.captureError(err, area = "auth", action = "start_sign_in")
            _error.value = err.localizedMessage ?: "Unable to start sign-in."
        }
    }

    fun handleAuthCallback(uri: Uri): Boolean {
        if (!uri.scheme.equals("orch", ignoreCase = true) ||
            !uri.host.equals("auth-callback", ignoreCase = true)
        ) {
            return false
        }
        OrchSentry.addBreadcrumb("auth", "Received mobile auth-callback deep link")
        val err = uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error")
        if (!err.isNullOrBlank()) {
            OrchSentry.captureMessage(err, area = "auth", action = "callback_error")
            pendingPkce = null
            scope.launch { clearPendingPkce() }
            _signingIn.value = false
            _error.value = err
            return true
        }
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        val inMemoryAttempt = pendingPkce
        pendingPkce = null
        _error.value = null
        _signingIn.value = true
        scope.launch {
            initReady.await()
            val attempt = inMemoryAttempt ?: consumePersistedPkce()
            clearPendingPkce()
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
                withContext(Dispatchers.IO) {
                    val decoded = publicClient.exchangeAuth(
                        AuthExchangeRequestDto(code = code, codeVerifier = attempt.codeVerifier)
                    )
                    decoded to AuthUser(
                        id = decoded.user.id,
                        email = decoded.user.email?.takeIf { it.isNotBlank() },
                        displayName = decoded.user.displayName?.takeIf { it.isNotBlank() },
                        photoUrl = decoded.user.photoUrl?.trim()?.takeIf { it.isNotEmpty() }
                    )
                }
            }.onSuccess { (res, authUser) ->
                val persisted = runCatchingSuspend {
                    persistSession(res.refreshToken, authUser)
                }
                if (persisted.isSuccess) {
                    cachedIdToken = res.idToken
                    cachedTokenExpiresAtMs = computeExpiresAtMs(res.expiresIn)
                    profileSynced = true
                    onSessionResetListener?.invoke()
                    _user.value = authUser
                    _signingIn.value = false
                } else {
                    val persistErr = persisted.exceptionOrNull()
                    if (persistErr != null) {
                        OrchSentry.captureError(persistErr, area = "auth", action = "persist_session")
                    }
                    _signingIn.value = false
                    _error.value = "Unable to securely save your sign-in session. Please try again."
                }
            }.onFailure { failure ->
                OrchSentry.captureError(failure, area = "auth", action = "exchange_auth")
                _signingIn.value = false
                _error.value = failure.toApiError().message
            }
        }
        return true
    }

    suspend fun getValidToken(forceRefresh: Boolean = false): String = tokenMutex.withLock {
        val current = cachedIdToken
        if (!forceRefresh && !current.isNullOrBlank() && isTokenFresh()) {
            return current
        }
        val prefs = readPrefs()
        val encRefresh = prefs[KEY_REFRESH_TOKEN]
            ?: throw apiError(401, "Authentication required.", "unauthenticated")
        val refreshToken = try {
            decryptToken(encRefresh).takeIf { it.isNotBlank() }
        } catch (err: GeneralSecurityException) {
            Sentry.captureException(err)
            clearSession()
            throw apiError(401, "Saved credentials expired. Please sign in again.", "unauthenticated")
        } catch (err: IllegalArgumentException) {
            Sentry.captureException(err)
            clearSession()
            throw apiError(401, "Saved credentials corrupted. Please sign in again.", "unauthenticated")
        } ?: throw apiError(401, "Authentication required.", "unauthenticated")

        val refreshed = try {
            withContext(Dispatchers.IO) {
                publicClient.refreshAuth(AuthRefreshRequestDto(refreshToken = refreshToken))
            }
        } catch (err: OrchApiException) {
            if (err.statusCode == 401 || err.statusCode == 403) {
                clearSession()
            } else {
                OrchSentry.captureError(err, area = "auth", action = "refresh_auth")
            }
            throw err
        }
        cachedIdToken = refreshed.idToken
        cachedTokenExpiresAtMs = computeExpiresAtMs(refreshed.expiresIn)
        if (refreshed.refreshToken.isNotBlank() && refreshed.refreshToken != refreshToken) {
            val stored = encryptToken(refreshed.refreshToken)
            store.edit { it[KEY_REFRESH_TOKEN] = stored }
        }
        refreshed.idToken
    }

    fun syncProfileIfNeeded() {
        if (profileSynced || _user.value == null) return
        scope.launch {
            initReady.await()
            refreshProfileInternal()
        }
    }

    private suspend fun refreshProfileInternal() {
        profileMutex.withLock {
            if (profileSynced) return
            val current = _user.value ?: return
            val fetchedDto = runCatchingSuspend {
                val token = getValidToken(false)
                withContext(Dispatchers.IO) {
                    val resp = OrchNetwork.publicKtor.get("${BuildConfig.CLOUD_API_URL.trimEnd('/')}/v1/auth/me") {
                        header(HttpHeaders.Authorization, "Bearer $token")
                    }
                    if (resp.status.value !in 200..299) {
                        throw apiError(resp.status.value, "Failed to sync profile")
                    }
                    resp.body<AuthUserDto>()
                }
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
                persistUserProfile(fetched)
                _user.value = fetched
            }
            profileSynced = true
        }
    }

    fun signOut() {
        scope.launch { clearSession() }
    }

    private suspend fun readPrefs(): Preferences =
        store.data.catch {
            if (it is IOException) emit(emptyPreferences()) else throw it
        }.first()

    private suspend fun clearCorruptedCredentials() {
        store.edit { it.clear() }
    }

    private suspend fun persistPendingPkce(attempt: PendingPkce) {
        val encVerifier = encryptToken(attempt.codeVerifier)
        store.edit { prefs ->
            prefs[KEY_PKCE_VERIFIER] = encVerifier
            prefs[KEY_PKCE_STATE] = attempt.state
        }
    }

    private suspend fun consumePersistedPkce(): PendingPkce? {
        val prefs = readPrefs()
        val encVerifier = prefs[KEY_PKCE_VERIFIER] ?: return null
        val state = prefs[KEY_PKCE_STATE] ?: return null
        val verifier = try {
            decryptToken(encVerifier).takeIf { it.isNotBlank() }
        } catch (err: GeneralSecurityException) {
            Sentry.captureException(err)
            null
        } catch (err: IllegalArgumentException) {
            Sentry.captureException(err)
            null
        } ?: return null
        return PendingPkce(codeVerifier = verifier, state = state)
    }

    private suspend fun clearPendingPkce() {
        store.edit { prefs ->
            prefs.remove(KEY_PKCE_VERIFIER)
            prefs.remove(KEY_PKCE_STATE)
        }
    }

    private suspend fun persistSession(refreshToken: String, user: AuthUser) {
        val storedToken = encryptToken(refreshToken)
        store.edit { prefs ->
            prefs[KEY_REFRESH_TOKEN] = storedToken
            prefs[KEY_UID] = user.id
            if (user.email != null) prefs[KEY_EMAIL] = user.email else prefs.remove(KEY_EMAIL)
            if (user.displayName != null) prefs[KEY_NAME] = user.displayName else prefs.remove(KEY_NAME)
            if (user.photoUrl != null) prefs[KEY_PHOTO_URL] = user.photoUrl else prefs.remove(KEY_PHOTO_URL)
            prefs.remove(KEY_PKCE_VERIFIER)
            prefs.remove(KEY_PKCE_STATE)
        }
    }

    private suspend fun persistUserProfile(user: AuthUser) {
        store.edit { prefs ->
            if (prefs[KEY_UID] != user.id) return@edit
            if (user.email != null) prefs[KEY_EMAIL] = user.email else prefs.remove(KEY_EMAIL)
            if (user.displayName != null) prefs[KEY_NAME] = user.displayName else prefs.remove(KEY_NAME)
            if (user.photoUrl != null) prefs[KEY_PHOTO_URL] = user.photoUrl else prefs.remove(KEY_PHOTO_URL)
        }
    }

    private suspend fun clearSession() {
        cachedIdToken = null
        cachedTokenExpiresAtMs = 0L
        pendingPkce = null
        profileSynced = false
        onSessionResetListener?.invoke()
        store.edit { it.clear() }
        _user.value = null
        _signingIn.value = false
    }

    private fun isTokenFresh(): Boolean =
        cachedTokenExpiresAtMs - System.currentTimeMillis() > REFRESH_SKEW_MS

    private fun computeExpiresAtMs(expiresInSecs: Long): Long =
        System.currentTimeMillis() + expiresInSecs.coerceAtLeast(60L) * 1000L

    private fun encryptToken(plain: String): String {
        val encrypted = aead.encrypt(plain.toByteArray(Charsets.UTF_8), TINK_AAD)
        return Base64.encodeToString(encrypted, Base64.NO_WRAP)
    }

    private fun decryptToken(encoded: String): String {
        val cipher = Base64.decode(encoded, Base64.NO_WRAP)
        return String(aead.decrypt(cipher, TINK_AAD), Charsets.UTF_8)
    }

    companion object {
        private const val CALLBACK_URI = "orch://auth-callback"
        private const val TINK_KEYSET_NAME = "orch_auth_tink_keyset"
        private const val TINK_PREF_FILE = "orch_auth_tink_prefs"
        private const val TINK_MASTER_KEY_URI = "android-keystore://orch_auth_master_key"
        private const val REFRESH_SKEW_MS = 60_000L
        private val TINK_AAD = "orch_auth_v2".toByteArray(Charsets.UTF_8)

        private val KEY_REFRESH_TOKEN = stringPreferencesKey("refresh_token_tink")
        private val KEY_UID = stringPreferencesKey("user_id")
        private val KEY_EMAIL = stringPreferencesKey("user_email")
        private val KEY_NAME = stringPreferencesKey("user_display_name")
        private val KEY_PHOTO_URL = stringPreferencesKey("user_photo_url")
        private val KEY_PKCE_VERIFIER = stringPreferencesKey("pkce_verifier_tink")
        private val KEY_PKCE_STATE = stringPreferencesKey("pkce_state")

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

        private fun buildSigninUrl(
            webBase: String,
            platform: String,
            redirectUri: String,
            codeChallenge: String,
            state: String
        ): String = webBase.trimEnd('/').toUri().buildUpon()
            .appendPath("signin")
            .appendQueryParameter("platform", platform)
            .appendQueryParameter("redirect_uri", redirectUri)
            .appendQueryParameter("code_challenge", codeChallenge)
            .appendQueryParameter("state", state)
            .build()
            .toString()

        @Volatile
        private var instance: AuthManager? = null

        fun get(context: Context): AuthManager =
            instance ?: synchronized(this) {
                instance ?: AuthManager(context.applicationContext).also { instance = it }
            }
    }
}
