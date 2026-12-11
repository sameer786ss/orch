package com.orch.app.ui

import android.text.format.DateUtils
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.protocol.BudgetDto
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.SessionSummary
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchHeaderIconButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchUserAvatar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchShimmerText
import com.orch.app.ui.theme.OrchSuccess
import com.orch.app.ui.theme.obsidianFrostedDrawer
import dev.chrisbanes.haze.HazeState
import kotlinx.coroutines.delay

private const val GENERAL_SECTION_KEY = "__general__"

@Composable
fun SessionsDrawer(
    projects: List<CloudProjectDto>,
    projectsFailed: Boolean,
    activeProjectId: String?,
    deletingProjectId: String?,
    sessions: List<SessionSummary>,
    hasMoreSessions: Boolean = false,
    loadingMoreSessions: Boolean = false,
    onLoadMoreSessions: () -> Unit = {},
    loadFailed: Boolean,
    onRetry: () -> Unit,
    activeId: String,
    userName: String?,
    userPhotoUrl: String? = null,
    budget: BudgetDto? = null,
    onConnectorsScreen: Boolean,
    connectedConnectorCount: Int,
    onNewProject: () -> Unit,
    onSelectProject: (String?) -> Unit,
    onNewChatInProject: (String?) -> Unit,
    onDeleteProject: (String) -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onDelete: (String) -> Unit,
    onAccount: () -> Unit,
    drawerHazeState: HazeState? = null
) {
    var pendingDeleteSession by remember { mutableStateOf<SessionSummary?>(null) }
    var pendingDeleteProject by remember { mutableStateOf<CloudProjectDto?>(null) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var collapsedKeys by rememberSaveable { mutableStateOf(listOf<String>()) }
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }

    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000L)
            nowMillis = System.currentTimeMillis()
        }
    }

    val trimmedQuery = searchQuery.trim()
    val isSearching = trimmedQuery.isNotEmpty()

    val sessionsByWorkspace = remember(sessions) {
        sessions.groupBy { normalizeWorkspacePath(it.workspacePath) }
    }
    val allGeneralSessions = remember(sessions) {
        sessions.filter { isScratchWorkspace(it.workspacePath) }
    }

    val filteredGeneralSessions = remember(allGeneralSessions, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            allGeneralSessions
        } else {
            allGeneralSessions.filter { session ->
                (session.title ?: "New chat").contains(trimmedQuery, ignoreCase = true)
            }
        }
    }

    val filteredProjects = remember(projects, sessionsByWorkspace, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            projects.map { project ->
                project to sessionsByWorkspace[normalizeWorkspacePath(project.workspace)].orEmpty()
            }
        } else {
            projects.mapNotNull { project ->
                val projectSessions = sessionsByWorkspace[normalizeWorkspacePath(project.workspace)].orEmpty()
                val projectMatches = project.name.contains(trimmedQuery, ignoreCase = true) ||
                    project.repoUrl.contains(trimmedQuery, ignoreCase = true) ||
                    project.repoDir.contains(trimmedQuery, ignoreCase = true)
                val matchingSessions = if (projectMatches) {
                    projectSessions
                } else {
                    projectSessions.filter { session ->
                        (session.title ?: "New chat").contains(trimmedQuery, ignoreCase = true)
                    }
                }
                if (projectMatches || matchingSessions.isNotEmpty()) {
                    project to matchingSessions
                } else {
                    null
                }
            }
        }
    }

    fun toggleCollapse(key: String) {
        collapsedKeys = if (key in collapsedKeys) {
            collapsedKeys - key
        } else {
            collapsedKeys + key
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .obsidianFrostedDrawer(drawerHazeState)
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 14.dp, vertical = 12.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth()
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
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f)
                )
                OrchHeaderIconButton(
                    onClick = onNewProject,
                    icon = Codicons.NewFolder,
                    contentDescription = "New project",
                    visualSize = 36.dp,
                    iconSize = 17.dp,
                    modifier = Modifier.testTag("drawer_new_project_button")
                )
                Surface(
                    onClick = { onNewChatInProject(activeProjectId) },
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier
                        .heightIn(min = OrchDimens.CompactButtonHeight)
                        .minimumInteractiveComponentSize()
                        .testTag("drawer_new_chat_button")
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp)
                    ) {
                        Codicon(
                            glyph = Codicons.Add,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onPrimary,
                            size = 15.dp
                        )
                        Text(
                            text = "New",
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onPrimary
                        )
                    }
                }
            }

            OrchSearchBar(
                query = searchQuery,
                onQueryChange = { searchQuery = it },
                placeholder = "Search chats & projects…",
                inputTestTag = "drawer_search_input"
            )

            Surface(
                onClick = onConnectors,
                shape = MaterialTheme.shapes.medium,
                color = if (onConnectorsScreen) {
                    OrchGlassHighlight.copy(alpha = 0.12f)
                } else {
                    MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.84f)
                },
                border = OrchGlass.cardBorder(highlighted = onConnectorsScreen),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = OrchDimens.TouchTarget)
                    .testTag("drawer_connectors_button")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    Codicon(
                        glyph = Codicons.Extensions,
                        contentDescription = null,
                        tint = if (onConnectorsScreen) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            OrchGlassHighlight.copy(alpha = 0.80f)
                        },
                        size = 18.dp
                    )
                    Text(
                        text = "Connectors",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f)
                    )
                    if (connectedConnectorCount > 0) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(OrchSuccess.copy(alpha = 0.15f))
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(OrchSuccess)
                            )
                            Text(
                                text = "$connectedConnectorCount",
                                style = MaterialTheme.typography.labelMedium,
                                color = OrchSuccess
                            )
                        }
                    }
                    Codicon(
                        glyph = Codicons.ChevronRight,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 14.dp,
                        autoMirror = true
                    )
                }
            }
        }

        OrchDivider()

        val generalExpanded = isSearching || GENERAL_SECTION_KEY !in collapsedKeys
        val showGeneralSection = !isSearching || filteredGeneralSessions.isNotEmpty() ||
            DEFAULT_WORKSPACE_NAME.contains(trimmedQuery, ignoreCase = true)
        val noSearchResults = isSearching && !showGeneralSection && filteredProjects.isEmpty()

        LazyColumn(
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
            modifier = Modifier.weight(1f)
        ) {
            if (projectsFailed || loadFailed) {
                item(key = "load-failed") {
                    OrchBanner(
                        text = "Couldn't refresh everything",
                        isError = true,
                        actionLabel = "Retry",
                        onAction = onRetry,
                        modifier = Modifier.padding(bottom = OrchDimens.ItemGap)
                    )
                }
            }

            if (noSearchResults) {
                item(key = "search-empty") {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 32.dp)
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
                        TextButton(onClick = { searchQuery = "" }) {
                            Text(
                                text = "Clear search",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                    }
                }
            } else {
                if (showGeneralSection) {
                    item(key = "general-header") {
                        val isGeneralSelected = !onConnectorsScreen && activeProjectId == null
                        val count = filteredGeneralSessions.size
                        WorkspaceSectionHeader(
                            title = DEFAULT_WORKSPACE_NAME,
                            subtitle = if (count == 1) "1 chat" else "$count chats",
                            selected = isGeneralSelected,
                            expanded = generalExpanded,
                            deleting = false,
                            onSelect = {
                                collapsedKeys = collapsedKeys - GENERAL_SECTION_KEY
                                onSelectProject(null)
                            },
                            onToggleExpand = { toggleCollapse(GENERAL_SECTION_KEY) },
                            onNewChat = { onNewChatInProject(null) },
                            onDelete = null,
                            modifier = Modifier
                                .padding(top = 4.dp, bottom = 2.dp)
                                .animateItem(
                                    fadeInSpec = tween(180),
                                    placementSpec = OrchMotion.GentleOffset,
                                    fadeOutSpec = tween(140)
                                )
                        )
                    }
                    if (generalExpanded) {
                        if (filteredGeneralSessions.isEmpty()) {
                            item(key = "empty:general") {
                                EmptyWorkspaceHint()
                            }
                        } else {
                            items(filteredGeneralSessions, key = { it.id }) { session ->
                                SessionItem(
                                    session = session,
                                    nowMillis = nowMillis,
                                    selected = !onConnectorsScreen && session.id == activeId,
                                    onClick = { onOpen(session.id) },
                                    onDelete = { pendingDeleteSession = session },
                                    modifier = Modifier.animateItem(
                                        fadeInSpec = tween(180),
                                        placementSpec = OrchMotion.GentleOffset,
                                        fadeOutSpec = tween(140)
                                    )
                                )
                            }
                        }
                    }
                }

                filteredProjects.forEach { (project, projectSessions) ->
                    val projectKey = "project:${project.id}"
                    val projectExpanded = isSearching || projectKey !in collapsedKeys
                    val isProjectSelected = !onConnectorsScreen && project.id == activeProjectId
                    val repoSubtitle = project.repoUrl.ifBlank { project.repoDir }
                    val meta = if (repoSubtitle.isNotBlank()) {
                        "$repoSubtitle · ${projectSessions.size}"
                    } else if (projectSessions.size == 1) {
                        "1 chat"
                    } else {
                        "${projectSessions.size} chats"
                    }
                    item(key = projectKey) {
                        WorkspaceSectionHeader(
                            title = project.name,
                            subtitle = meta,
                            selected = isProjectSelected,
                            expanded = projectExpanded,
                            deleting = deletingProjectId == project.id,
                            onSelect = {
                                collapsedKeys = collapsedKeys - projectKey
                                onSelectProject(project.id)
                            },
                            onToggleExpand = { toggleCollapse(projectKey) },
                            onNewChat = { onNewChatInProject(project.id) },
                            onDelete = { pendingDeleteProject = project },
                            modifier = Modifier
                                .padding(top = 8.dp, bottom = 2.dp)
                                .animateItem(
                                    fadeInSpec = tween(180),
                                    placementSpec = OrchMotion.GentleOffset,
                                    fadeOutSpec = tween(140)
                                )
                        )
                    }
                    if (projectExpanded) {
                        if (projectSessions.isEmpty()) {
                            item(key = "empty:${project.id}") {
                                EmptyWorkspaceHint()
                            }
                        } else {
                            items(projectSessions, key = { it.id }) { session ->
                                SessionItem(
                                    session = session,
                                    nowMillis = nowMillis,
                                    selected = !onConnectorsScreen && session.id == activeId,
                                    onClick = { onOpen(session.id) },
                                    onDelete = { pendingDeleteSession = session },
                                    modifier = Modifier.animateItem(
                                        fadeInSpec = tween(180),
                                        placementSpec = OrchMotion.GentleOffset,
                                        fadeOutSpec = tween(140)
                                    )
                                )
                            }
                        }
                    }
                }
            }

            if (hasMoreSessions && !isSearching) {
                item(key = "load-more-sessions") {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = OrchMotion.GentleOffset,
                                fadeOutSpec = tween(140)
                            )
                            .padding(vertical = 4.dp)
                    ) {
                        if (loadingMoreSessions) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.primary
                            )
                        } else {
                            TextButton(onClick = onLoadMoreSessions) {
                                Text(
                                    text = "Load more chats",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }
            }
        }

        OrchDivider()

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 12.dp, vertical = 10.dp)
        ) {
            Surface(
                onClick = onAccount,
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.84f),
                border = OrchGlass.CardBorder,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 54.dp)
                    .testTag("drawer_account_row")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    OrchUserAvatar(
                        photoUrl = userPhotoUrl,
                        fallbackLabel = userName,
                        size = OrchDimens.AvatarSmall,
                        initialStyle = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold)
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = userName ?: "Account",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        val limitReached = budget != null && !budget.allowed
                        Text(
                            text = if (limitReached) "Usage limit reached" else "Account & usage",
                            style = MaterialTheme.typography.bodySmall,
                            color = if (limitReached) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Codicon(
                        glyph = Codicons.ChevronRight,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 15.dp,
                        autoMirror = true
                    )
                }
            }
        }
    }

    pendingDeleteSession?.let { session ->
        OrchAlertDialog(
            title = "Delete chat?",
            onDismiss = { pendingDeleteSession = null },
            confirmLabel = "Delete",
            confirmColor = MaterialTheme.colorScheme.error,
            onConfirm = {
                onDelete(session.id)
                pendingDeleteSession = null
            }
        ) {
            Text(
                text = "This removes the conversation history and saved attachments. The workspace and its files are kept.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }

    pendingDeleteProject?.let { project ->
        OrchAlertDialog(
            title = "Remove project?",
            onDismiss = { pendingDeleteProject = null },
            confirmLabel = "Remove",
            confirmColor = MaterialTheme.colorScheme.error,
            onConfirm = {
                onDeleteProject(project.id)
                pendingDeleteProject = null
            }
        ) {
            Text(
                text = "This deletes all conversations in ${project.name} and removes its workspace folder from Orch.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun EmptyWorkspaceHint() {
    Text(
        text = "No chats yet",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.65f),
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 30.dp, top = 4.dp, bottom = 6.dp)
    )
}

@Composable
private fun DrawerRowAction(
    onClick: () -> Unit,
    enabled: Boolean = true,
    content: @Composable () -> Unit
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .size(36.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
    ) {
        content()
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun WorkspaceSectionHeader(
    title: String,
    subtitle: String,
    selected: Boolean,
    expanded: Boolean,
    deleting: Boolean,
    onSelect: () -> Unit,
    onToggleExpand: () -> Unit,
    onNewChat: () -> Unit,
    onDelete: (() -> Unit)?,
    modifier: Modifier = Modifier
) {
    val haptics = LocalHapticFeedback.current
    val shape = MaterialTheme.shapes.medium
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "sectionChevron"
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = OrchDimens.TouchTarget)
            .clip(shape)
            .background(if (selected) OrchGlassHighlight.copy(alpha = 0.08f) else Color.Transparent)
            .then(
                if (selected) {
                    Modifier.border(OrchGlass.CardBorderHighlighted, shape)
                } else {
                    Modifier
                }
            )
            .combinedClickable(
                enabled = !deleting,
                role = Role.Button,
                onClick = onSelect,
                onLongClickLabel = if (onDelete != null) "Remove $title" else null,
                onLongClick = if (onDelete != null) {
                    {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        onDelete()
                    }
                } else {
                    null
                }
            )
            .padding(horizontal = 4.dp)
    ) {
        DrawerRowAction(
            onClick = onToggleExpand,
            enabled = !deleting
        ) {
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = if (expanded) "Collapse $title" else "Expand $title",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 14.dp,
                autoMirror = true,
                modifier = Modifier.rotate(chevronRotation)
            )
        }
        Codicon(
            glyph = Codicons.Folder,
            contentDescription = null,
            tint = if (selected) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
            size = 15.dp
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 8.dp, vertical = 4.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (deleting) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier.size(36.dp)
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.error
                )
            }
        } else {
            if (selected && onDelete != null) {
                DrawerRowAction(onClick = onDelete) {
                    Codicon(
                        glyph = Codicons.Trash,
                        contentDescription = "Remove $title",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 16.dp
                    )
                }
            }
            DrawerRowAction(onClick = onNewChat) {
                Codicon(
                    glyph = Codicons.Add,
                    contentDescription = "New chat in $title",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 17.dp
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SessionItem(
    session: SessionSummary,
    nowMillis: Long,
    selected: Boolean,
    onClick: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptics = LocalHapticFeedback.current
    val shape = MaterialTheme.shapes.medium
    val relativeTime = remember(session.updatedAt, nowMillis) {
        if (session.updatedAt > 0L) {
            DateUtils.getRelativeTimeSpanString(
                session.updatedAt,
                nowMillis,
                DateUtils.MINUTE_IN_MILLIS
            ).toString()
        } else {
            null
        }
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 18.dp, end = 2.dp)
            .heightIn(min = 52.dp)
            .clip(shape)
            .background(
                if (selected) OrchGlassHighlight.copy(alpha = 0.11f) else Color.Transparent
            )
            .then(
                if (selected) {
                    Modifier.border(border = OrchGlass.CardBorderHighlighted, shape = shape)
                } else {
                    Modifier
                }
            )
            .combinedClickable(
                role = Role.Button,
                onClick = onClick,
                onLongClickLabel = "Delete chat",
                onLongClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    onDelete()
                }
            )
            .padding(start = 12.dp, end = if (selected) 4.dp else 12.dp, top = 6.dp, bottom = 6.dp)
    ) {
        Column(modifier = Modifier.weight(1f)) {
            val titleStyle = MaterialTheme.typography.titleSmall.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
            )
            val titleText = session.title ?: "New chat"
            if (session.running) {
                OrchShimmerText(
                    text = titleText,
                    style = titleStyle
                )
            } else {
                Text(
                    text = titleText,
                    style = titleStyle,
                    color = if (selected) {
                        MaterialTheme.colorScheme.onSurface
                    } else {
                        MaterialTheme.colorScheme.onSurface.copy(alpha = 0.90f)
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (relativeTime != null) {
                Text(
                    text = relativeTime,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        if (selected) {
            DrawerRowAction(onClick = onDelete) {
                Codicon(
                    glyph = Codicons.Trash,
                    contentDescription = "Delete chat",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 16.dp
                )
            }
        }
    }
}
