package com.orch.app.ui

import android.text.format.DateUtils
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Badge
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.NavigationDrawerItemDefaults
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.orch.app.R
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.BudgetStatus
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchUserAvatar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchWarning
import kotlinx.coroutines.delay

@Composable
fun SessionsDrawer(
    workspacesFailed: Boolean,
    sessions: List<ThreadSummary>,
    loadFailed: Boolean,
    onRetry: () -> Unit,
    activeId: String?,
    userName: String?,
    userEmail: String? = null,
    userPhotoUrl: String? = null,
    budget: BudgetStatus? = null,
    onConnectorsScreen: Boolean,
    connectedConnectorCount: Int,
    onNewChat: () -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onDelete: (String) -> Unit,
    onAccount: () -> Unit
) {
    var pendingDeleteId by rememberSaveable { mutableStateOf<String?>(null) }
    val searchState = rememberTextFieldState()
    var nowMillis by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val lifecycleOwner = LocalLifecycleOwner.current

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

    val filteredSessions = remember(sessions, trimmedQuery) {
        if (trimmedQuery.isEmpty()) {
            sessions
        } else {
            sessions.filter { session ->
                val title = session.title.ifBlank { "New chat" }
                val workspace = session.workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
                title.contains(trimmedQuery, ignoreCase = true) ||
                    workspace.contains(trimmedQuery, ignoreCase = true)
            }
        }
    }
    val displayUserName = userName?.trim()?.takeIf { it.isNotEmpty() } ?: "Signed in"

    Column(modifier = Modifier.fillMaxSize()) {
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 12.dp, vertical = 12.dp)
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
                OrchPrimaryButton(
                    text = "New",
                    onClick = onNewChat,
                    compact = true,
                    icon = Codicons.Add,
                    modifier = Modifier.testTag("drawer_new_chat_button")
                )
            }

            OrchSearchBar(
                state = searchState,
                placeholder = "Search chats…",
                inputTestTag = "drawer_search_input"
            )

            NavigationDrawerItem(
                label = { Text("Connectors") },
                selected = onConnectorsScreen,
                onClick = onConnectors,
                icon = {
                    Codicon(
                        glyph = Codicons.Extensions,
                        contentDescription = null,
                        size = 18.dp
                    )
                },
                badge = if (connectedConnectorCount > 0) {
                    {
                        Badge(
                            containerColor = MaterialTheme.colorScheme.tertiary,
                            contentColor = MaterialTheme.colorScheme.onTertiary
                        ) {
                            Text("$connectedConnectorCount")
                        }
                    }
                } else {
                    null
                },
                modifier = Modifier
                    .padding(NavigationDrawerItemDefaults.ItemPadding)
                    .testTag("drawer_connectors_button")
            )
        }

        HorizontalDivider()

        LazyColumn(
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
            modifier = Modifier.weight(1f)
        ) {
            if (workspacesFailed || loadFailed) {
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
                        TextButton(onClick = { searchState.clearText() }) {
                            Text(
                                text = "Clear search",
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
                        workspaceName = session.workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL },
                        nowMillis = nowMillis,
                        selected = !onConnectorsScreen && session.id == activeId,
                        onClick = { onOpen(session.id) },
                        onLongClick = { pendingDeleteId = session.id },
                        modifier = Modifier.animateItem()
                    )
                }
            }
        }

        HorizontalDivider()

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                .padding(horizontal = 12.dp, vertical = 10.dp)
        ) {
            OutlinedCard(
                onClick = onAccount,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("drawer_account_row")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 54.dp)
                        .padding(horizontal = 12.dp, vertical = 10.dp)
                ) {
                    OrchUserAvatar(
                        photoUrl = userPhotoUrl,
                        fallbackLabel = userName?.takeIf { it.isNotBlank() } ?: userEmail?.trim()?.takeIf { it.isNotEmpty() },
                        size = OrchDimens.AvatarSmall,
                        initialStyle = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold)
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = displayUserName,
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

    pendingDeleteId?.let { id ->
        OrchAlertDialog(
            title = "Delete chat?",
            onDismiss = { pendingDeleteId = null },
            confirmLabel = "Delete",
            destructive = true,
            onConfirm = {
                pendingDeleteId = null
                onDelete(id)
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
    session: ThreadSummary,
    workspaceName: String,
    nowMillis: Long,
    selected: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val relativeTime = remember(updatedMs, nowMillis) {
        if (updatedMs > 0L) formatRelativeTime(updatedMs, nowMillis) else null
    }
    val waitingApproval = session.activeRunStatus == RunStatus.WAITING_INTERACTION
    val running = session.isRunning()
    val itemBg = if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent
    val contentColor = if (selected) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurface

    Surface(
        shape = CircleShape,
        color = itemBg,
        contentColor = contentColor,
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .combinedClickable(
                    role = Role.Button,
                    onClick = onClick,
                    onLongClick = onLongClick,
                    onLongClickLabel = "Delete chat"
                )
                .padding(horizontal = 16.dp, vertical = 8.dp)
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
                Text(
                    text = if (waitingApproval) "$workspaceName · Waiting" else workspaceName,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (waitingApproval) OrchWarning else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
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
