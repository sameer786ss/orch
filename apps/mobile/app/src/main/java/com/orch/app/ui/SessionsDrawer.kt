package com.orch.app.ui

import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.SessionSummary
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchObsidianDeep
import com.orch.app.ui.theme.OrchPulsingDot
import com.orch.app.ui.theme.OrchRunningPulse
import com.orch.app.ui.theme.OrchSuccess
import com.orch.app.ui.theme.obsidianFrostedDrawer
import dev.chrisbanes.haze.HazeState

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

    val trimmedQuery = searchQuery.trim()
    val isSearching = trimmedQuery.isNotEmpty()

    val sessionsByWorkspace = remember(sessions) { sessions.groupBy { it.workspacePath } }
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
                project to sessionsByWorkspace[project.workspace].orEmpty()
            }
        } else {
            projects.mapNotNull { project ->
                val projectSessions = sessionsByWorkspace[project.workspace].orEmpty()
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
                horizontalArrangement = Arrangement.spacedBy(8.dp),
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
                    style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f)
                )
                IconButton(
                    onClick = onNewProject,
                    modifier = Modifier.testTag("drawer_new_project_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(36.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.85f))
                            .border(OrchGlass.cardBorder(), CircleShape)
                    ) {
                        Codicon(
                            glyph = Codicons.NewFolder,
                            contentDescription = "New project",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 17.dp
                        )
                    }
                }
                Surface(
                    onClick = { onNewChatInProject(activeProjectId) },
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier
                        .heightIn(min = 38.dp)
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

            DrawerSearchBar(
                query = searchQuery,
                onQueryChange = { searchQuery = it }
            )

            Surface(
                onClick = onConnectors,
                shape = RoundedCornerShape(14.dp),
                color = if (onConnectorsScreen) {
                    OrchGlassHighlight.copy(alpha = 0.12f)
                } else {
                    MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.78f)
                },
                border = if (onConnectorsScreen) {
                    OrchGlass.specularBorder(topAlpha = 0.26f, bottomAlpha = 0.08f)
                } else {
                    OrchGlass.cardBorder()
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 46.dp)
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
                            OrchPulsingDot(color = OrchSuccess, size = 6.dp)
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
                        size = 14.dp
                    )
                }
            }
        }

        HorizontalDivider(
            thickness = 0.75.dp,
            color = OrchGlassHighlight.copy(alpha = 0.08f)
        )

        val generalExpanded = isSearching || GENERAL_SECTION_KEY !in collapsedKeys
        val showGeneralSection = !isSearching || filteredGeneralSessions.isNotEmpty() ||
            "general".contains(trimmedQuery, ignoreCase = true)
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
                        GeneralHeader(
                            selected = !onConnectorsScreen && activeProjectId == null,
                            expanded = generalExpanded,
                            count = filteredGeneralSessions.size,
                            onToggleExpand = { toggleCollapse(GENERAL_SECTION_KEY) },
                            onNewChat = { onNewChatInProject(null) },
                            modifier = Modifier.animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = OrchMotion.GentleOffset,
                                fadeOutSpec = tween(140)
                            )
                        )
                    }
                    if (generalExpanded) {
                        if (filteredGeneralSessions.isEmpty()) {
                            item(key = "empty:general") {
                                EmptyWorkspaceRow(
                                    label = "Open General workspace",
                                    onClick = { onSelectProject(null) },
                                    modifier = Modifier.animateItem(
                                        fadeInSpec = tween(180),
                                        placementSpec = OrchMotion.GentleOffset,
                                        fadeOutSpec = tween(140)
                                    )
                                )
                            }
                        } else {
                            items(filteredGeneralSessions, key = { it.id }) { session ->
                                SessionItem(
                                    session = session,
                                    selected = !onConnectorsScreen && session.id == activeId,
                                    onClick = { onOpen(session.id) },
                                    onLongPressDelete = { pendingDeleteSession = session },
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
                    item(key = projectKey) {
                        ProjectHeader(
                            project = project,
                            selected = !onConnectorsScreen && project.id == activeProjectId,
                            expanded = projectExpanded,
                            count = projectSessions.size,
                            deleting = deletingProjectId == project.id,
                            onToggleExpand = { toggleCollapse(projectKey) },
                            onNewChat = { onNewChatInProject(project.id) },
                            onLongPressDelete = { pendingDeleteProject = project },
                            modifier = Modifier.animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = OrchMotion.GentleOffset,
                                fadeOutSpec = tween(140)
                            )
                        )
                    }
                    if (projectExpanded) {
                        if (projectSessions.isEmpty()) {
                            item(key = "empty:${project.id}") {
                                EmptyWorkspaceRow(
                                    label = "Open ${project.name} workspace",
                                    onClick = { onSelectProject(project.id) },
                                    modifier = Modifier.animateItem(
                                        fadeInSpec = tween(180),
                                        placementSpec = OrchMotion.GentleOffset,
                                        fadeOutSpec = tween(140)
                                    )
                                )
                            }
                        } else {
                            items(projectSessions, key = { it.id }) { session ->
                                SessionItem(
                                    session = session,
                                    selected = !onConnectorsScreen && session.id == activeId,
                                    onClick = { onOpen(session.id) },
                                    onLongPressDelete = { pendingDeleteSession = session },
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
                                color = MaterialTheme.colorScheme.onSurfaceVariant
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

            if (sessions.isNotEmpty() || projects.isNotEmpty()) {
                item(key = "long-press-hint") {
                    Text(
                        text = "Hold a chat or project to delete",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.58f),
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = OrchMotion.GentleOffset,
                                fadeOutSpec = tween(140)
                            )
                            .padding(top = 12.dp, bottom = 6.dp)
                    )
                }
            }
        }

        HorizontalDivider(
            thickness = 0.75.dp,
            color = OrchGlassHighlight.copy(alpha = 0.08f)
        )

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 12.dp, vertical = 10.dp)
        ) {
            Surface(
                onClick = onAccount,
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.80f),
                border = OrchGlass.cardBorder(),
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
                    OrchIconBadge(
                        size = OrchDimens.AvatarSmall,
                        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                        shape = CircleShape
                    ) {
                        Text(
                            text = (userName ?: "?").take(1).uppercase(),
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = userName ?: "Account",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = "Account & usage",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Codicon(
                        glyph = Codicons.ChevronRight,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 15.dp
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
private fun DrawerSearchBar(
    query: String,
    onQueryChange: (String) -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .height(42.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(OrchObsidianDeep.copy(alpha = 0.85f))
            .border(
                border = OrchGlass.cardBorder(highlighted = query.isNotEmpty()),
                shape = RoundedCornerShape(14.dp)
            )
            .padding(horizontal = 12.dp)
    ) {
        Codicon(
            glyph = Codicons.Search,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 16.dp
        )
        Box(
            contentAlignment = Alignment.CenterStart,
            modifier = Modifier.weight(1f)
        ) {
            if (query.isEmpty()) {
                Text(
                    text = "Search chats & projects…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("drawer_search_input")
            )
        }
        AnimatedVisibility(visible = query.isNotEmpty()) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable { onQueryChange("") }
            ) {
                Codicon(
                    glyph = Codicons.Close,
                    contentDescription = "Clear search",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp
                )
            }
        }
    }
}

@Composable
private fun EmptyWorkspaceRow(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Text(
        text = label,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.82f),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 22.dp, end = 6.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 9.dp)
    )
}

@Composable
private fun GeneralHeader(
    selected: Boolean,
    expanded: Boolean,
    count: Int,
    onToggleExpand: () -> Unit,
    onNewChat: () -> Unit,
    modifier: Modifier = Modifier
) {
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "generalChevron"
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 4.dp, bottom = 2.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) OrchGlassHighlight.copy(alpha = 0.08f) else Color.Transparent)
            .then(
                if (selected) {
                    Modifier.border(OrchGlass.cardBorder(highlighted = true), RoundedCornerShape(12.dp))
                } else {
                    Modifier
                }
            )
            .clickable(onClick = onToggleExpand)
            .padding(start = 10.dp, end = 2.dp, top = 4.dp, bottom = 4.dp)
    ) {
        Codicon(
            glyph = Codicons.ChevronRight,
            contentDescription = if (expanded) "Collapse General" else "Expand General",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 14.dp,
            modifier = Modifier.rotate(chevronRotation)
        )
        Spacer(Modifier.size(8.dp))
        Codicon(
            glyph = Codicons.Folder,
            contentDescription = null,
            tint = if (selected) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
            size = 15.dp
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 8.dp)
        ) {
            Text(
                text = "General",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = "Scratch workspace · $count",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        IconButton(onClick = onNewChat) {
            Codicon(
                glyph = Codicons.Add,
                contentDescription = "New general chat",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 17.dp
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ProjectHeader(
    project: CloudProjectDto,
    selected: Boolean,
    expanded: Boolean,
    count: Int,
    deleting: Boolean,
    onToggleExpand: () -> Unit,
    onNewChat: () -> Unit,
    onLongPressDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptics = LocalHapticFeedback.current
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "projectChevron"
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 8.dp, bottom = 2.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) OrchGlassHighlight.copy(alpha = 0.08f) else Color.Transparent)
            .then(
                if (selected) {
                    Modifier.border(OrchGlass.cardBorder(highlighted = true), RoundedCornerShape(12.dp))
                } else {
                    Modifier
                }
            )
            .combinedClickable(
                enabled = !deleting,
                onClick = onToggleExpand,
                onLongClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    onLongPressDelete()
                }
            )
            .padding(start = 10.dp, end = 2.dp, top = 4.dp, bottom = 4.dp)
    ) {
        Codicon(
            glyph = Codicons.ChevronRight,
            contentDescription = if (expanded) "Collapse ${project.name}" else "Expand ${project.name}",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 14.dp,
            modifier = Modifier.rotate(chevronRotation)
        )
        Spacer(Modifier.size(8.dp))
        Codicon(
            glyph = Codicons.Folder,
            contentDescription = null,
            tint = if (selected) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
            size = 15.dp
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 8.dp)
        ) {
            Text(
                text = project.name,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            val subtitle = project.repoUrl.ifBlank { project.repoDir }
            val meta = if (subtitle.isNotBlank()) "$subtitle · $count" else "$count chats"
            Text(
                text = meta,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (deleting) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier.size(OrchDimens.TouchTarget)
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.error
                )
            }
        } else {
            IconButton(onClick = onNewChat) {
                Codicon(
                    glyph = Codicons.Add,
                    contentDescription = "New chat in ${project.name}",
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
    selected: Boolean,
    onClick: () -> Unit,
    onLongPressDelete: () -> Unit,
    modifier: Modifier = Modifier
) {
    val haptics = LocalHapticFeedback.current
    val shape = RoundedCornerShape(12.dp)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 18.dp, end = 2.dp)
            .heightIn(min = 46.dp)
            .clip(shape)
            .background(
                if (selected) {
                    OrchGlassHighlight.copy(alpha = 0.11f)
                } else {
                    Color.Transparent
                }
            )
            .then(
                if (selected) {
                    Modifier.border(
                        border = OrchGlass.specularBorder(topAlpha = 0.22f, bottomAlpha = 0.06f),
                        shape = shape
                    )
                } else {
                    Modifier
                }
            )
            .combinedClickable(
                onClick = onClick,
                onLongClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    onLongPressDelete()
                }
            )
            .padding(horizontal = 12.dp, vertical = 7.dp)
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = session.title ?: "New chat",
                style = MaterialTheme.typography.titleSmall.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = if (selected) {
                    MaterialTheme.colorScheme.onSurface
                } else {
                    MaterialTheme.colorScheme.onSurface.copy(alpha = 0.90f)
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (session.updatedAt > 0) {
                Text(
                    text = DateUtils.getRelativeTimeSpanString(
                        session.updatedAt,
                        System.currentTimeMillis(),
                        DateUtils.MINUTE_IN_MILLIS
                    ).toString(),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        if (session.running) {
            OrchPulsingDot(
                color = OrchRunningPulse,
                size = 8.dp
            )
        }
    }
}
