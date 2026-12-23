package com.orch.app.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.ui.theme.ThemeMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import java.io.IOException

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore("orch_preferences")

class OrchPreferences(context: Context) {
    private val store = context.applicationContext.dataStore

    val modelId: Flow<String> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { it[MODEL].orEmpty() }

    val thinkingEffort: Flow<ThinkingLevel?> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { prefs ->
            val raw = prefs[THINKING_EFFORT]
            ThinkingLevel.entries.firstOrNull { it.value == raw }
        }

    val activeWorkspaceUri: Flow<String?> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { it[ACTIVE_WORKSPACE_URI]?.takeIf { value -> value.isNotBlank() } }

    val themeMode: Flow<ThemeMode> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { ThemeMode.fromKey(it[THEME_MODE]) }

    suspend fun setThemeMode(mode: ThemeMode) {
        store.edit { it[THEME_MODE] = mode.key }
    }

    suspend fun setModelId(id: String) {
        store.edit { it[MODEL] = id }
    }

    suspend fun setThinkingEffort(effort: ThinkingLevel) {
        store.edit { it[THINKING_EFFORT] = effort.value }
    }

    suspend fun setActiveWorkspaceUri(workspaceUri: String?) {
        store.edit { prefs ->
            if (workspaceUri.isNullOrBlank()) prefs.remove(ACTIVE_WORKSPACE_URI)
            else prefs[ACTIVE_WORKSPACE_URI] = workspaceUri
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
        val MODEL = stringPreferencesKey("default_model")
        val THINKING_EFFORT = stringPreferencesKey("thinking_effort")
        val ACTIVE_WORKSPACE_URI = stringPreferencesKey("active_workspace_uri")
        val THEME_MODE = stringPreferencesKey("theme_mode")
        val PKCE_VERIFIER = stringPreferencesKey("pkce_code_verifier")
        val PKCE_STATE = stringPreferencesKey("pkce_state")
        val PKCE_CREATED_AT = stringPreferencesKey("pkce_created_at")
    }
}
