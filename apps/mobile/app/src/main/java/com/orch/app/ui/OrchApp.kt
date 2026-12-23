package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchSentry
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.ui.chat.ComposerRequest
import com.orch.app.ui.home.HomeTab
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.OrchTabBar
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.preloadSymbolIcons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.ThemeMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow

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

@Composable
fun OrchApp(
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
    val focusManager = LocalFocusManager.current
    val snackbar = remember { SnackbarHostState() }
    val routeStates = rememberSaveableStateHolder()
    val user = remember(userName, userEmail, userPhotoUrl) { UserIdentity(userName, userEmail, userPhotoUrl) }
    val composerChannel = remember { Channel<ComposerRequest>(Channel.BUFFERED) }
    val composerRequests = remember(composerChannel) { composerChannel.receiveAsFlow() }

    var tab by rememberSaveable { mutableStateOf(HomeTab.Runs) }
    var searchOpen by rememberSaveable { mutableStateOf(false) }
    var workspaceRoute by rememberSaveable { mutableStateOf<String?>(null) }
    var chatOpen by rememberSaveable { mutableStateOf(false) }
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var selectedWorkKey by rememberSaveable { mutableStateOf<String?>(null) }
    var toolsWorkspaceUri by rememberSaveable { mutableStateOf<String?>(null) }
    var newWorkspaceUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var predictiveBackProgress by remember { mutableFloatStateOf(0f) }

    val route: Route = when {
        chatOpen -> Route.Chat
        workspaceRoute != null -> Route.Workspace(workspaceRoute.orEmpty())
        searchOpen -> Route.Search
        else -> Route.Tabs
    }
    val chatToolsDocked = isExpanded && chatOpen && toolsWorkspaceUri == null

    val launchOAuth: (String) -> Unit = remember(onLaunchOAuth, vm) {
        { url ->
            runCatching { onLaunchOAuth(url) }.onFailure {
                OrchSentry.captureError(it, area = "oauth", action = "open_browser")
                vm.emitNotice("Unable to open browser.")
            }
        }
    }

    fun closeChatTools() {
        selectedWorkKey = null
        toolsWorkspaceUri = null
        if (sheet == Sheet.Work || sheet == Sheet.Files || sheet == Sheet.Terminal || sheet == Sheet.WorkspacePicker) {
            sheet = Sheet.None
        }
    }

    fun closeChat() {
        closeChatTools()
        if (vm.artifactUi.value.state !is ArtifactState.Hidden) vm.workspaceController.closeArtifact()
        routeStates.removeState(Route.Chat.key)
        chatOpen = false
    }

    fun closeWorkspace() {
        workspaceRoute?.let { routeStates.removeState(Route.Workspace(it).key) }
        workspaceRoute = null
    }

    fun closeSearch() {
        routeStates.removeState(Route.Search.key)
        searchOpen = false
    }

    fun goBack() {
        when {
            chatOpen -> closeChat()
            workspaceRoute != null -> closeWorkspace()
            searchOpen -> closeSearch()
        }
    }

    fun showTab(target: HomeTab) {
        if (chatOpen) closeChat()
        closeWorkspace()
        if (searchOpen) closeSearch()
        tab = target
    }

    fun openRun(threadId: String) {
        closeChatTools()
        routeStates.removeState(Route.Chat.key)
        vm.chatController.openThread(threadId)
        chatOpen = true
    }

    fun launch(workspaceUri: String?, action: LaunchAction) {
        closeChatTools()
        routeStates.removeState(Route.Chat.key)
        vm.workspaceController.openNewChatInWorkspace(workspaceUri)
        chatOpen = true
        when (action) {
            LaunchAction.Type -> composerChannel.trySend(ComposerRequest.Focus)
            LaunchAction.Dictate -> composerChannel.trySend(ComposerRequest.Dictate)
            LaunchAction.Attach -> sheet = Sheet.Attach
        }
    }

    fun openWorkspace(uri: String) {
        workspaceRoute?.let { prev ->
            if (prev != uri) routeStates.removeState(Route.Workspace(prev).key)
        }
        workspaceRoute = uri
    }

    fun openNewWorkspace(repoUrl: String?) {
        vm.workspaceController.clearWorkspaceError()
        newWorkspaceUrl = repoUrl
        sheet = Sheet.NewWorkspace
    }

    fun openWorkspaceTool(entryUri: String, tool: Sheet) {
        toolsWorkspaceUri = entryUri
        sheet = tool
    }

    fun openChatTool(tool: Sheet) {
        toolsWorkspaceUri = null
        if (isExpanded) {
            val showingSame = vm.artifactUi.value.state is ArtifactState.Hidden && sheet == tool
            vm.workspaceController.closeArtifact()
            sheet = if (showingSame) Sheet.None else tool
        } else {
            sheet = tool
        }
    }

    LaunchedEffect(Unit) {
        preloadSymbolIcons(context)
    }

    LaunchedEffect(route.key, tab, sheet) {
        predictiveBackProgress = 0f
        if (route != Route.Chat) focusManager.clearFocus()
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
            closeChatTools()
            sheet = Sheet.None
            vm.workspaceController.closeArtifact()
            routeStates.removeState(Route.Chat.key)
            vm.chatController.openThread(threadId, force = true)
            chatOpen = true
        }
    }

    PredictiveBackHandler(enabled = route == Route.Tabs && tab != HomeTab.Runs) { progress ->
        try {
            progress.collect { }
            tab = HomeTab.Runs
        } catch (_: CancellationException) {
        }
    }
    PredictiveBackHandler(enabled = route != Route.Tabs) { progress ->
        try {
            progress.collect { event ->
                predictiveBackProgress = event.progress.coerceIn(0f, 1f)
            }
            predictiveBackProgress = 0f
            goBack()
        } catch (ce: CancellationException) {
            predictiveBackProgress = 0f
            throw ce
        }
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) {
        vm.chatController.addAttachments(it)
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        vm.chatController.addAttachments(it)
    }

    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    val chatWorkspaceKey by remember(vm) {
        vm.chat.map { normalizeWorkspacePath(it.workspaceUri) }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = normalizeWorkspacePath(vm.chat.value.workspaceUri))
    val artifactWorkspaceKey = (artifactUi.state as? ArtifactState.Ready)?.workspace?.let { normalizeWorkspacePath(it) }
    val mention: ((String) -> Unit)? = if (chatOpen && artifactWorkspaceKey == chatWorkspaceKey) {
        { path ->
            vm.workspaceController.closeArtifact()
            composerChannel.trySend(ComposerRequest.Insert("@$path "))
        }
    } else {
        null
    }

    val scheme = MaterialTheme.colorScheme
    val motion = MaterialTheme.motionScheme
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(scheme.background)
    ) {
        AnimatedContent(
            targetState = route,
            contentKey = { it.key },
            transitionSpec = {
                val forward = targetState.depth >= initialState.depth
                val enter = fadeIn(motion.defaultEffectsSpec()) +
                    slideInHorizontally(tween(220)) { width -> if (forward) width / 6 else -width / 6 }
                val exit = fadeOut(motion.fastEffectsSpec()) +
                    slideOutHorizontally(tween(180)) { width -> if (forward) -width / 8 else width / 8 }
                (enter togetherWith exit).apply { targetContentZIndex = targetState.depth.toFloat() }
            },
            label = "route",
            modifier = Modifier.fillMaxSize()
        ) { current ->
            val hostSnackbar = snackbar.takeIf { current == route }
            val backPreviewModifier = if (current == route && current != Route.Tabs) {
                Modifier.graphicsLayer {
                    val p = predictiveBackProgress
                    if (p > 0f) {
                        val scale = 1f - 0.05f * p
                        scaleX = scale
                        scaleY = scale
                        translationX = p * 36.dp.toPx()
                    }
                }
            } else {
                Modifier
            }
            routeStates.SaveableStateProvider(current.key) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .then(backPreviewModifier)
                        .background(scheme.background)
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
                            onSearch = { searchOpen = true },
                            onAccount = { sheet = Sheet.Account },
                            onLaunch = { action -> launch(vm.workspace.value.activeWorkspaceUri, action) }
                        )
                        Route.Search -> SearchHost(
                            vm = vm,
                            onBack = ::closeSearch,
                            onOpenRun = ::openRun,
                            onOpenWorkspace = ::openWorkspace
                        )
                        is Route.Workspace -> WorkspaceRouteHost(
                            vm = vm,
                            uri = current.uri,
                            snackbarHostState = hostSnackbar,
                            onBack = ::closeWorkspace,
                            onOpenRun = ::openRun,
                            onOpenFiles = { entry -> openWorkspaceTool(entry.uri, Sheet.Files) },
                            onOpenTerminal = { entry -> openWorkspaceTool(entry.uri, Sheet.Terminal) },
                            onLaunch = ::launch
                        )
                        Route.Chat -> Row(modifier = Modifier.fillMaxSize()) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxHeight()
                            ) {
                                ChatPaneHost(
                                    vm = vm,
                                    user = user,
                                    composerRequests = composerRequests,
                                    snackbarHostState = hostSnackbar,
                                    onBack = ::closeChat,
                                    onAttach = { sheet = Sheet.Attach },
                                    onPickModel = { sheet = Sheet.Models },
                                    onPickWorkspace = { sheet = Sheet.WorkspacePicker },
                                    onOpenFiles = { openChatTool(Sheet.Files) },
                                    onOpenTerminal = { openChatTool(Sheet.Terminal) },
                                    onOpenWork = { row ->
                                        toolsWorkspaceUri = null
                                        if (isExpanded) {
                                            val showingSame = vm.artifactUi.value.state is ArtifactState.Hidden &&
                                                sheet == Sheet.Work && selectedWorkKey == row.key
                                            vm.workspaceController.closeArtifact()
                                            selectedWorkKey = if (showingSame) null else row.key
                                            sheet = if (showingSame) Sheet.None else Sheet.Work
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
                                    onMention = mention,
                                    onDismissSheet = {
                                        sheet = Sheet.None
                                        selectedWorkKey = null
                                    }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    SheetsHost(
        vm = vm,
        sheet = sheet,
        docked = chatToolsDocked,
        selectedWorkKey = selectedWorkKey,
        toolsWorkspaceUri = toolsWorkspaceUri,
        newWorkspaceUrl = newWorkspaceUrl,
        user = user,
        themeMode = themeMode,
        onThemeModeChange = onThemeModeChange,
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
        onMentionFile = {
            sheet = Sheet.None
            composerChannel.trySend(ComposerRequest.Insert("@"))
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

    if (!(isExpanded && chatOpen)) {
        ArtifactHost(vm = vm, onMention = mention)
    }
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
    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
    ) {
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
        AnimatedVisibility(
            visible = !imeVisible,
            enter = fadeIn(motion.fastEffectsSpec()) + expandVertically(tween(180)),
            exit = fadeOut(motion.fastEffectsSpec()) + shrinkVertically(tween(140))
        ) {
            OrchTabBar(selected = tab, onSelect = onTabChange)
        }
    }
}
