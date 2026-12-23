package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchSentry
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import kotlinx.coroutines.flow.Flow

private enum class AppScreen { Home, Chat, Connectors }

@Composable
fun OrchApp(
    authManager: AuthManager,
    viewModelStoreOwner: ViewModelStoreOwner,
    userId: String,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    connectorCallbacks: Flow<Uri>,
    openThreadRequests: Flow<String>,
    onLaunchOAuth: (String) -> Unit
) {
    val context = LocalContext.current
    val application = context.applicationContext as Application
    val vm: OrchViewModel = viewModel(
        viewModelStoreOwner = viewModelStoreOwner,
        key = userId,
        factory = remember(application, authManager) { OrchViewModel.factory(application, authManager) }
    )
    val adaptive = LocalOrchAdaptiveInfo.current
    val isExpanded = adaptive.isExpandedLayout
    val focusManager = LocalFocusManager.current
    val snackbar = remember { SnackbarHostState() }
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var selectedWorkKey by rememberSaveable { mutableStateOf<String?>(null) }
    var screen by rememberSaveable { mutableStateOf(AppScreen.Home) }

    val launchOAuth: (String) -> Unit = remember(onLaunchOAuth, vm) {
        { url ->
            runCatching {
                onLaunchOAuth(url)
            }.onFailure {
                OrchSentry.captureError(it, area = "oauth", action = "open_browser")
                vm.emitNotice("Unable to open browser.")
            }
        }
    }

    LaunchedEffect(screen, sheet) {
        if (screen != AppScreen.Chat) {
            focusManager.clearFocus()
        }
        OrchSentry.addBreadcrumb(
            category = "navigation",
            message = "View changed",
            data = mapOf("screen" to screen.name, "sheet" to sheet.name)
        )
    }

    LaunchedEffect(vm) { vm.notices.collect { snackbar.showSnackbar(it) } }
    LifecycleEventEffect(Lifecycle.Event.ON_START) { vm.setForeground(true) }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { vm.setForeground(false) }
    LaunchedEffect(connectorCallbacks, vm) {
        connectorCallbacks.collect { uri -> vm.onOAuthRedirect(uri) }
    }
    LaunchedEffect(openThreadRequests, vm) {
        openThreadRequests.collect { threadId ->
            sheet = Sheet.None
            selectedWorkKey = null
            vm.workspaceController.closeArtifact()
            vm.chatController.openThread(threadId, force = true)
            screen = AppScreen.Chat
        }
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) {
        vm.chatController.addAttachments(it)
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        vm.chatController.addAttachments(it)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        HomeHost(
            vm = vm,
            userName = userName,
            userEmail = userEmail,
            userPhotoUrl = userPhotoUrl,
            snackbarHostState = snackbar.takeIf { screen == AppScreen.Home },
            onNewChatInWorkspace = { workspaceUri ->
                selectedWorkKey = null
                vm.workspaceController.openNewChatInWorkspace(workspaceUri)
                screen = AppScreen.Chat
            },
            onNewWorkspace = {
                vm.workspaceController.clearWorkspaceError()
                sheet = Sheet.NewWorkspace
            },
            onConnectors = { screen = AppScreen.Connectors },
            onOpen = { threadId ->
                selectedWorkKey = null
                vm.chatController.openThread(threadId)
                screen = AppScreen.Chat
            },
            onAccount = { sheet = Sheet.Account }
        )

        AnimatedVisibility(
            visible = screen == AppScreen.Chat,
            modifier = Modifier.fillMaxSize()
        ) {
            BackHandler(enabled = screen == AppScreen.Chat) {
                selectedWorkKey = null
                if (sheet == Sheet.Work || sheet == Sheet.Files || sheet == Sheet.Terminal) {
                    sheet = Sheet.None
                }
                screen = AppScreen.Home
            }

            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background)
            ) {
                Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                    ChatPaneHost(
                        vm = vm,
                        snackbarHostState = snackbar.takeIf { screen == AppScreen.Chat },
                        onBack = {
                            selectedWorkKey = null
                            if (sheet == Sheet.Work || sheet == Sheet.Files || sheet == Sheet.Terminal) {
                                sheet = Sheet.None
                            }
                            screen = AppScreen.Home
                        },
                        onAttach = { sheet = Sheet.Attach },
                        onPickModel = { sheet = Sheet.Models },
                        onOpenFiles = {
                            if (isExpanded) {
                                val wasFiles = vm.artifactUi.value.state is ArtifactState.Hidden && sheet == Sheet.Files
                                vm.workspaceController.closeArtifact()
                                sheet = if (wasFiles) Sheet.None else Sheet.Files
                            } else {
                                sheet = Sheet.Files
                            }
                        },
                        onOpenTerminal = {
                            if (isExpanded) {
                                val wasTerminal = vm.artifactUi.value.state is ArtifactState.Hidden && sheet == Sheet.Terminal
                                vm.workspaceController.closeArtifact()
                                sheet = if (wasTerminal) Sheet.None else Sheet.Terminal
                            } else {
                                sheet = Sheet.Terminal
                            }
                        },
                        onOpenWork = { row ->
                            if (isExpanded) {
                                val wasSameWork = vm.artifactUi.value.state is ArtifactState.Hidden &&
                                    sheet == Sheet.Work &&
                                    selectedWorkKey == row.key
                                vm.workspaceController.closeArtifact()
                                if (wasSameWork) {
                                    sheet = Sheet.None
                                    selectedWorkKey = null
                                } else {
                                    selectedWorkKey = row.key
                                    sheet = Sheet.Work
                                }
                            } else {
                                selectedWorkKey = row.key
                                sheet = Sheet.Work
                            }
                        }
                    )
                }

                if (isExpanded) {
                    DockedInspectorHost(
                        vm = vm,
                        sheet = sheet,
                        selectedWorkKey = selectedWorkKey,
                        onDismissSheet = {
                            sheet = Sheet.None
                            selectedWorkKey = null
                        }
                    )
                }
            }
        }

        ConnectorsOverlayHost(
            visible = screen == AppScreen.Connectors,
            vm = vm,
            snackbarHostState = snackbar.takeIf { screen == AppScreen.Connectors },
            onBack = { screen = AppScreen.Home },
            launchOAuth = launchOAuth
        )
    }

    SheetsHost(
        vm = vm,
        isExpanded = isExpanded,
        sheet = sheet,
        selectedWorkKey = selectedWorkKey,
        userName = userName,
        userEmail = userEmail,
        userPhotoUrl = userPhotoUrl,
        onSheetChange = { next ->
            sheet = next
            if (next != Sheet.Work) selectedWorkKey = null
        },
        onPickImages = {
            sheet = Sheet.None
            imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onPickFiles = {
            sheet = Sheet.None
            filePicker.launch(arrayOf("*/*"))
        },
        onWorkspaceCreated = {
            selectedWorkKey = null
            screen = AppScreen.Chat
        },
        onSignOut = {
            sheet = Sheet.None
            selectedWorkKey = null
            authManager.signOut()
        }
    )

    if (!isExpanded) {
        ArtifactModalHost(vm = vm)
    }
}
