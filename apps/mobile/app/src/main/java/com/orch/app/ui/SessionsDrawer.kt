package com.orch.app.ui

import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import android.text.format.DateUtils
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.protocol.BudgetStatusDto
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchDivider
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

@Composable
fun SessionsDrawer(
    projects: List<ProjectDto>,
    projectsFailed: Boolean,
    sessions: List<SessionSummaryDto>,
    hasMoreSessions: Boolean = false,
    loadingMoreSessions: Boolean = false,
    onLoadMoreSessions: () -> Unit = {},
    loadFailed: Boolean,
    onRetry: () -> Unit,
    activeId: String,
    userName: String?,
    userPhotoUrl: String? = null,
    budget: BudgetStatusDto? = null,
    onConnectorsScreen: Boolean,
    connectedConnectorCount: Int,
    onNewChat: () -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onDelete: (String) -> Unit,
    onAccount: () -> Unit,
    drawerHazeState: HazeState? = null
) {
    var pendingDeleteSession by remember { mutableStateOf<SessionSummaryDto?>(null) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }

    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000L)
            nowMillis = System.currentTimeMillis()
        }
    }

    val trimmedQuery = searchQuery.trim()
    val isSearching = trimmedQuery.isNotEmpty()

    val workspaceNames = remember(projects) {
        projects.associate { normalizeWorkspacePath(it.workspaceUri) to it.name }
    }

    fun workspaceNameFor(session: SessionSummaryDto): String {
        if (isScratchWorkspace(session.workspaceUri)) return DEFAULT_WORKSPACE_NAME
        val normalized = normalizeWorkspacePath(session.workspaceUri)
        return workspaceNames[normalized] ?: DEFAULT_WORKSPACE_NAME
    }

    val filteredSessions = remember(sessions, workspaceNames, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            sessions
        } else {
            sessions.filter { session ->
                val title = session.title.ifBlank { "New chat" }
                val workspace = workspaceNameFor(session)
                title.contains(trimmedQuery, ignoreCase = true) ||
                    workspace.contains(trimmedQuery, ignoreCase = true)
            }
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
                Surface(
                    onClick = onNewChat,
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
                placeholder = "Search chats…",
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

            if (isSearching && filteredSessions.isEmpty()) {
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
            } else if (filteredSessions.isEmpty() && !loadFailed) {
                item(key = "chats-empty") {
                    Text(
                        text = "No chats yet",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.70f),
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 32.dp)
                    )
                }
            } else {
                items(filteredSessions, key = { it.id }) { session ->
                    SessionItem(
                        session = session,
                        workspaceName = workspaceNameFor(session),
                        nowMillis = nowMillis,
                        selected = !onConnectorsScreen && session.id == activeId,
                        onClick = { onOpen(session.id) },
                        onLongClick = { pendingDeleteSession = session },
                        modifier = Modifier.animateItem(
                            fadeInSpec = tween(180),
                            placementSpec = OrchMotion.GentleOffset,
                            fadeOutSpec = tween(140)
                        )
                    )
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
                        val limitReached = budget != null && budget.exceeded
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
}

@Composable
private fun SessionItem(
    session: SessionSummaryDto,
    workspaceName: String,
    nowMillis: Long,
    selected: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val shape = MaterialTheme.shapes.medium
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val relativeTime = remember(updatedMs, nowMillis) {
        if (updatedMs > 0L) {
            formatRelativeTime(updatedMs, nowMillis)
        } else {
            null
        }
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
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
                onLongClick = onLongClick,
                onLongClickLabel = "Delete chat"
            )
            .padding(horizontal = 12.dp, vertical = 8.dp)
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f)
        ) {
            val titleStyle = MaterialTheme.typography.titleSmall.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
            )
            val titleText = session.title.ifBlank { "New chat" }
            if (session.isRunning) {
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
            Text(
                text = workspaceName,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (relativeTime != null) {
            Text(
                text = relativeTime,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.80f),
                maxLines = 1
            )
        }
    }
}

private fun formatRelativeTime(timestampMillis: Long, nowMillis: Long): String {
    if (timestampMillis <= 0L) return ""
    if ((nowMillis - timestampMillis) < DateUtils.MINUTE_IN_MILLIS) return "Now"
    return DateUtils.getRelativeTimeSpanString(
        timestampMillis,
        nowMillis,
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE
    ).toString()
}
