package com.orch.app.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.orch.app.protocol.model.ThinkingLevel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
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

    val activeProjectId: Flow<String?> = store.data
        .catch { if (it is IOException) emit(emptyPreferences()) else throw it }
        .map { it[ACTIVE_PROJECT_ID]?.takeIf { value -> value.isNotBlank() } }

    suspend fun setModelId(id: String) {
        store.edit { it[MODEL] = id }
    }

    suspend fun setThinkingEffort(effort: ThinkingLevel) {
        store.edit { it[THINKING_EFFORT] = effort.value }
    }

    suspend fun setActiveProjectId(projectId: String?) {
        store.edit { prefs ->
            if (projectId.isNullOrBlank()) prefs.remove(ACTIVE_PROJECT_ID)
            else prefs[ACTIVE_PROJECT_ID] = projectId
        }
    }

    suspend fun setPendingPkce(codeVerifier: String, state: String) {
        store.edit { prefs ->
            prefs[PKCE_VERIFIER] = codeVerifier
            prefs[PKCE_STATE] = state
        }
    }

    suspend fun consumePendingPkce(): Pair<String, String>? {
        var result: Pair<String, String>? = null
        store.edit { prefs ->
            val verifier = prefs[PKCE_VERIFIER]
            val state = prefs[PKCE_STATE]
            prefs.remove(PKCE_VERIFIER)
            prefs.remove(PKCE_STATE)
            if (!verifier.isNullOrBlank() && !state.isNullOrBlank()) {
                result = verifier to state
            }
        }
        return result
    }

    suspend fun clearPendingPkce() {
        store.edit { prefs ->
            prefs.remove(PKCE_VERIFIER)
            prefs.remove(PKCE_STATE)
        }
    }

    private companion object {
        val MODEL = stringPreferencesKey("default_model")
        val THINKING_EFFORT = stringPreferencesKey("thinking_effort")
        val ACTIVE_PROJECT_ID = stringPreferencesKey("active_project_id")
        val PKCE_VERIFIER = stringPreferencesKey("pkce_code_verifier")
        val PKCE_STATE = stringPreferencesKey("pkce_state")
    }
}
