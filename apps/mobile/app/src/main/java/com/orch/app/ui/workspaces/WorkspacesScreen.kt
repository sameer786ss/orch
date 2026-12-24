package com.orch.app.ui.workspaces

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchListScaffold
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchRunStatusIndicator
import com.orch.app.ui.components.OrchSwipeToDelete
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.components.highlightMatches
import com.orch.app.ui.components.orchTextFieldColors
import com.orch.app.ui.home.HomeTopBar
import com.orch.app.ui.home.LargeTitle
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme

@Composable
fun WorkspacesScreen(
    workspaces: List<WorkspaceRef>,
    sessions: List<ThreadSummary>,
    deletingWorkspaceUri: String?,
    loadFailed: Boolean,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    onRetry: () -> Unit,
    onOpenWorkspace: (String) -> Unit,
    onDeleteWorkspace: (String) -> Unit,
    onNewWorkspace: (repoUrl: String?) -> Unit,
    onSearch: () -> Unit,
    onAccount: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val activity = remember(sessions, entries) { workspaceActivity(sessions, entries) }
    val deletingKey = remember(deletingWorkspaceUri) { deletingWorkspaceUri?.let { normalizeWorkspacePath(it) } }
    var pendingDelete by rememberSaveable { mutableStateOf<String?>(null) }
    val pendingEntry = remember(entries, pendingDelete) { entries.findEntry(pendingDelete) }
    val urlState = rememberTextFieldState()
    val submitUrl = {
        val url = urlState.text.toString().trim().takeIf { it.isNotEmpty() }
        urlState.clearText()
        onNewWorkspace(url)
    }

    OrchListScaffold(
        snackbarHostState = snackbarHostState,
        topBar = {
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                actions = {
                    OrchIconButton(glyph = Symbols.Search, contentDescription = "Search", onClick = onSearch)
                }
            )
        },
        bottomBar = {
            TextField(
                state = urlState,
                lineLimits = TextFieldLineLimits.SingleLine,
                textStyle = MaterialTheme.typography.bodyLarge,
                placeholder = {
                    Text(
                        text = "Paste a Git URL to add one",
                        style = MaterialTheme.typography.bodyLarge,
                        color = colors.textTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
                leadingIcon = {
                    Symbol(glyph = Symbols.Link, contentDescription = null, size = 22.dp, tint = scheme.onSurfaceVariant)
                },
                trailingIcon = {
                    OrchIconButton(
                        glyph = Symbols.Add,
                        contentDescription = "New workspace",
                        onClick = submitUrl,
                        size = 40.dp,
                        containerColor = scheme.primary,
                        contentColor = scheme.onPrimary,
                        modifier = Modifier.padding(end = 4.dp)
                    )
                },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Go
                ),
                onKeyboardAction = KeyboardActionHandler { submitUrl() },
                shape = CircleShape,
                colors = orchTextFieldColors(scheme.surfaceContainer),
                contentPadding = TextFieldDefaults.contentPaddingWithoutLabel(top = 12.dp, bottom = 12.dp),
                modifier = Modifier
                    .widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
                    .fillMaxWidth()
                    .heightIn(min = 56.dp)
                    .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp)
            )
        }
    ) { topBarInset ->
        LazyColumn(
            contentPadding = PaddingValues(top = topBarInset, bottom = 12.dp),
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .fillMaxSize()
        ) {
            item(key = "title") {
                LargeTitle(
                    title = "Workspaces",
                    subtitle = AnnotatedString(if (entries.size == 1) "1 cloud sandbox" else "${entries.size} cloud sandboxes")
                )
            }
            if (loadFailed) {
                item(key = "load-failed") {
                    OrchNotice(
                        text = "Couldn't refresh your workspaces",
                        actionLabel = "Retry",
                        onAction = onRetry,
                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 4.dp)
                    )
                }
            }
            items(entries, key = { it.key }) { entry ->
                val row: @Composable () -> Unit = {
                    WorkspaceRow(
                        entry = entry,
                        activity = activity[entry.key],
                        deleting = entry.key == deletingKey,
                        onClick = { onOpenWorkspace(entry.uri) }
                    )
                }
                if (entry.isDefault) {
                    row()
                } else {
                    OrchSwipeToDelete(
                        onRequestDelete = { pendingDelete = entry.uri },
                        enabled = deletingKey == null
                    ) {
                        row()
                    }
                }
            }
        }
    }

    pendingEntry?.let { entry ->
        DeleteWorkspaceConfirmSheet(
            label = entry.label,
            onConfirm = {
                pendingDelete = null
                onDeleteWorkspace(entry.uri)
            },
            onDismiss = { pendingDelete = null }
        )
    }
}

@Composable
fun WorkspaceRow(
    entry: WorkspaceEntry,
    activity: WorkspaceActivity?,
    deleting: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    query: String = ""
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val highlight = SpanStyle(color = colors.accentInk, fontWeight = FontWeight.SemiBold)
    val title = remember(entry.label, query, highlight) { highlightMatches(entry.label, query.trim(), highlight) }
    ListItem(
        headlineContent = {
            Text(
                text = title,
                style = OrchTextStyles.RowTitle,
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        supportingContent = {
            Text(
                text = workspaceSummarySubtitle(entry, activity),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        leadingContent = {
            OrchTile {
                WorkspaceGlyph(entry = entry)
            }
        },
        trailingContent = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (deleting) {
                    OrchLoader(size = 16.dp, color = scheme.error)
                } else {
                    OrchRunStatusIndicator(
                        waiting = (activity?.waiting ?: 0) > 0,
                        running = (activity?.running ?: 0) > 0
                    )
                }
                Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = colors.textTertiary, autoMirror = true)
            }
        },
        colors = ListItemDefaults.colors(containerColor = scheme.background),
        modifier = modifier
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 6.dp)
    )
}
