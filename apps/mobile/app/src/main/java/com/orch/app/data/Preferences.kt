package com.orch.app.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.orch.app.ui.theme.ThemeMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import com.orch.app.model.ThinkingLevel
import java.io.IOException
import java.util.Locale

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore("orch_preferences")

class OrchPreferences(context: Context) {
    private val store = context.applicationContext.dataStore

    fun modelId(userId: String): Flow<String> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { it[userModelKey(userId)].orEmpty() }

    fun thinkingEffort(userId: String): Flow<ThinkingLevel?> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { prefs ->
            val raw = prefs[userThinkingEffortKey(userId)]?.trim()
            ThinkingLevel.entries.firstOrNull { it.name.equals(raw, ignoreCase = true) }
        }

    fun activeWorkspaceUri(userId: String): Flow<String?> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { it[userWorkspaceKey(userId)]?.takeIf { value -> value.isNotBlank() } }

    val themeMode: Flow<ThemeMode> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { ThemeMode.fromKey(it[THEME_MODE]) }

    suspend fun setThemeMode(mode: ThemeMode) {
        store.edit { it[THEME_MODE] = mode.key }
    }

    suspend fun setModelId(userId: String, id: String) {
        store.edit { it[userModelKey(userId)] = id }
    }

    suspend fun setThinkingEffort(userId: String, effort: ThinkingLevel) {
        store.edit { it[userThinkingEffortKey(userId)] = effort.name.lowercase(Locale.ROOT) }
    }

    suspend fun setActiveWorkspaceUri(userId: String, workspaceUri: String?) {
        val key = userWorkspaceKey(userId)
        store.edit { prefs ->
            if (workspaceUri.isNullOrBlank()) prefs.remove(key)
            else prefs[key] = workspaceUri
        }
    }

    suspend fun setPendingPkce(codeVerifier: String, state: String) {
        store.edit { prefs ->
            prefs[PKCE_VERIFIER] = codeVerifier
            prefs[PKCE_STATE] = state
            prefs[PKCE_CREATED_AT] = System.currentTimeMillis().toString()
        }
    }

    suspend fun consumePendingPkce(maxAgeMs: Long = PKCE_TTL_MS): Pair<String, String>? {
        var result: Pair<String, String>? = null
        val now = System.currentTimeMillis()
        store.edit { prefs ->
            val verifier = prefs[PKCE_VERIFIER]
            val state = prefs[PKCE_STATE]
            val createdAt = prefs[PKCE_CREATED_AT]?.toLongOrNull()
            prefs.remove(PKCE_VERIFIER)
            prefs.remove(PKCE_STATE)
            prefs.remove(PKCE_CREATED_AT)
            val fresh = createdAt != null && now - createdAt in 0L..maxAgeMs
            if (fresh && !verifier.isNullOrBlank() && !state.isNullOrBlank()) {
                result = verifier to state
            }
        }
        return result
    }

    suspend fun clearPendingPkce() {
        store.edit { prefs ->
            prefs.remove(PKCE_VERIFIER)
            prefs.remove(PKCE_STATE)
            prefs.remove(PKCE_CREATED_AT)
        }
    }

    private companion object {
        const val PKCE_TTL_MS = 10 * 60 * 1000L
        fun userModelKey(userId: String) = stringPreferencesKey("default_model:$userId")
        fun userThinkingEffortKey(userId: String) = stringPreferencesKey("thinking_effort:$userId")
        fun userWorkspaceKey(userId: String) = stringPreferencesKey("active_workspace_uri:$userId")
        val THEME_MODE = stringPreferencesKey("theme_mode")
        val PKCE_VERIFIER = stringPreferencesKey("pkce_code_verifier")
        val PKCE_STATE = stringPreferencesKey("pkce_state")
        val PKCE_CREATED_AT = stringPreferencesKey("pkce_created_at")
    }
}
