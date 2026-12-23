package com.orch.app.ui

import android.text.format.DateUtils
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.orch.app.R
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchSwipeToDeleteBox
import com.orch.app.ui.components.OrchUserAvatar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchWarning
import kotlinx.coroutines.delay

private data class WorkspaceGroupUi(
    val key: String,
    val uri: String,
    val label: String,
    val subtitle: String?,
    val deletable: Boolean,
    val threads: List<ThreadSummary>
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    workspaces: List<WorkspaceRef>,
    workspacesFailed: Boolean,
    deletingWorkspaceUri: String?,
    sessions: List<ThreadSummary>,
    loadFailed: Boolean,
    onRetry: () -> Unit,
    activeId: String?,
    userName: String?,
    userEmail: String? = null,
    userPhotoUrl: String? = null,
    connectedConnectorCount: Int,
    snackbarHostState: SnackbarHostState? = null,
    onNewChatInWorkspace: (workspaceUri: String) -> Unit,
    onNewWorkspace: () -> Unit,
    onDeleteWorkspace: (workspaceUri: String) -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onDeleteThread: (String) -> Unit,
    onAccount: () -> Unit
) {
    var pendingDeleteThreadId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingDeleteWorkspaceUri by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedWorkspaceUri by rememberSaveable { mutableStateOf<String?>(null) }
    val searchState = rememberTextFieldState()
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val lifecycleOwner = LocalLifecycleOwner.current

    LaunchedEffect(workspaces) {
        val current = selectedWorkspaceUri ?: return@LaunchedEffect
        val normCurrent = normalizeWorkspacePath(current)
        if (!isScratchWorkspace(current) && workspaces.none { !isScratchWorkspace(it.workspaceUri) && normalizeWorkspacePath(it.workspaceUri) == normCurrent }) {
            selectedWorkspaceUri = null
        }
    }

    val hasSessions = sessions.isNotEmpty()
    LaunchedEffect(hasSessions, lifecycleOwner) {
        if (!hasSessions) return@LaunchedEffect
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            nowMillis = System.currentTimeMillis()
            while (true) {
                delay(60_000L)
                nowMillis = System.currentTimeMillis()
            }
        }
    }

    val trimmedQuery = searchState.text.toString().trim()
    val isSearching = trimmedQuery.isNotEmpty()

    val workspaceGroups = remember(workspaces, sessions, trimmedQuery) {
        val namedWorkspaces = workspaces.filterNot { isScratchWorkspace(it.workspaceUri) }
        val knownKeys = namedWorkspaces.mapTo(HashSet()) { normalizeWorkspacePath(it.workspaceUri) }
        val defaultKey = normalizeWorkspacePath(OrchConstants.CLOUD_DEFAULT_WORKSPACE)
        val grouped = linkedMapOf<String, MutableList<ThreadSummary>>()
        grouped[defaultKey] = mutableListOf()
        for (ws in namedWorkspaces) {
            grouped.getOrPut(normalizeWorkspacePath(ws.workspaceUri)) { mutableListOf() }
        }
        for (session in sessions) {
            val sessionKey = normalizeWorkspacePath(session.workspaceUri)
            val targetKey = if (sessionKey.isNotEmpty() && sessionKey in knownKeys) {
                sessionKey
            } else {
                defaultKey
            }
            grouped.getOrPut(targetKey) { mutableListOf() }.add(session)
        }

        val allGroups = buildList {
            add(
                WorkspaceGroupUi(
                    key = defaultKey,
                    uri = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
                    label = OrchConstants.DEFAULT_WORKSPACE_LABEL,
                    subtitle = "Cloud workspace",
                    deletable = false,
                    threads = grouped[defaultKey].orEmpty()
                )
            )
            for (ws in namedWorkspaces) {
                val key = normalizeWorkspacePath(ws.workspaceUri)
                add(
                    WorkspaceGroupUi(
                        key = key,
                        uri = ws.workspaceUri,
                        label = ws.label.ifBlank { ws.workspaceUri },
                        subtitle = ws.repoUrl?.takeIf { it.isNotBlank() } ?: ws.workspaceUri,
                        deletable = true,
                        threads = grouped[key].orEmpty()
                    )
                )
            }
        }

        if (trimmedQuery.isEmpty()) {
            allGroups
        } else {
            allGroups.mapNotNull { group ->
                val groupMatches = group.label.contains(trimmedQuery, ignoreCase = true) ||
                    (group.subtitle?.contains(trimmedQuery, ignoreCase = true) == true)
                val matchingThreads = group.threads.filter { session ->
                    val title = session.title.ifBlank { "New chat" }
                    val workspace = session.workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
                    title.contains(trimmedQuery, ignoreCase = true) ||
                        workspace.contains(trimmedQuery, ignoreCase = true)
                }
                when {
                    matchingThreads.isNotEmpty() -> group.copy(threads = matchingThreads)
                    groupMatches -> group
                    else -> null
                }
            }
        }
    }

    val normalizedDeletingUri = remember(deletingWorkspaceUri) {
        deletingWorkspaceUri?.let { normalizeWorkspacePath(it) }
    }
    val selectedWorkspaceKey = remember(selectedWorkspaceUri) {
        selectedWorkspaceUri?.let { normalizeWorkspacePath(it) }
    }
    val selectedWorkspaceLabel = remember(selectedWorkspaceKey, workspaces) {
        if (selectedWorkspaceKey == null) {
            null
        } else if (selectedWorkspaceKey == normalizeWorkspacePath(OrchConstants.CLOUD_DEFAULT_WORKSPACE)) {
            OrchConstants.DEFAULT_WORKSPACE_LABEL
        } else {
            workspaces.firstOrNull { normalizeWorkspacePath(it.workspaceUri) == selectedWorkspaceKey }?.label
        }
    }
    val effectiveWorkspaceUri = selectedWorkspaceUri ?: OrchConstants.CLOUD_DEFAULT_WORKSPACE
    val pendingDeleteWorkspace = remember(workspaces, pendingDeleteWorkspaceUri) {
        pendingDeleteWorkspaceUri?.let { target ->
            val norm = normalizeWorkspacePath(target)
            workspaces.firstOrNull { normalizeWorkspacePath(it.workspaceUri) == norm }
        }
    }

    Scaffold(
        topBar = {
            Surface(shadowElevation = 6.dp) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    TopAppBar(
                        title = {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Image(
                                    painter = painterResource(id = R.drawable.ic_orch_logo),
                                    contentDescription = stringResource(R.string.app_name),
                                    contentScale = ContentScale.Fit,
                                    modifier = Modifier.size(28.dp)
                                )
                                Text(
                                    text = stringResource(R.string.app_name),
                                    style = MaterialTheme.typography.titleLarge,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                            }
                        },
                        actions = {
                            IconButton(
                                onClick = onConnectors,
                                modifier = Modifier.testTag("home_connectors_button")
                            ) {
                                BadgedBox(
                                    badge = {
                                        if (connectedConnectorCount > 0) {
                                            Badge(
                                                containerColor = MaterialTheme.colorScheme.tertiary,
                                                contentColor = MaterialTheme.colorScheme.onTertiary
                                            ) {
                                                Text("$connectedConnectorCount")
                                            }
                                        }
                                    }
                                ) {
                                    Codicon(
                                        glyph = Codicons.Extensions,
                                        contentDescription = "Connectors"
                                    )
                                }
                            }
                            IconButton(
                                onClick = onNewWorkspace,
                                enabled = deletingWorkspaceUri == null,
                                modifier = Modifier.testTag("home_new_workspace_button")
                            ) {
                                Codicon(
                                    glyph = Codicons.NewFolder,
                                    contentDescription = "New workspace"
                                )
                            }
                            IconButton(
                                onClick = onAccount,
                                modifier = Modifier.testTag("home_account_button")
                            ) {
                                OrchUserAvatar(
                                    photoUrl = userPhotoUrl,
                                    fallbackLabel = userName?.takeIf { it.isNotBlank() } ?: userEmail?.trim()?.takeIf { it.isNotEmpty() },
                                    size = 30.dp,
                                    initialStyle = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                    contentDescription = "Account"
                                )
                            }
                        }
                    )
                    OrchSearchBar(
                        state = searchState,
                        placeholder = "Search workspaces & chats…",
                        inputTestTag = "home_search_input",
                        modifier = Modifier
                            .padding(horizontal = OrchDimens.ScreenPadding)
                            .padding(bottom = 12.dp)
                    )
                }
            }
        },
        bottomBar = {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.navigationBars)
                    .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
            ) {
                OrchPrimaryButton(
                    text = selectedWorkspaceLabel?.let { "New conversation · $it" } ?: "New conversation",
                    onClick = { onNewChatInWorkspace(effectiveWorkspaceUri) },
                    enabled = deletingWorkspaceUri == null,
                    icon = Codicons.Add,
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .fillMaxWidth()
                        .testTag("home_new_conversation_button")
                )
            }
        },
        snackbarHost = {
            if (snackbarHostState != null) {
                SnackbarHost(
                    hostState = snackbarHostState,
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .padding(horizontal = OrchDimens.ScreenPadding)
                )
            }
        },
        contentWindowInsets = WindowInsets(0)
    ) { innerPadding ->
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            LazyColumn(
                contentPadding = PaddingValues(
                    start = OrchDimens.ScreenPadding,
                    end = OrchDimens.ScreenPadding,
                    top = 12.dp,
                    bottom = 16.dp
                ),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .widthIn(max = OrchDimens.ContentMaxWidth)
                    .fillMaxSize()
                    .imePadding()
            ) {
                if (workspacesFailed || loadFailed) {
                    item(key = "load-failed") {
                        OrchBanner(
                            text = "Couldn't refresh everything",
                            isError = true,
                            actionLabel = "Retry",
                            onAction = onRetry,
                            modifier = Modifier.padding(bottom = OrchDimens.TightGap)
                        )
                    }
                }

                if (isSearching && workspaceGroups.isEmpty()) {
                    item(key = "search-empty") {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 48.dp)
                        ) {
                            Codicon(
                                glyph = Codicons.Search,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                                size = 22.dp
                            )
                            Text(
                                text = "No matches for \"$trimmedQuery\"",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center
                            )
                            TextButton(onClick = { searchState.clearText() }) {
                                Text(
                                    text = "Clear search",
                                    color = MaterialTheme.colorScheme.primary
                                )
                            }
                        }
                    }
                } else {
                    workspaceGroups.forEachIndexed { groupIndex, group ->
                        val isDeletingGroup = normalizedDeletingUri != null && group.key == normalizedDeletingUri
                        val isSelectedGroup = selectedWorkspaceKey != null && group.key == selectedWorkspaceKey
                        item(key = "ws:${group.key}") {
                            val headerContent: @Composable () -> Unit = {
                                WorkspaceSectionHeader(
                                    label = group.label,
                                    subtitle = group.subtitle,
                                    selected = isSelectedGroup,
                                    deleting = isDeletingGroup,
                                    enabled = deletingWorkspaceUri == null,
                                    onClick = {
                                        selectedWorkspaceUri = if (isSelectedGroup) null else group.uri
                                    }
                                )
                            }
                            Column(modifier = Modifier.animateItem()) {
                                if (groupIndex > 0) {
                                    HorizontalDivider(
                                        color = MaterialTheme.colorScheme.outlineVariant,
                                        modifier = Modifier.padding(top = 8.dp, bottom = 4.dp)
                                    )
                                }
                                if (group.deletable) {
                                    OrchSwipeToDeleteBox(
                                        enabled = deletingWorkspaceUri == null,
                                        onRequestDelete = { pendingDeleteWorkspaceUri = group.uri },
                                        shape = MaterialTheme.shapes.small
                                    ) {
                                        headerContent()
                                    }
                                } else {
                                    headerContent()
                                }
                            }
                        }

                        if (group.threads.isEmpty()) {
                            item(key = "ws-empty:${group.key}") {
                                Text(
                                    text = "No chats yet",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                                    modifier = Modifier
                                        .animateItem()
                                        .padding(start = 24.dp, top = 2.dp, bottom = 6.dp)
                                )
                            }
                        } else {
                            items(group.threads, key = { "thread:${it.id}" }) { session ->
                                OrchSwipeToDeleteBox(
                                    onRequestDelete = { pendingDeleteThreadId = session.id },
                                    shape = MaterialTheme.shapes.small,
                                    modifier = Modifier.animateItem()
                                ) {
                                    SessionItem(
                                        session = session,
                                        nowMillis = nowMillis,
                                        selected = session.id == activeId,
                                        onClick = { onOpen(session.id) }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .height(10.dp)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Black.copy(alpha = 0.85f), Color.Transparent)
                        )
                    )
            )

            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .height(10.dp)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.85f))
                        )
                    )
            )
        }
    }

    pendingDeleteThreadId?.let { id ->
        OrchAlertDialog(
            title = "Delete chat?",
            onDismiss = { pendingDeleteThreadId = null },
            confirmLabel = "Delete",
            destructive = true,
            onConfirm = {
                pendingDeleteThreadId = null
                onDeleteThread(id)
            }
        ) {
            Text(
                text = "This removes the conversation history and saved attachments. The workspace and its files are kept.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }

    pendingDeleteWorkspace?.let { ws ->
        OrchAlertDialog(
            title = "Delete workspace?",
            onDismiss = { pendingDeleteWorkspaceUri = null },
            confirmLabel = "Delete",
            destructive = true,
            onConfirm = {
                pendingDeleteWorkspaceUri = null
                onDeleteWorkspace(ws.workspaceUri)
            }
        ) {
            Text(
                text = "This permanently deletes ${ws.label}, all its conversations, workspace policies, and its cloud sandbox. This can't be undone.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun WorkspaceSectionHeader(
    label: String,
    subtitle: String?,
    selected: Boolean,
    deleting: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val rowBg = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background
    val contentColor = if (selected) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurface

    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = MaterialTheme.shapes.small,
        color = rowBg,
        contentColor = contentColor,
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .padding(horizontal = 12.dp, vertical = 8.dp)
        ) {
            Codicon(
                glyph = Codicons.Folder,
                contentDescription = null,
                tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                size = 18.dp
            )
            Column(
                verticalArrangement = Arrangement.spacedBy(1.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = contentColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            if (deleting) {
                CircularProgressIndicator(
                    modifier = Modifier.size(18.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.error
                )
            } else if (selected) {
                Codicon(
                    glyph = Codicons.Check,
                    contentDescription = "Selected workspace",
                    tint = MaterialTheme.colorScheme.primary,
                    size = 18.dp
                )
            }
        }
    }
}

@Composable
private fun SessionItem(
    session: ThreadSummary,
    nowMillis: Long,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val relativeTime = remember(updatedMs, nowMillis) {
        if (updatedMs > 0L) formatRelativeTime(updatedMs, nowMillis) else null
    }
    val waitingApproval = session.activeRunStatus == RunStatus.WAITING_INTERACTION
    val running = session.isRunning()
    val itemBg = if (selected) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background
    val contentColor = if (selected) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurface

    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.small,
        color = itemBg,
        contentColor = contentColor,
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .padding(start = 24.dp, end = 12.dp, top = 8.dp, bottom = 8.dp)
        ) {
            if (running) {
                CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 1.5.dp
                )
            } else if (waitingApproval) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(OrchWarning)
                )
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier.weight(1f)
            ) {
                val titleStyle = MaterialTheme.typography.titleSmall.copy(
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                )
                Text(
                    text = session.title.ifBlank { "New chat" },
                    style = titleStyle,
                    color = contentColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (waitingApproval) {
                    Text(
                        text = "Waiting",
                        style = MaterialTheme.typography.bodySmall,
                        color = OrchWarning,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            if (relativeTime != null) {
                Text(
                    text = relativeTime,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
            }
        }
    }
}

private fun formatRelativeTime(timestampMillis: Long, nowMillis: Long): String {
    if ((nowMillis - timestampMillis) < DateUtils.MINUTE_IN_MILLIS) return "Now"
    return DateUtils.getRelativeTimeSpanString(
        timestampMillis,
        nowMillis,
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE
    ).toString()
}
