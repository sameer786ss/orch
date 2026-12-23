package com.orch.app.ui.workspaces

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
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
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchRow
import com.orch.app.ui.components.OrchRowSubtitle
import com.orch.app.ui.components.OrchRowTitle
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.OrchSwipeToDelete
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.home.BottomPill
import com.orch.app.ui.home.HomeTopBar
import com.orch.app.ui.home.LargeTitle
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.runs.highlightMatches
import com.orch.app.ui.theme.OrchDimens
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

    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxSize()
    ) {
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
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
                        Box(modifier = Modifier.animateItem()) { row() }
                    } else {
                        OrchSwipeToDelete(
                            onRequestDelete = { pendingDelete = entry.uri },
                            enabled = deletingKey == null,
                            modifier = Modifier.animateItem()
                        ) {
                            row()
                        }
                    }
                }
            }
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                actions = {
                    OrchIconButton(glyph = Symbols.Search, contentDescription = "Search", onClick = onSearch)
                },
                modifier = Modifier.align(Alignment.TopCenter)
            )
            if (snackbarHostState != null) {
                OrchSnackbarHost(hostState = snackbarHostState, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
        BottomPill(modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 8.dp)) {
                Symbol(glyph = Symbols.Link, contentDescription = null, size = 22.dp, tint = colors.textSecondary)
            }
            BasicTextField(
                state = urlState,
                lineLimits = TextFieldLineLimits.SingleLine,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.text),
                cursorBrush = SolidColor(colors.accent),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Go
                ),
                onKeyboardAction = KeyboardActionHandler { submitUrl() },
                decorator = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (urlState.text.isEmpty()) {
                            Text(
                                text = "Paste a Git URL to add one",
                                style = MaterialTheme.typography.bodyLarge,
                                color = colors.textTertiary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        inner()
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 4.dp)
            )
            OrchIconButton(
                glyph = Symbols.Add,
                contentDescription = "New workspace",
                onClick = submitUrl,
                size = 40.dp,
                containerColor = colors.accent,
                contentColor = colors.onAccent
            )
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
    val highlight = SpanStyle(color = colors.accentInk, fontWeight = FontWeight.SemiBold)
    val title = remember(entry.label, query, highlight) { highlightMatches(entry.label, query.trim(), highlight) }
    OrchRow(
        onClick = onClick,
        minHeight = 70.dp,
        modifier = modifier.background(colors.background),
        leading = {
            OrchTile {
                WorkspaceGlyph(entry = entry)
            }
        },
        trailing = {
            when {
                deleting -> OrchLoader(size = 16.dp, color = colors.error)
                (activity?.waiting ?: 0) > 0 -> OrchStatusDot()
                (activity?.running ?: 0) > 0 -> OrchLoader(size = 15.dp)
            }
            Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = colors.textTertiary, autoMirror = true)
        }
    ) {
        OrchRowTitle(text = title)
        OrchRowSubtitle(text = "${workspaceSubtitle(entry)} · ${activitySummary(activity)}")
    }
}
