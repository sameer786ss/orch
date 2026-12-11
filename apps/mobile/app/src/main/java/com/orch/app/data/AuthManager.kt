package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.orch.app.BuildConfig
import com.orch.app.data.OrchHttp.executeCancellable
import com.orch.app.protocol.AuthExchangeRequest
import com.orch.app.protocol.AuthExchangeResponse
import com.orch.app.protocol.AuthRefreshRequest
import com.orch.app.protocol.AuthRefreshResponse
import com.orch.app.protocol.AuthUserDto
import com.orch.app.ui.components.openOAuthBrowser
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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import uniffi.orch_client_core.buildSigninUrl
import uniffi.orch_client_core.generatePkce
import uniffi.orch_client_core.jwtExpirySecs
import java.io.IOException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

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

class AuthManager private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val store = appContext.authDataStore
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val tokenMutex = Mutex()
    private val profileMutex = Mutex()
    private val initReady = CompletableDeferred<Unit>()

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
    private var pendingPkce: PendingPkce? = null
    @Volatile
    private var profileSynced = false

    init {
        scope.launch {
            var signedIn = false
            try {
                val prefs = readPrefs()
                val uid = prefs[KEY_UID]
                val refresh = prefs[KEY_REFRESH_TOKEN]?.let(::decryptToken)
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

    fun startSignIn(context: Context) {
        _error.value = null
        runCatching {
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
        }.onFailure { err ->
            Sentry.captureException(err)
            _error.value = err.localizedMessage ?: "Unable to start sign-in."
        }
    }

    fun handleAuthCallback(uri: Uri): Boolean {
        if (!uri.scheme.equals("orch", ignoreCase = true) ||
            !uri.host.equals("auth-callback", ignoreCase = true)
        ) {
            return false
        }
        val err = uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error")
        if (!err.isNullOrBlank()) {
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
                _signingIn.value = false
                _error.value = "Sign-in verification failed. Please try again."
                return@launch
            }
            runCatchingSuspend {
                withContext(Dispatchers.IO) {
                    exchangeCode(
                        gatewayBase = BuildConfig.GCP_FUNCTIONS_URL,
                        code = code,
                        codeVerifier = attempt.codeVerifier
                    )
                }
            }.onSuccess { res ->
                val persisted = runCatchingSuspend {
                    persistSession(res.refreshToken, res.user)
                }
                if (persisted.isSuccess) {
                    cachedIdToken = res.idToken
                    profileSynced = true
                    _user.value = res.user
                    _signingIn.value = false
                } else {
                    val persistErr = persisted.exceptionOrNull()
                    if (persistErr != null) Sentry.captureException(persistErr)
                    _signingIn.value = false
                    _error.value = "Unable to securely save your sign-in session. Please try again."
                }
            }.onFailure { failure ->
                Sentry.captureException(failure)
                _signingIn.value = false
                _error.value = failure.toApiError().message
            }
        }
        return true
    }

    suspend fun getValidToken(forceRefresh: Boolean = false): String = tokenMutex.withLock {
        val current = cachedIdToken
        if (!forceRefresh && !current.isNullOrBlank() && isTokenFresh(current)) {
            return current
        }
        val prefs = readPrefs()
        val refreshToken = prefs[KEY_REFRESH_TOKEN]
            ?.let(::decryptToken)
            ?.takeIf { it.isNotBlank() }
            ?: throw ApiError(401, "Authentication required.", "unauthenticated")
        val refreshed = try {
            withContext(Dispatchers.IO) { refreshToken(BuildConfig.GCP_FUNCTIONS_URL, refreshToken) }
        } catch (err: ApiError) {
            if (err.status == 401) {
                clearSession()
            }
            throw err
        }
        cachedIdToken = refreshed.idToken
        if (refreshed.refreshToken.isNotBlank() && refreshed.refreshToken != refreshToken) {
            encryptToken(refreshed.refreshToken)?.let { stored ->
                store.edit { it[KEY_REFRESH_TOKEN] = stored }
            }
        }
        refreshed.idToken
    }

    private data class ExchangePayload(
        val idToken: String,
        val refreshToken: String,
        val user: AuthUser
    )

    private suspend fun exchangeCode(
        gatewayBase: String,
        code: String,
        codeVerifier: String
    ): ExchangePayload {
        val url = "${gatewayBase.trimEnd('/')}/auth/exchange"
        val jsonBody = OrchJson
            .encodeToString(AuthExchangeRequest(code = code, codeVerifier = codeVerifier))
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder().url(url).post(jsonBody).build()
        return OrchHttp.client.executeCancellable(req) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            val decoded = OrchJson.decodeFromString<AuthExchangeResponse>(raw)
            ExchangePayload(
                idToken = decoded.idToken,
                refreshToken = decoded.refreshToken,
                user = AuthUser(
                    id = decoded.user.id,
                    email = decoded.user.email?.takeIf { it.isNotBlank() },
                    displayName = decoded.user.displayName?.takeIf { it.isNotBlank() },
                    photoUrl = decoded.user.photoUrl?.trim()?.takeIf { it.isNotEmpty() }
                )
            )
        }
    }

    private suspend fun refreshToken(gatewayBase: String, refreshToken: String): AuthRefreshResponse {
        val url = "${gatewayBase.trimEnd('/')}/auth/refresh"
        val jsonBody = OrchJson
            .encodeToString(AuthRefreshRequest(refreshToken = refreshToken))
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder().url(url).post(jsonBody).build()
        return OrchHttp.client.executeCancellable(req) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            OrchJson.decodeFromString(raw)
        }
    }

    private suspend fun fetchUserProfile(gatewayBase: String, idToken: String): AuthUser {
        val url = "${gatewayBase.trimEnd('/')}/auth/me"
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $idToken")
            .get()
            .build()
        return OrchHttp.client.executeCancellable(req) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            val decoded = OrchJson.decodeFromString<AuthUserDto>(raw)
            AuthUser(
                id = decoded.id,
                email = decoded.email?.takeIf { it.isNotBlank() },
                displayName = decoded.displayName?.takeIf { it.isNotBlank() },
                photoUrl = decoded.photoUrl?.trim()?.takeIf { it.isNotEmpty() }
            )
        }
    }

    fun syncProfileIfNeeded() {
        if (profileSynced || _user.value == null) return
        scope.launch {
            initReady.await()
            refreshProfileInternal()
        }
    }

    private suspend fun refreshProfileInternal() = profileMutex.withLock {
        if (profileSynced) return
        val current = _user.value ?: return
        val token = runCatchingSuspend { getValidToken() }.getOrNull() ?: return
        val fetched = runCatchingSuspend {
            withContext(Dispatchers.IO) {
                try {
                    fetchUserProfile(BuildConfig.GCP_FUNCTIONS_URL, token)
                } catch (err: ApiError) {
                    if (err.status == 401) {
                        val fresh = getValidToken(forceRefresh = true)
                        fetchUserProfile(BuildConfig.GCP_FUNCTIONS_URL, fresh)
                    } else {
                        throw err
                    }
                }
            }
        }.getOrNull() ?: return
        if (_user.value?.id != current.id || fetched.id != current.id) return
        if (fetched != current) {
            persistUserProfile(fetched)
            _user.value = fetched
        }
        profileSynced = true
    }

    fun signOut() {
        scope.launch { clearSession() }
    }

    private suspend fun readPrefs(): Preferences =
        store.data.catch {
            if (it is IOException) emit(emptyPreferences()) else throw it
        }.first()

    private suspend fun persistPendingPkce(attempt: PendingPkce) {
        val encVerifier = encryptToken(attempt.codeVerifier) ?: return
        runCatchingSuspend {
            store.edit { prefs ->
                prefs[KEY_PKCE_VERIFIER] = encVerifier
                prefs[KEY_PKCE_STATE] = attempt.state
            }
        }
    }

    private suspend fun consumePersistedPkce(): PendingPkce? {
        val prefs = readPrefs()
        val encVerifier = prefs[KEY_PKCE_VERIFIER] ?: return null
        val state = prefs[KEY_PKCE_STATE] ?: return null
        val verifier = decryptToken(encVerifier)?.takeIf { it.isNotBlank() } ?: return null
        return PendingPkce(codeVerifier = verifier, state = state)
    }

    private suspend fun clearPendingPkce() {
        runCatchingSuspend {
            store.edit { prefs ->
                prefs.remove(KEY_PKCE_VERIFIER)
                prefs.remove(KEY_PKCE_STATE)
            }
        }
    }

    private suspend fun persistSession(refreshToken: String, user: AuthUser) {
        val storedToken = encryptToken(refreshToken)
            ?: throw IllegalStateException("Failed to encrypt refresh token.")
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
        pendingPkce = null
        profileSynced = false
        store.edit { it.clear() }
        _user.value = null
        _signingIn.value = false
    }

    private fun isTokenFresh(token: String): Boolean {
        val exp = jwtExpirySecs(token) ?: return false
        val now = System.currentTimeMillis() / 1000L
        return exp - now > REFRESH_SKEW_SECS
    }

    private fun getOrCreateSecretKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = (ks.getEntry(KEYSTORE_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun encryptToken(plain: String): String? = runCatching {
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey())
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val ct = Base64.encodeToString(cipher.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        "$ENC_PREFIX$iv:$ct"
    }.getOrNull()

    private fun decryptToken(stored: String): String? {
        if (!stored.startsWith(ENC_PREFIX)) return null
        return runCatching {
            val payload = stored.removePrefix(ENC_PREFIX)
            val sep = payload.indexOf(':')
            if (sep <= 0) return null
            val iv = Base64.decode(payload.substring(0, sep), Base64.NO_WRAP)
            val ct = Base64.decode(payload.substring(sep + 1), Base64.NO_WRAP)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        }.getOrNull()
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEYSTORE_ALIAS = "orch_auth_token_key"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val ENC_PREFIX = "v1:"
        private const val CALLBACK_URI = "orch://auth-callback"
        private const val REFRESH_SKEW_SECS = 300L
        private val KEY_REFRESH_TOKEN = stringPreferencesKey("refresh_token")
        private val KEY_UID = stringPreferencesKey("uid")
        private val KEY_EMAIL = stringPreferencesKey("email")
        private val KEY_NAME = stringPreferencesKey("name")
        private val KEY_PHOTO_URL = stringPreferencesKey("photo_url")
        private val KEY_PKCE_VERIFIER = stringPreferencesKey("pkce_verifier")
        private val KEY_PKCE_STATE = stringPreferencesKey("pkce_state")

        @Volatile
        private var instance: AuthManager? = null

        fun get(context: Context): AuthManager =
            instance ?: synchronized(this) {
                instance ?: AuthManager(context.applicationContext).also { instance = it }
            }
    }
}
