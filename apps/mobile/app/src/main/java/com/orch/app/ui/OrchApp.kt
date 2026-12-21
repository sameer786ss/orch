package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.PermanentDrawerSheet
import androidx.compose.material3.PermanentNavigationDrawer
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchSentry
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.drawerEndBorder
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

private enum class AppScreen { Chat, Connectors }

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
    val density = LocalDensity.current
    val application = context.applicationContext as Application
    val vm: OrchViewModel = viewModel(
        viewModelStoreOwner = viewModelStoreOwner,
        key = userId,
        factory = remember(application, authManager) { OrchViewModel.factory(application, authManager) }
    )
    val adaptive = LocalOrchAdaptiveInfo.current
    val isExpanded = adaptive.isExpandedLayout
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    val drawerState = rememberDrawerState(DrawerValue.Closed)
    var drawerHasFocus by remember { mutableStateOf(false) }
    val drawerHazeState = rememberHazeState()
    val snackbar = remember { SnackbarHostState() }
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var screen by rememberSaveable { mutableStateOf(AppScreen.Chat) }
    var composerClearanceDp by remember { mutableStateOf(112.dp) }
    var snackbarHeightPx by remember { mutableIntStateOf(0) }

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
            vm.workspaceController.closeArtifact()
            if (!isExpanded && drawerState.isOpen) {
                drawerState.close()
            }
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

    BackHandler(enabled = !isExpanded && drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }

    LaunchedEffect(isExpanded, drawerState.isOpen) {
        if (!isExpanded && !drawerState.isOpen && drawerHasFocus) {
            focusManager.clearFocus()
        }
    }

    val closeDrawerIfCompact = {
        if (!isExpanded) {
            scope.launch { drawerState.close() }
        }
    }

    val drawerContent: @Composable () -> Unit = {
        DrawerHost(
            vm = vm,
            userName = userName,
            userPhotoUrl = userPhotoUrl,
            onConnectorsScreen = screen == AppScreen.Connectors,
            drawerHazeState = if (isExpanded) null else drawerHazeState,
            onNewChat = {
                val targetUri = vm.workspace.value.activeWorkspaceUri
                val targetLabel = vm.workspace.value.activeWorkspaceLabel
                vm.workspaceController.onChatWorkspaceChanged(targetUri)
                vm.chatController.newChat(
                    workspaceUri = targetUri,
                    workspaceLabel = targetLabel,
                )
                screen = AppScreen.Chat
                closeDrawerIfCompact()
            },
            onConnectors = {
                screen = AppScreen.Connectors
                closeDrawerIfCompact()
            },
            onOpen = { threadId ->
                vm.chatController.openThread(threadId)
                screen = AppScreen.Chat
                closeDrawerIfCompact()
            },
            onAccount = {
                closeDrawerIfCompact()
                sheet = Sheet.Account
            }
        )
    }

    val snackbarLift = if (snackbar.currentSnackbarData != null && snackbarHeightPx > 0) {
        with(density) { snackbarHeightPx.toDp() } + 8.dp
    } else {
        0.dp
    }

    val mainBody: @Composable () -> Unit = {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .then(if (isExpanded) Modifier else Modifier.hazeSource(state = drawerHazeState))
        ) {
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                ChatPaneHost(
                    vm = vm,
                    isExpanded = isExpanded,
                    snackbarLift = snackbarLift,
                    onMenu = { scope.launch { drawerState.open() } },
                    onPickWorkspace = { sheet = Sheet.Workspaces },
                    onOpenExplorer = {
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
                    onAttach = { sheet = Sheet.Attach },
                    onPickModel = { sheet = Sheet.Models },
                    onComposerClearanceChanged = { composerClearanceDp = it }
                )

                ConnectorsOverlayHost(
                    visible = screen == AppScreen.Connectors,
                    vm = vm,
                    onBack = { screen = AppScreen.Chat },
                    launchOAuth = launchOAuth
                )
            }

            if (isExpanded && screen != AppScreen.Connectors) {
                DockedInspectorHost(
                    vm = vm,
                    sheet = sheet,
                    onDismissSheet = { sheet = Sheet.None }
                )
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (isExpanded) {
            PermanentNavigationDrawer(
                drawerContent = {
                    PermanentDrawerSheet(
                        drawerContainerColor = MaterialTheme.colorScheme.background,
                        windowInsets = WindowInsets(0),
                        modifier = Modifier.width(OrchDimens.PermanentDrawerWidth)
                    ) {
                        Row(modifier = Modifier.fillMaxSize()) {
                            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                                drawerContent()
                            }
                            VerticalDivider(
                                thickness = OrchDimens.DividerThickness,
                                color = OrchGlass.DividerColor
                            )
                        }
                    }
                }
            ) {
                mainBody()
            }
        } else {
            val drawerShape = RoundedCornerShape(
                topEnd = OrchDimens.DrawerCornerRadius,
                bottomEnd = OrchDimens.DrawerCornerRadius
            )
            ModalNavigationDrawer(
                drawerState = drawerState,
                gesturesEnabled = screen == AppScreen.Chat,
                scrimColor = MaterialTheme.colorScheme.background.copy(alpha = 0.45f),
                drawerContent = {
                    ModalDrawerSheet(
                        drawerContainerColor = Color.Transparent,
                        drawerShape = drawerShape,
                        windowInsets = WindowInsets(0),
                        modifier = Modifier.width(OrchDimens.ModalDrawerMaxWidth)
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .clip(drawerShape)
                                .drawerEndBorder(
                                    cornerRadius = OrchDimens.DrawerCornerRadius,
                                    border = OrchGlass.CardBorderHighlighted
                                )
                                .onFocusChanged { drawerHasFocus = it.hasFocus }
                                .focusTarget()
                        ) {
                            drawerContent()
                        }
                    }
                }
            ) {
                mainBody()
            }
        }

        val snackbarModifier = if (screen == AppScreen.Chat) {
            Modifier
                .align(Alignment.BottomCenter)
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .padding(
                    start = OrchDimens.ScreenPadding,
                    end = OrchDimens.ScreenPadding,
                    bottom = composerClearanceDp + 8.dp
                )
        } else {
            Modifier
                .align(Alignment.BottomCenter)
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .navigationBarsPadding()
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
        }

        OrchSnackbarHost(
            hostState = snackbar,
            modifier = snackbarModifier.onSizeChanged { snackbarHeightPx = it.height }
        )
    }

    SheetsHost(
        vm = vm,
        isExpanded = isExpanded,
        sheet = sheet,
        userName = userName,
        userEmail = userEmail,
        userPhotoUrl = userPhotoUrl,
        onSheetChange = { sheet = it },
        onPickImages = {
            sheet = Sheet.None
            imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onPickFiles = {
            sheet = Sheet.None
            filePicker.launch(arrayOf("*/*"))
        },
        onSignOut = {
            sheet = Sheet.None
            authManager.signOut()
        }
    )

    if (!isExpanded) {
        ArtifactModalHost(vm = vm)
    }
}
