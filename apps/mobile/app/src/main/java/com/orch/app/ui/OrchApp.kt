package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchSentry
import com.orch.app.ui.chat.ComposerLaunch
import com.orch.app.ui.chat.ComposerRequest
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.home.HomeTab
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.OrchTabBar
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.preloadSymbolIcons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.ThemeMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private sealed interface Route {
    val key: String
    val depth: Int

    data object Tabs : Route {
        override val key = "tabs"
        override val depth = 0
    }

    data object Search : Route {
        override val key = "search"
        override val depth = 1
    }

    data class Workspace(val uri: String) : Route {
        override val key = "workspace:$uri"
        override val depth = 2
    }

    data object Chat : Route {
        override val key = "chat"
        override val depth = 3
    }
}

internal val LocalDestinationActive = staticCompositionLocalOf { true }

private val RouteSaver = listSaver<List<Route>, String>(
    save = { routes -> routes.map { it.key } },
    restore = { keys ->
        keys.map { key ->
            when (key) {
                Route.Tabs.key -> Route.Tabs
                Route.Search.key -> Route.Search
                Route.Chat.key -> Route.Chat
                else -> Route.Workspace(key.removePrefix("workspace:"))
            }
        }
    }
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
    val isExpanded = LocalOrchAdaptiveInfo.current.isExpandedLayout
    val snackbar = remember { SnackbarHostState() }
    val routeStates = rememberSaveableStateHolder()
    val user = remember(userName, userEmail, userPhotoUrl) { UserIdentity(userName, userEmail, userPhotoUrl) }
    var tab by rememberSaveable { mutableStateOf(HomeTab.Runs) }
    var history by rememberSaveable(stateSaver = RouteSaver) { mutableStateOf(listOf<Route>(Route.Tabs)) }
    val route = history.last()
    val chatOpen = route == Route.Chat
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var tool by rememberSaveable { mutableStateOf<Tool?>(null) }
    var selectedWorkKey by rememberSaveable { mutableStateOf<String?>(null) }
    var toolsWorkspaceUri by rememberSaveable { mutableStateOf<String?>(null) }
    var newWorkspaceUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<ComposerLaunch?>(null) }
    var pickerOwner by rememberSaveable { mutableStateOf<String?>(null) }
    var savedThread by rememberSaveable { mutableStateOf<String?>(null) }
    var savedWorkspace by rememberSaveable { mutableStateOf<String?>(null) }
    var restored by remember(vm) { mutableStateOf(!chatOpen) }
    val artifactVisible by remember(vm) {
        vm.artifactUi.map { it.state !is ArtifactState.Hidden }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.artifactUi.value.state !is ArtifactState.Hidden)
    val docked = chatOpen && isExpanded
    val modalTool = !docked && (tool != null || artifactVisible)
    val modal = updateVisible || sheet != Sheet.None || modalTool
    val navigation = remember { SeekableTransitionState(route) }
    val transition = rememberTransition(navigation, label = "route")
    val scope = rememberCoroutineScope()

    val launchOAuth: (String) -> Unit = remember(onLaunchOAuth, vm) {
        { url ->
            runCatching { onLaunchOAuth(url) }.onFailure {
                OrchSentry.captureError(it, area = "oauth", action = "open_browser")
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
        pending = null
        pickerOwner = null
        if (vm.artifactUi.value.state !is ArtifactState.Hidden) vm.workspaceController.closeArtifact()
    }

    fun goBack() {
        if (history.size == 1) {
            tab = HomeTab.Runs
            return
        }
        clearPresentation()
        routeStates.removeState(history.last().key)
        history = history.dropLast(1)
    }

    fun showTab(target: HomeTab) {
        clearPresentation()
        history.drop(1).forEach { routeStates.removeState(it.key) }
        history = listOf(Route.Tabs)
        tab = target
    }

    fun showChat() {
        clearPresentation()
        routeStates.removeState(Route.Chat.key)
        savedThread = vm.chat.value.threadId
        savedWorkspace = vm.chat.value.workspaceUri
        restored = true
        if (history.last() != Route.Chat) history = history + Route.Chat
    }

    fun openRun(threadId: String) {
        vm.chatController.openThread(threadId)
        showChat()
    }

    fun requestInput(request: ComposerRequest) {
        pending = ComposerLaunch(vm.chat.value.conversationKey, request)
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
        if (history.last() is Route.Workspace) goBack()
        history = history + Route.Workspace(uri)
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

    LaunchedEffect(route) { navigation.animateTo(route) }
    LaunchedEffect(vm, chatOpen, restored) {
        if (!chatOpen || !restored) return@LaunchedEffect
        vm.chat.map { it.threadId to it.workspaceUri }.distinctUntilChanged().collect { (id, uri) ->
            savedThread = id
            savedWorkspace = uri
        }
    }
    if (chatOpen && !restored) {
        val workspace by vm.workspace.collectAsStateWithLifecycle()
        LaunchedEffect(vm, workspace.workspaceSync) {
            val id = savedThread
            when {
                id != null -> {
                    if (vm.chat.value.threadId != id) vm.chatController.openThread(id)
                }
                workspace.workspaceSync == SyncState.Loading -> return@LaunchedEffect
                workspace.workspaceSync == SyncState.Failed -> {
                    vm.emitNotice("Couldn't restore workspace.")
                    goBack()
                    return@LaunchedEffect
                }
                savedWorkspace != vm.chat.value.workspaceUri &&
                    !vm.workspaceController.openNewChatInWorkspace(savedWorkspace) -> {
                    goBack()
                    return@LaunchedEffect
                }
            }
            restored = true
        }
    }

    LaunchedEffect(Unit) {
        preloadSymbolIcons(context)
    }

    LaunchedEffect(route.key, tab, sheet) {
        OrchSentry.addBreadcrumb(
            category = "navigation",
            message = "View changed",
            data = mapOf("route" to route.key.substringBefore(':'), "tab" to tab.name, "sheet" to sheet.name)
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

    PredictiveBackHandler(enabled = !modal && (history.size > 1 || tab != HomeTab.Runs || tool != null || artifactVisible)) { progress ->
        val previous = history.dropLast(1).lastOrNull()
        val preview = previous != null && tool == null && !artifactVisible
        try {
            progress.collect { event ->
                if (preview && previous != null) navigation.seekTo(event.progress.coerceIn(0f, 1f), previous)
            }
            when {
                artifactVisible -> vm.workspaceController.closeArtifact()
                tool != null -> closeTool()
                history.last() == route -> goBack()
            }
        } catch (cancelled: CancellationException) {
            if (preview && history.last() == route) scope.launch { navigation.animateTo(route) }
            throw cancelled
        }
    }

    fun acceptAttachments(uris: List<Uri>) {
        val owner = pickerOwner
        pickerOwner = null
        if (history.last() == Route.Chat) vm.chatController.addAttachments(uris, owner)
    }
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(), ::acceptAttachments)
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), ::acceptAttachments)

    val scheme = MaterialTheme.colorScheme
    val motion = MaterialTheme.motionScheme
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(scheme.surface)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
            .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
    ) {
        transition.AnimatedContent(
            contentKey = { it.key },
            transitionSpec = {
                val forward = targetState.depth >= initialState.depth
                val enter = fadeIn(motion.defaultEffectsSpec()) +
                    slideInHorizontally(motion.defaultSpatialSpec()) { width -> if (forward) width / 6 else -width / 6 }
                val exit = fadeOut(motion.fastEffectsSpec()) +
                    slideOutHorizontally(motion.defaultSpatialSpec()) { width -> if (forward) -width / 8 else width / 8 }
                (enter togetherWith exit).apply { targetContentZIndex = targetState.depth.toFloat() }
            },
            modifier = Modifier.fillMaxSize()
        ) { current ->
            val active = current == route && !modal
            val hostSnackbar = snackbar.takeIf { active }
            routeStates.SaveableStateProvider(current.key) {
                CompositionLocalProvider(LocalDestinationActive provides active) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(scheme.surface)
                    ) {
                        when (current) {
                            Route.Tabs -> HomeTabs(
                                vm = vm,
                                tab = tab,
                                user = user,
                                snackbarHostState = hostSnackbar,
                                launchOAuth = launchOAuth,
                                onTabChange = { tab = it },
                                onOpenRun = ::openRun,
                                onOpenWorkspace = ::openWorkspace,
                                onNewWorkspace = ::openNewWorkspace,
                                onSearch = { history = history + Route.Search },
                                onAccount = { sheet = Sheet.Account },
                                onLaunch = { action -> launch(vm.workspace.value.activeWorkspaceUri, action) }
                            )
                            Route.Search -> SearchHost(
                                vm = vm,
                                snackbarHostState = hostSnackbar,
                                onBack = ::goBack,
                                onOpenRun = ::openRun,
                                onOpenWorkspace = ::openWorkspace
                            )
                            is Route.Workspace -> WorkspaceRouteHost(
                                vm = vm,
                                uri = current.uri,
                                snackbarHostState = hostSnackbar,
                                onBack = ::goBack,
                                onOpenRun = ::openRun,
                                onOpenFiles = { entry -> openTool(Tool.Files, entry.uri) },
                                onOpenTerminal = { entry -> openTool(Tool.Terminal, entry.uri) },
                                onLaunch = ::launch
                            )
                            Route.Chat -> if (!restored) OrchCenteredLoader() else BoxWithConstraints(Modifier.fillMaxSize()) {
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
                                            launch = pending.takeIf { active && !artifactVisible },
                                            onConsumed = { if (pending === it) pending = null },
                                            snackbarHostState = hostSnackbar,
                                            onBack = ::goBack,
                                            onAttach = { sheet = Sheet.Attach },
                                            onPickModel = { sheet = Sheet.Models },
                                            onPickWorkspace = { sheet = Sheet.WorkspacePicker },
                                            onOpenFiles = { openTool(Tool.Files) },
                                            onOpenTerminal = { openTool(Tool.Terminal) },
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
            }
        }
    }

    if (updateVisible || (chatOpen && !restored)) return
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
            pickerOwner = vm.chat.value.conversationKey
            imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onPickFiles = {
            sheet = Sheet.None
            pickerOwner = vm.chat.value.conversationKey
            filePicker.launch(arrayOf("*/*"))
        },
        onMentionFile = {
            sheet = Sheet.None
            requestInput(ComposerRequest.Insert("@"))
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
    val density = LocalDensity.current
    val imeInsets = WindowInsets.ime
    val imeVisible by remember(density, imeInsets) {
        derivedStateOf { imeInsets.getBottom(density) > 0 }
    }
    val motion = MaterialTheme.motionScheme
    Column(modifier = Modifier.fillMaxSize()) {
        AnimatedContent(
            targetState = tab,
            transitionSpec = { fadeIn(motion.fastEffectsSpec()) togetherWith fadeOut(motion.fastEffectsSpec()) },
            label = "homeTab",
            modifier = Modifier.weight(1f)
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
        if (!imeVisible) {
            OrchTabBar(selected = tab, onSelect = onTabChange)
        }
    }
}
