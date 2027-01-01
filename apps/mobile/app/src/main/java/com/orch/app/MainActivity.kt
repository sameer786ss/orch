package com.orch.app

import android.Manifest
import android.app.UiModeManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.auth.AuthTabColorSchemeParams
import androidx.browser.auth.AuthTabIntent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.AuthManager
import com.orch.app.data.AuthUser
import com.orch.app.data.OrchPreferences
import com.orch.app.notifications.OrchFirebaseMessagingService
import com.orch.app.model.clientConstants
import com.orch.app.data.webAppHost
import com.orch.app.ui.OrchApp
import com.orch.app.ui.auth.AuthScreen
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.ThemeMode
import com.orch.app.update.UpdateSheet
import com.orch.app.update.UpdateState
import com.orch.app.update.UpdateViewModel
import io.sentry.Sentry
import io.sentry.protocol.User
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val connectorCallbacks = Channel<Uri>(Channel.BUFFERED)
    private val openThreadRequests = Channel<String>(Channel.BUFFERED)
    private lateinit var authManager: AuthManager
    private lateinit var preferences: OrchPreferences

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private val authTabLauncher = AuthTabIntent.registerActivityResultLauncher(this) { result ->
        when (result.resultCode) {
            AuthTabIntent.RESULT_OK -> {
                val uri = result.resultUri
                if (uri != null) {
                    authManager.handleAuthCallback(uri)
                } else {
                    authManager.failSignIn("Sign-in response was missing callback parameters.")
                }
            }
            AuthTabIntent.RESULT_CANCELED -> authManager.cancelSignIn()
            else -> authManager.failSignIn("Sign-in verification failed. Please try again.")
        }
    }

    private val connectorTabLauncher = AuthTabIntent.registerActivityResultLauncher(this) { result ->
        when (result.resultCode) {
            AuthTabIntent.RESULT_OK -> result.resultUri?.let { connectorCallbacks.trySend(it) }
            AuthTabIntent.RESULT_CANCELED -> {
                connectorCallbacks.trySend("${clientConstants.defaultWebAppUrl.trimEnd('/')}/oauth/composio?status=cancelled".toUri())
            }
            else -> {
                connectorCallbacks.trySend("${clientConstants.defaultWebAppUrl.trimEnd('/')}/oauth/composio?status=error".toUri())
            }
        }
    }

    private fun authTabIntent(): AuthTabIntent {
        val colors = AuthTabColorSchemeParams.Builder()
            .setToolbarColor(ContextCompat.getColor(this, R.color.orch_background))
            .build()
        return AuthTabIntent.Builder()
            .setDefaultColorSchemeParams(colors)
            .build()
    }

    private fun launchAuthTab(uri: Uri) {
        runCatching {
            authTabIntent().launch(authTabLauncher, uri, webAppHost, "/auth/android-callback")
        }.onFailure {
            authManager.failSignIn("No supported browser found to complete sign-in.")
        }
    }

    private fun launchConnectorTab(url: String) {
        val uri = url.toUri()
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrBlank()) {
            connectorCallbacks.trySend("${clientConstants.defaultWebAppUrl.trimEnd('/')}/oauth/composio?status=error".toUri())
            return
        }
        runCatching {
            authTabIntent().launch(connectorTabLauncher, uri, webAppHost, "/oauth/composio")
        }.onFailure {
            connectorCallbacks.trySend("${clientConstants.defaultWebAppUrl.trimEnd('/')}/oauth/composio?status=error".toUri())
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        authManager = AuthManager.get(applicationContext)
        preferences = authManager.preferences
        if (savedInstanceState == null) {
            requestNotificationPermissionIfNeeded()
            handleIntentThread(intent)
        }
        setContent {
            val themeMode by preferences.themeMode.collectAsStateWithLifecycle(initialValue = ThemeMode.System)
            val darkTheme = when (themeMode) {
                ThemeMode.System -> isSystemInDarkTheme()
                ThemeMode.Light -> false
                ThemeMode.Dark -> true
            }
            DisposableEffect(darkTheme) {
                val barStyle = if (darkTheme) {
                    SystemBarStyle.dark(Color.TRANSPARENT)
                } else {
                    SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
                onDispose {}
            }
            OrchTheme(darkTheme = darkTheme) {
                AppRoot(
                    authManager = authManager,
                    themeMode = themeMode,
                    onThemeModeChange = ::applyThemeMode,
                    connectorCallbacks = remember { connectorCallbacks.receiveAsFlow() },
                    openThreadRequests = remember { openThreadRequests.receiveAsFlow() },
                    onClearPendingEvents = ::drainPendingEvents,
                    onStartSignIn = {
                        lifecycleScope.launch {
                            authManager.createSignInUri()?.let { launchAuthTab(it) }
                        }
                    },
                    onLaunchOAuth = { url -> launchConnectorTab(url) }
                )
            }
        }
    }

    private fun applyThemeMode(mode: ThemeMode) {
        lifecycleScope.launch { preferences.setThemeMode(mode) }
        getSystemService(UiModeManager::class.java)?.setApplicationNightMode(
            when (mode) {
                ThemeMode.System -> UiModeManager.MODE_NIGHT_AUTO
                ThemeMode.Light -> UiModeManager.MODE_NIGHT_NO
                ThemeMode.Dark -> UiModeManager.MODE_NIGHT_YES
            }
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntentThread(intent)
    }

    override fun onDestroy() {
        connectorCallbacks.close()
        openThreadRequests.close()
        super.onDestroy()
    }

    private fun drainPendingEvents() {
        while (connectorCallbacks.tryReceive().isSuccess) {}
        while (openThreadRequests.tryReceive().isSuccess) {}
    }

    private fun handleIntentThread(intent: Intent?) {
        val threadId = intent?.getStringExtra(OrchFirebaseMessagingService.EXTRA_THREAD_ID)
            ?.takeIf { it.isNotBlank() }
            ?: return
        openThreadRequests.trySend(threadId)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

private sealed interface RootStage {
    data object Splash : RootStage
    data object Auth : RootStage
    data class Workspace(val user: AuthUser, val sessionId: Long) : RootStage {
        val sessionKey: String get() = "${user.id}:$sessionId"
    }
}

private class UserViewModelScope : ViewModel() {
    private val stores = HashMap<String, ViewModelStoreOwner>()

    fun ownerFor(sessionKey: String): ViewModelStoreOwner = stores.getOrPut(sessionKey) {
        object : ViewModelStoreOwner {
            override val viewModelStore = ViewModelStore()
        }
    }

    fun release(sessionKey: String) {
        stores.remove(sessionKey)?.viewModelStore?.clear()
    }

    override fun onCleared() {
        stores.values.forEach { it.viewModelStore.clear() }
        stores.clear()
    }
}

@Composable
private fun AppRoot(
    authManager: AuthManager,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    connectorCallbacks: Flow<Uri>,
    openThreadRequests: Flow<String>,
    onClearPendingEvents: () -> Unit,
    onStartSignIn: () -> Unit,
    onLaunchOAuth: (String) -> Unit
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
    var sessionId by rememberSaveable { mutableLongStateOf(0L) }

    LaunchedEffect(user?.id) {
        if (user == null) {
            sessionId += 1
            onClearPendingEvents()
        }
    }

    LaunchedEffect(user?.id, user?.email, user?.displayName) {
        Sentry.setUser(user?.let {
            User().apply {
                id = it.id
                email = it.email
                username = it.displayName
            }
        })
    }

    val motion = MaterialTheme.motionScheme
    val stage = when {
        !initialized -> RootStage.Splash
        user == null -> RootStage.Auth
        else -> RootStage.Workspace(user!!, sessionId)
    }
    val latestActiveKey by rememberUpdatedState((stage as? RootStage.Workspace)?.sessionKey)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surface)
    ) {
        AnimatedContent(
            targetState = stage,
            contentKey = { target ->
                when (target) {
                    RootStage.Splash -> "splash"
                    RootStage.Auth -> "auth"
                    is RootStage.Workspace -> target.sessionKey
                }
            },
            transitionSpec = { fadeIn(motion.defaultEffectsSpec()) togetherWith fadeOut(motion.fastEffectsSpec()) },
            label = "appRootStage"
        ) { currentStage ->
            when (currentStage) {
                RootStage.Splash -> OrchSplashScreen()
                RootStage.Auth -> {
                    AuthScreen(
                        isLoading = signingIn,
                        errorMessage = authError,
                        onSignIn = onStartSignIn
                    )
                }
                is RootStage.Workspace -> {
                    val current = user ?: currentStage.user
                    val sessionKey = currentStage.sessionKey
                    val owner = remember(sessionKey) { userScope.ownerFor(sessionKey) }
                    DisposableEffect(sessionKey) {
                        onDispose {
                            if (latestActiveKey != sessionKey) {
                                userScope.release(sessionKey)
                            }
                        }
                    }
                    key(sessionKey) {
                        OrchApp(
                            updateVisible = update !is UpdateState.Idle,
                            authManager = authManager,
                            viewModelStoreOwner = owner,
                            userId = current.id,
                            userName = current.displayName,
                            userEmail = current.email,
                            userPhotoUrl = current.photoUrl,
                            themeMode = themeMode,
                            onThemeModeChange = onThemeModeChange,
                            connectorCallbacks = connectorCallbacks,
                            openThreadRequests = openThreadRequests,
                            onLaunchOAuth = onLaunchOAuth
                        )
                    }
                }
            }
        }
    }

    UpdateSheet(
        state = update,
        onDownload = updates::startDownload,
        onInstall = updates::install,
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
            .background(MaterialTheme.colorScheme.surface)
    ) {
        Image(
            painter = painterResource(id = R.drawable.ic_orch_logo),
            contentDescription = stringResource(R.string.app_name),
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(72.dp)
        )
    }
}
