package com.orch.app

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.AuthManager
import com.orch.app.data.AuthUser
import com.orch.app.ui.OrchApp
import com.orch.app.ui.auth.AuthScreen
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.update.UpdateDialog
import com.orch.app.update.UpdateViewModel
import io.sentry.Sentry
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
        if (savedInstanceState == null) {
            dispatchDeepLink(intent)
        }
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
        intent.data = null
        if (authManager.handleAuthCallback(uri)) return
        deepLinks.trySend(uri)
    }
}

private enum class RootStage { Splash, Auth, Workspace }

private class UserViewModelScope : ViewModel(), ViewModelStoreOwner {
    override val viewModelStore = ViewModelStore()

    fun reset() {
        viewModelStore.clear()
    }

    override fun onCleared() {
        viewModelStore.clear()
    }
}

@Composable
private fun AppRoot(
    authManager: AuthManager,
    deepLinks: Flow<Uri>
) {
    val userScope: UserViewModelScope = viewModel()
    val updates: UpdateViewModel = viewModel()
    val update by updates.dialog.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_START) {
        updates.onForeground()
        authManager.syncProfileIfNeeded()
    }
    val initialized by authManager.initialized.collectAsStateWithLifecycle()
    val user by authManager.user.collectAsStateWithLifecycle()
    val signingIn by authManager.signingIn.collectAsStateWithLifecycle()
    val authError by authManager.error.collectAsStateWithLifecycle()
    var lastWorkspaceUser by remember { mutableStateOf<AuthUser?>(null) }

    if (user != null) {
        lastWorkspaceUser = user
    }

    LaunchedEffect(user?.id) {
        Sentry.setUser(user?.let { User().apply { id = it.id } })
    }

    val stage = when {
        !initialized -> RootStage.Splash
        user == null -> RootStage.Auth
        else -> RootStage.Workspace
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        Crossfade(
            targetState = stage,
            animationSpec = tween(durationMillis = 280),
            label = "appRootStage"
        ) { currentStage ->
            when (currentStage) {
                RootStage.Splash -> OrchSplashScreen()
                RootStage.Auth -> {
                    AuthScreen(
                        isLoading = signingIn,
                        errorMessage = authError,
                        onSignIn = { ctx -> authManager.startSignIn(ctx) }
                    )
                }
                RootStage.Workspace -> {
                    val current = user ?: lastWorkspaceUser ?: return@Crossfade
                    DisposableEffect(current.id) {
                        onDispose {
                            if (authManager.user.value?.id != current.id) {
                                userScope.reset()
                            }
                        }
                    }
                    key(current.id) {
                        OrchApp(
                            authManager = authManager,
                            viewModelStoreOwner = userScope,
                            userId = current.id,
                            userName = current.displayName,
                            userEmail = current.email,
                            userPhotoUrl = current.photoUrl,
                            deepLinks = deepLinks,
                            onLatestRelease = updates::onBootstrapRelease
                        )
                    }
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

@Composable
private fun OrchSplashScreen() {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .obsidianAmbientBackdrop(intensity = 0.85f)
    ) {
        Image(
            painter = painterResource(id = R.drawable.ic_orch_logo),
            contentDescription = stringResource(R.string.app_name),
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(OrchDimens.BrandLogoSize)
        )
    }
}
