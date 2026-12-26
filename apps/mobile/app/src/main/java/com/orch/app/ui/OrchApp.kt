package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.IntOffset
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import io.sentry.Breadcrumb
import io.sentry.Sentry
import com.orch.app.ui.chat.ComposerRequest
import com.orch.app.ui.home.HomeTab
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.OrchTabBar
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.preloadSymbolIcons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.ThemeMode
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.Serializable

@Serializable
private sealed interface AppRoute {
    @Serializable data object Tabs : AppRoute
    @Serializable data object Search : AppRoute
    @Serializable data class Workspace(val uri: String) : AppRoute
    @Serializable data object Chat : AppRoute
}

private val RouteSlideSpec = spring<IntOffset>(
    dampingRatio = Spring.DampingRatioNoBouncy,
    stiffness = Spring.StiffnessMediumLow
)

@Composable
fun OrchApp(
    updateVisible: Boolean,
    authManager: AuthManager,
    viewModelStoreOwner: ViewModelStoreOwner,
    userId: String,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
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
    val navController = rememberNavController()
    val currentEntry by navController.currentBackStackEntryAsState()
    val currentDestination = currentEntry?.destination
    val onTabs = currentDestination?.hasRoute<AppRoute.Tabs>() == true
    val chatOpen = currentDestination?.hasRoute<AppRoute.Chat>() == true

    val isExpanded = LocalOrchAdaptiveInfo.current.isExpandedLayout
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val snackbar = remember { SnackbarHostState() }
    val user = remember(userName, userEmail, userPhotoUrl) { UserIdentity(userName, userEmail, userPhotoUrl) }
    var tab by rememberSaveable { mutableStateOf(HomeTab.Runs) }
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var tool by rememberSaveable { mutableStateOf<Tool?>(null) }
    var selectedWorkKey by rememberSaveable { mutableStateOf<String?>(null) }
    var toolsWorkspaceUri by rememberSaveable { mutableStateOf<String?>(null) }
    var newWorkspaceUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var pickerOwner by rememberSaveable { mutableStateOf<String?>(null) }
    val composerRequests = remember { Channel<ComposerRequest>(Channel.BUFFERED) }
    val composerRequestFlow = remember(composerRequests) { composerRequests.receiveAsFlow() }

    val artifactVisible by remember(vm) {
        vm.artifactUi.map { it.state !is ArtifactState.Hidden }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.artifactUi.value.state !is ArtifactState.Hidden)
    val docked = chatOpen && isExpanded
    val modalTool = !docked && (tool != null || artifactVisible)
    val modal = updateVisible || sheet != Sheet.None || modalTool

    val launchOAuth: (String) -> Unit = remember(onLaunchOAuth, vm) {
        { url ->
            runCatching { onLaunchOAuth(url) }.onFailure {
                Sentry.captureException(it) { scope ->
                    scope.setTag("orch.area", "oauth")
                    scope.setTag("orch.action", "open_browser")
                }
                vm.emitNotice("Unable to open browser.")
            }
        }
    }

    fun closeTool() {
        selectedWorkKey = null
        toolsWorkspaceUri = null
        tool = null
    }

    fun clearPresentation() {
        closeTool()
        sheet = Sheet.None
        pickerOwner = null
        while (composerRequests.tryReceive().isSuccess) {}
        if (vm.artifactUi.value.state !is ArtifactState.Hidden) vm.workspaceController.closeArtifact()
    }

    fun goBack() {
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
        clearPresentation()
        navController.popBackStack()
    }

    fun showTab(target: HomeTab) {
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
        clearPresentation()
        navController.popBackStack<AppRoute.Tabs>(inclusive = false)
        tab = target
    }

    fun showChat() {
        focusManager.clearFocus(force = true)
        clearPresentation()
        navController.navigate(AppRoute.Chat) { launchSingleTop = true }
    }

    fun openRun(threadId: String) {
        vm.chatController.openThread(threadId)
        showChat()
    }

    fun requestInput(request: ComposerRequest) {
        composerRequests.trySend(request)
    }

    fun launch(workspaceUri: String?, action: LaunchAction) {
        if (!vm.workspaceController.openNewChatInWorkspace(workspaceUri)) return
        showChat()
        when (action) {
            LaunchAction.Type -> requestInput(ComposerRequest.Focus)
            LaunchAction.Dictate -> requestInput(ComposerRequest.Dictate)
            LaunchAction.Attach -> sheet = Sheet.Attach
        }
    }

    fun openWorkspace(uri: String) {
        focusManager.clearFocus(force = true)
        navController.navigate(AppRoute.Workspace(uri)) {
            popUpTo<AppRoute.Workspace> { inclusive = true }
        }
    }

    fun openNewWorkspace(repoUrl: String?) {
        vm.workspaceController.clearWorkspaceError()
        newWorkspaceUrl = repoUrl
        sheet = Sheet.NewWorkspace
    }

    fun openTool(target: Tool, workspace: String? = null, workKey: String? = null) {
        val close = docked && !artifactVisible && tool == target && selectedWorkKey == workKey
        if (artifactVisible) vm.workspaceController.closeArtifact()
        if (close) {
            closeTool()
        } else {
            toolsWorkspaceUri = workspace
            selectedWorkKey = workKey
            tool = target
        }
    }

    val onInsertMention: (String) -> Unit = { path ->
        vm.workspaceController.closeArtifact()
        requestInput(ComposerRequest.Insert("@$path "))
    }

    LaunchedEffect(Unit) {
        preloadSymbolIcons(context)
    }

    val routeName = currentDestination?.route?.substringAfterLast('.')?.substringBefore('/') ?: "none"
    LaunchedEffect(routeName, tab, sheet) {
        Sentry.addBreadcrumb(
            Breadcrumb().apply {
                category = "navigation"
                message = "View changed"
                setData("route", routeName)
                setData("tab", tab.name)
                setData("sheet", sheet.name)
            }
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
            vm.chatController.openThread(threadId, force = true)
            showChat()
        }
    }

    BackHandler(enabled = !modal && (tool != null || artifactVisible || (onTabs && tab != HomeTab.Runs))) {
        when {
            artifactVisible -> vm.workspaceController.closeArtifact()
            tool != null -> closeTool()
            onTabs && tab != HomeTab.Runs -> tab = HomeTab.Runs
        }
    }

    val acceptAttachments: (List<Uri>) -> Unit = { uris ->
        val owner = pickerOwner
        pickerOwner = null
        if (chatOpen) {
            vm.chatController.addAttachments(uris, owner)
        }
    }
    val latestAcceptAttachments by rememberUpdatedState(acceptAttachments)
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        latestAcceptAttachments(uris)
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        latestAcceptAttachments(uris)
    }

    val scheme = MaterialTheme.colorScheme
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(scheme.surface)
    ) {
        NavHost(
            navController = navController,
            startDestination = AppRoute.Tabs,
            enterTransition = { slideInHorizontally(RouteSlideSpec) { it } },
            exitTransition = { slideOutHorizontally(RouteSlideSpec) { -it / 5 } },
            popEnterTransition = { slideInHorizontally(RouteSlideSpec) { -it / 5 } },
            popExitTransition = { slideOutHorizontally(RouteSlideSpec) { it } },
            modifier = Modifier
                .fillMaxSize()
                .background(scheme.surface)
        ) {
            composable<AppRoute.Tabs> { entry ->
                val hostSnackbar = snackbar.takeIf { currentEntry?.id == entry.id && !modal }
                HomeTabs(
                    vm = vm,
                    tab = tab,
                    user = user,
                    snackbarHostState = hostSnackbar,
                    launchOAuth = launchOAuth,
                    onTabChange = { tab = it },
                    onOpenRun = ::openRun,
                    onOpenWorkspace = ::openWorkspace,
                    onNewWorkspace = ::openNewWorkspace,
                    onSearch = {
                        focusManager.clearFocus(force = true)
                        navController.navigate(AppRoute.Search) { launchSingleTop = true }
                    },
                    onAccount = { sheet = Sheet.Account },
                    onLaunch = { action -> launch(vm.workspace.value.activeWorkspaceUri, action) }
                )
            }
            composable<AppRoute.Search> { entry ->
                val hostSnackbar = snackbar.takeIf { currentEntry?.id == entry.id && !modal }
                val popBack: () -> Unit = {
                    if (entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) goBack()
                }
                SearchHost(
                    vm = vm,
                    snackbarHostState = hostSnackbar,
                    onBack = popBack,
                    onOpenRun = ::openRun,
                    onOpenWorkspace = ::openWorkspace
                )
            }
            composable<AppRoute.Workspace> { entry ->
                val route = entry.toRoute<AppRoute.Workspace>()
                val hostSnackbar = snackbar.takeIf { currentEntry?.id == entry.id && !modal }
                val popBack: () -> Unit = {
                    if (entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) goBack()
                }
                WorkspaceRouteHost(
                    vm = vm,
                    uri = route.uri,
                    snackbarHostState = hostSnackbar,
                    onBack = popBack,
                    onOpenRun = ::openRun,
                    onOpenFiles = { workspace -> openTool(Tool.Files, workspace.uri) },
                    onOpenTerminal = { workspace -> openTool(Tool.Terminal, workspace.uri) },
                    onLaunch = ::launch
                )
            }
            composable<AppRoute.Chat> { entry ->
                val hostSnackbar = snackbar.takeIf { currentEntry?.id == entry.id && !modal }
                val popBack: () -> Unit = {
                    if (entry.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) goBack()
                }
                var savedThreadId by rememberSaveable { mutableStateOf(vm.chat.value.threadId) }
                var savedWorkspaceUri by rememberSaveable { mutableStateOf(vm.chat.value.workspaceUri) }
                LaunchedEffect(vm) {
                    vm.chat.map { it.threadId to it.workspaceUri }.distinctUntilChanged().collect { (id, uri) ->
                        savedThreadId = id
                        savedWorkspaceUri = uri
                    }
                }
                val workspace by vm.workspace.collectAsStateWithLifecycle()
                LaunchedEffect(vm, savedThreadId, savedWorkspaceUri, workspace.workspaceSync) {
                    val current = vm.chat.value
                    val id = savedThreadId
                    when {
                        id != null -> if (current.threadId != id) vm.chatController.openThread(id)
                        current.threadId != null || savedWorkspaceUri != current.workspaceUri -> {
                            when (workspace.workspaceSync) {
                                SyncState.Loading, SyncState.Refreshing -> Unit
                                SyncState.Failed -> {
                                    vm.emitNotice("Couldn't restore workspace.")
                                    if (currentEntry?.id == entry.id) goBack()
                                }
                                SyncState.Ready -> {
                                    if (!vm.workspaceController.openNewChatInWorkspace(savedWorkspaceUri) &&
                                        currentEntry?.id == entry.id
                                    ) {
                                        goBack()
                                    }
                                }
                            }
                        }
                    }
                }
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val paneWidth = (maxWidth * 0.42f).coerceAtMost(OrchDimens.SupportingPaneWidth)
                    Row(modifier = Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                        ) {
                            ChatPaneHost(
                                vm = vm,
                                user = user,
                                requests = composerRequestFlow,
                                snackbarHostState = hostSnackbar,
                                onBack = popBack,
                                onAttach = { sheet = Sheet.Attach },
                                onPickModel = { sheet = Sheet.Models },
                                onPickWorkspace = { sheet = Sheet.WorkspacePicker },
                                onOpenWork = { row -> openTool(Tool.Work, workKey = row.key) }
                            )
                        }
                        if (docked) {
                            InspectorHost(
                                vm, tool, selectedWorkKey, toolsWorkspaceUri, artifactVisible,
                                paneWidth, onInsertMention, ::closeTool
                            )
                        }
                    }
                }
            }
        }
    }

    if (updateVisible) return
    if (modalTool && sheet == Sheet.None) {
        InspectorHost(
            vm, tool, selectedWorkKey, toolsWorkspaceUri, artifactVisible,
            null, onInsertMention.takeIf { chatOpen }, ::closeTool
        )
        return
    }
    SheetsHost(
        vm = vm,
        sheet = sheet,
        newWorkspaceUrl = newWorkspaceUrl,
        user = user,
        themeMode = themeMode,
        onThemeModeChange = onThemeModeChange,
        onSheetChange = { sheet = it },
        onPickImages = {
            sheet = Sheet.None
            if (vm.chatController.selectedModalities().image) {
                pickerOwner = vm.chat.value.conversationKey
                imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }
        },
        onPickFiles = {
            sheet = Sheet.None
            pickerOwner = vm.chat.value.conversationKey
            val modalities = vm.chatController.selectedModalities()
            val mimeFilters = buildList {
                if (modalities.file) add("application/pdf")
                add("text/*")
                add("application/json")
                add("application/xml")
                add("application/yaml")
                add("application/x-yaml")
                add("application/sql")
                add("application/octet-stream")
            }.toTypedArray()
            filePicker.launch(mimeFilters)
        },
        onMentionFile = {
            sheet = Sheet.None
            requestInput(ComposerRequest.Insert("@"))
        },
        onOpenFiles = {
            sheet = Sheet.None
            openTool(Tool.Files)
        },
        onOpenTerminal = {
            sheet = Sheet.None
            openTool(Tool.Terminal)
        },
        onOpenConnectors = {
            sheet = Sheet.None
            showTab(HomeTab.Connectors)
        },
        onNewWorkspace = { openNewWorkspace(null) },
        onWorkspaceCreated = { uri -> if (!chatOpen) openWorkspace(uri) },
        onSignOut = {
            sheet = Sheet.None
            selectedWorkKey = null
            authManager.signOut()
        }
    )
}

@Composable
private fun HomeTabs(
    vm: OrchViewModel,
    tab: HomeTab,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    launchOAuth: (String) -> Unit,
    onTabChange: (HomeTab) -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onNewWorkspace: (String?) -> Unit,
    onSearch: () -> Unit,
    onAccount: () -> Unit,
    onLaunch: (LaunchAction) -> Unit
) {
    val tabStates: SaveableStateHolder = rememberSaveableStateHolder()
    val motion = MaterialTheme.motionScheme
    Scaffold(
        containerColor = MaterialTheme.colorScheme.surface,
        contentWindowInsets = WindowInsets(0),
        bottomBar = { OrchTabBar(selected = tab, onSelect = onTabChange) },
        modifier = Modifier.fillMaxSize()
    ) { padding ->
        AnimatedContent(
            targetState = tab,
            transitionSpec = { fadeIn(motion.fastEffectsSpec()) togetherWith fadeOut(motion.fastEffectsSpec()) },
            label = "homeTab",
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .consumeWindowInsets(padding)
        ) { current ->
            val hostSnackbar = snackbarHostState.takeIf { current == tab }
            tabStates.SaveableStateProvider(current.name) {
                when (current) {
                    HomeTab.Runs -> RunsHost(
                        vm = vm,
                        user = user,
                        snackbarHostState = hostSnackbar,
                        onOpenRun = onOpenRun,
                        onNewWorkspace = { onNewWorkspace(null) },
                        onSearch = onSearch,
                        onAccount = onAccount,
                        onLaunch = onLaunch
                    )
                    HomeTab.Workspaces -> WorkspacesHost(
                        vm = vm,
                        user = user,
                        snackbarHostState = hostSnackbar,
                        onOpenWorkspace = onOpenWorkspace,
                        onNewWorkspace = onNewWorkspace,
                        onSearch = onSearch,
                        onAccount = onAccount
                    )
                    HomeTab.Connectors -> ConnectorsHost(
                        vm = vm,
                        user = user,
                        snackbarHostState = hostSnackbar,
                        launchOAuth = launchOAuth,
                        onAccount = onAccount
                    )
                }
            }
        }
    }
}
