package com.orch.app.data

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.orch.app.BuildConfig
import com.orch.app.ui.components.openOAuthBrowser
import io.sentry.Sentry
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
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.orch.app.data.OrchHttp.await
import com.orch.app.protocol.AuthExchangeRequest
import com.orch.app.protocol.AuthExchangeResponse
import com.orch.app.protocol.FirebaseRefreshResponse
import kotlinx.serialization.Serializable
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private val Context.authDataStore: DataStore<Preferences> by preferencesDataStore("orch_auth")

private data class PkceChallenge(
    val codeVerifier: String,
    val codeChallenge: String,
    val state: String
)

@Serializable
private data class JwtPayload(
    val exp: Long? = null
)

data class AuthUser(
    val id: String,
    val email: String?,
    val displayName: String?,
    val avatarUrl: String?
)

class AuthManager private constructor(context: Context) {
    private val appContext = context.applicationContext
    private val store = appContext.authDataStore
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val tokenMutex = Mutex()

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
    private var pendingPkce: Pair<PkceChallenge, Long>? = null

    init {
        scope.launch {
            val prefs = store.data.catch {
                if (it is IOException) emit(emptyPreferences()) else throw it
            }.first()
            val uid = prefs[KEY_UID]
            val rawRefresh = prefs[KEY_REFRESH_TOKEN]
            val refresh = rawRefresh?.let(::decryptToken)
            if (!uid.isNullOrBlank() && !refresh.isNullOrBlank()) {
                if (!rawRefresh.startsWith(ENC_PREFIX)) {
                    encryptToken(refresh)?.let { enc ->
                        store.edit { it[KEY_REFRESH_TOKEN] = enc }
                    }
                }
                _user.value = AuthUser(
                    id = uid,
                    email = prefs[KEY_EMAIL],
                    displayName = prefs[KEY_NAME],
                    avatarUrl = prefs[KEY_AVATAR]
                )
            }
            _initialized.value = true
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
            pendingPkce = pkce to SystemClock.elapsedRealtime()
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
            _signingIn.value = false
            _error.value = err
            return true
        }
        val code = uri.getQueryParameter("code")
        val state = uri.getQueryParameter("state")
        val attempt = pendingPkce
        pendingPkce = null
        if (attempt == null || SystemClock.elapsedRealtime() - attempt.second > PKCE_WINDOW_MS) {
            _error.value = "This sign-in link has expired. Please try again."
            return true
        }
        if (state.isNullOrBlank() || state != attempt.first.state || code.isNullOrBlank()) {
            _error.value = "Sign-in verification failed. Please try again."
            return true
        }
        _error.value = null
        _signingIn.value = true
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    exchangeCode(
                        gatewayBase = BuildConfig.GCP_FUNCTIONS_URL,
                        code = code,
                        codeVerifier = attempt.first.codeVerifier
                    )
                }
            }.onSuccess { res ->
                cachedIdToken = res.idToken
                persistSession(res.refreshToken, res.user)
                _user.value = res.user
                _signingIn.value = false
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
        val prefs = store.data.catch {
            if (it is IOException) emit(emptyPreferences()) else throw it
        }.first()
        val refreshToken = prefs[KEY_REFRESH_TOKEN]
            ?.let(::decryptToken)
            ?.takeIf { it.isNotBlank() }
            ?: throw ApiError(401, "Authentication required.", "unauthenticated")
        val apiKey = BuildConfig.FIREBASE_API_KEY
        if (apiKey.isBlank()) {
            throw ApiError(500, "Authentication configuration is missing.", "misconfigured")
        }
        val refreshed = try {
            withContext(Dispatchers.IO) { refreshToken(apiKey, refreshToken) }
        } catch (err: ApiError) {
            if (err.status == 400 && FATAL_REFRESH_CODES.any { err.message.contains(it) }) {
                clearSession()
            }
            throw err
        }
        cachedIdToken = refreshed.idToken
        if (refreshed.refreshToken.isNotBlank() && refreshed.refreshToken != refreshToken) {
            val stored = encryptToken(refreshed.refreshToken) ?: refreshed.refreshToken
            store.edit { it[KEY_REFRESH_TOKEN] = stored }
        }
        refreshed.idToken
    }

    private data class ExchangePayload(
        val idToken: String,
        val refreshToken: String,
        val user: AuthUser
    )

    private data class RefreshPayload(
        val idToken: String,
        val refreshToken: String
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
        return OrchHttp.client.newCall(req).await().use { resp ->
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
                    avatarUrl = decoded.user.photoUrl?.takeIf { it.isNotBlank() }
                )
            )
        }
    }

    private suspend fun refreshToken(apiKey: String, refreshToken: String): RefreshPayload {
        val url = "https://securetoken.googleapis.com/v1/token?key=$apiKey"
        val form = FormBody.Builder()
            .add("grant_type", "refresh_token")
            .add("refresh_token", refreshToken)
            .build()
        val req = Request.Builder().url(url).post(form).build()
        return OrchHttp.client.newCall(req).await().use { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            val decoded = OrchJson.decodeFromString<FirebaseRefreshResponse>(raw)
            RefreshPayload(
                idToken = decoded.idToken,
                refreshToken = decoded.refreshToken
            )
        }
    }

    fun signOut() {
        scope.launch { clearSession() }
    }

    private suspend fun persistSession(refreshToken: String, user: AuthUser) {
        val storedToken = encryptToken(refreshToken) ?: refreshToken
        store.edit { prefs ->
            prefs[KEY_REFRESH_TOKEN] = storedToken
            prefs[KEY_UID] = user.id
            if (user.email != null) prefs[KEY_EMAIL] = user.email else prefs.remove(KEY_EMAIL)
            if (user.displayName != null) prefs[KEY_NAME] = user.displayName else prefs.remove(KEY_NAME)
            if (user.avatarUrl != null) prefs[KEY_AVATAR] = user.avatarUrl else prefs.remove(KEY_AVATAR)
        }
    }

    private suspend fun clearSession() {
        cachedIdToken = null
        pendingPkce = null
        store.edit { it.clear() }
        _user.value = null
        _signingIn.value = false
    }

    private fun isTokenFresh(token: String): Boolean {
        val exp = jwtExpirySecs(token) ?: return false
        val now = System.currentTimeMillis() / 1000L
        return exp - now > REFRESH_SKEW_SECS
    }

    private fun generatePkce(): PkceChallenge {
        val rng = SecureRandom()
        val verifierBytes = ByteArray(32).also(rng::nextBytes)
        val stateBytes = ByteArray(16).also(rng::nextBytes)
        val flags = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        val codeVerifier = Base64.encodeToString(verifierBytes, flags)
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(codeVerifier.toByteArray(Charsets.US_ASCII))
        return PkceChallenge(
            codeVerifier = codeVerifier,
            codeChallenge = Base64.encodeToString(digest, flags),
            state = Base64.encodeToString(stateBytes, flags)
        )
    }

    private fun buildSigninUrl(
        webBase: String,
        platform: String,
        redirectUri: String,
        codeChallenge: String,
        state: String
    ): String {
        val base = webBase.trimEnd('/')
        return "$base/signin".toHttpUrl().newBuilder()
            .addQueryParameter("platform", platform)
            .addQueryParameter("redirect_uri", redirectUri)
            .addQueryParameter("code_challenge", codeChallenge)
            .addQueryParameter("state", state)
            .build()
            .toString()
    }

    private fun jwtExpirySecs(token: String): Long? = runCatching {
        val parts = token.split('.')
        if (parts.size < 2) return null
        val decoded = Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        OrchJson.decodeFromString<JwtPayload>(String(decoded, Charsets.UTF_8)).exp
    }.getOrNull()

    private fun getOrCreateSecretKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getEntry(KEYSTORE_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey?.let { return it }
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
        if (!stored.startsWith(ENC_PREFIX)) return stored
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
        private const val PKCE_WINDOW_MS = 600_000L
        private const val REFRESH_SKEW_SECS = 300L
        private val FATAL_REFRESH_CODES = listOf(
            "INVALID_REFRESH_TOKEN",
            "TOKEN_EXPIRED",
            "USER_DISABLED",
            "USER_NOT_FOUND"
        )
        private val KEY_REFRESH_TOKEN = stringPreferencesKey("refresh_token")
        private val KEY_UID = stringPreferencesKey("uid")
        private val KEY_EMAIL = stringPreferencesKey("email")
        private val KEY_NAME = stringPreferencesKey("name")
        private val KEY_AVATAR = stringPreferencesKey("avatar")

        @Volatile
        private var instance: AuthManager? = null

        fun get(context: Context): AuthManager =
            instance ?: synchronized(this) {
                instance ?: AuthManager(context.applicationContext).also { instance = it }
            }
    }
}
