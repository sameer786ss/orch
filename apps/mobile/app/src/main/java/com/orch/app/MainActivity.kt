package com.orch.app

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.AuthManager
import com.orch.app.ui.OrchApp
import com.orch.app.ui.UserScope
import com.orch.app.ui.auth.AuthScreen
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.update.UpdateDialog
import com.orch.app.update.UpdateViewModel
import io.sentry.Sentry
import io.sentry.compose.SentryTraced
import io.sentry.protocol.User
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow

class MainActivity : ComponentActivity() {
    private val deepLinks = Channel<Uri>(Channel.BUFFERED)
    private lateinit var authManager: AuthManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        authManager = AuthManager.get(applicationContext)
        dispatchDeepLink(intent)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
        )
        setContent {
            OrchTheme {
                AppRoot(
                    authManager = authManager,
                    deepLinks = remember { deepLinks.receiveAsFlow() }
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        dispatchDeepLink(intent)
    }

    private fun dispatchDeepLink(intent: Intent?) {
        val uri = intent?.data ?: return
        if (!uri.scheme.equals("orch", ignoreCase = true)) return
        if (authManager.handleAuthCallback(uri)) return
        deepLinks.trySend(uri)
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun AppRoot(
    authManager: AuthManager,
    deepLinks: Flow<Uri>
) {
    val userScope: UserScope = viewModel()
    val updates: UpdateViewModel = viewModel()
    val update by updates.dialog.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_START) { updates.check() }
    val initialized by authManager.initialized.collectAsStateWithLifecycle()
    val user by authManager.user.collectAsStateWithLifecycle()
    val signingIn by authManager.signingIn.collectAsStateWithLifecycle()
    val authError by authManager.error.collectAsStateWithLifecycle()

    LaunchedEffect(user?.id) {
        Sentry.setUser(user?.let { User().apply { id = it.id } })
    }

    when {
        !initialized -> OrchCenteredSpinner()
        user == null -> {
            LaunchedEffect(Unit) {
                userScope.reset()
                Sentry.reportFullyDisplayed()
            }
            SentryTraced(tag = "auth_screen") {
                AuthScreen(
                    isLoading = signingIn,
                    errorMessage = authError,
                    onSignIn = { ctx -> authManager.startSignIn(ctx) }
                )
            }
        }
        else -> {
            val current = user!!
            key(current.id) {
                SentryTraced(tag = "orch_workspace") {
                    OrchApp(
                        authManager = authManager,
                        userScope = userScope,
                        userId = current.id,
                        userName = current.displayName,
                        userEmail = current.email,
                        deepLinks = deepLinks
                    )
                }
            }
        }
    }

    UpdateDialog(
        state = update,
        onDownload = updates::startDownload,
        onRestart = updates::install,
        onRetry = updates::retry,
        onLater = updates::later
    )
}
