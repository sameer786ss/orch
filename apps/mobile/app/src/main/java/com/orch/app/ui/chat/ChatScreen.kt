package com.orch.app.ui.chat

import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.UserRow
import com.orch.app.protocol.CloudFileEntry
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ModelInfo
import com.orch.app.protocol.ToolDiffSummary
import com.orch.app.ui.ChatUi
import com.orch.app.ui.DEFAULT_WORKSPACE_NAME
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.SessionTokenUsage
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.ui.theme.obsidianGlass
import com.orch.app.ui.theme.obsidianTopScrim
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.glass.hazeGlassContainer
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale

private val MessageGap = 16.dp
private val BlockGap = 8.dp
private val CopyGap = 8.dp

@Composable
fun ChatScreen(
    title: String,
    chat: ChatUi,
    attachments: List<PendingAttachment>,
    models: List<ModelInfo>,
    selectedModelId: String,
    connectorIcons: Map<String, String> = emptyMap(),
    snackbarLift: Dp = 0.dp,
    showMenuButton: Boolean = true,
    onMenu: () -> Unit,
    onPickProject: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    onSend: (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onRemoveAttachment: (Uri) -> Unit,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit,
    onLoadEarlier: () -> Unit,
    onRetryLoad: () -> Unit,
    loadBlob: suspend (String) -> File?,
    loadDiff: suspend (String) -> FileDiffDocument,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: (suspend (String) -> List<CloudFileEntry>)? = null,
    onNotify: (String) -> Unit = {},
    onComposerClearanceChanged: (Dp) -> Unit = {}
) {
    val hazeState = rememberHazeState()
    val density = LocalDensity.current
    var topBarHeightPx by remember { mutableIntStateOf(0) }
    var capsuleHeightPx by remember { mutableIntStateOf(0) }

    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val topBarHeight = if (topBarHeightPx > 0) {
        with(density) { topBarHeightPx.toDp() }
    } else {
        statusBarTop + OrchDimens.TopBarHeight + 16.dp
    }
    val capsuleHeight = if (capsuleHeightPx > 0) {
        with(density) { capsuleHeightPx.toDp() }
    } else {
        112.dp
    }
    val bottomSystemInset = WindowInsets.ime.union(WindowInsets.navigationBars)
        .asPaddingValues()
        .calculateBottomPadding()
    val composerBottomClearance = capsuleHeight + bottomSystemInset

    LaunchedEffect(composerBottomClearance) {
        onComposerClearanceChanged(composerBottomClearance)
    }

    val model = remember(models, selectedModelId) { models.firstOrNull { it.id == selectedModelId } }
    val contextRatio = remember(chat.contextTokens, model) {
        if (model != null && model.contextWindow > 0uL) {
            (chat.contextTokens.toFloat() / model.contextWindow.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
    }
    val modelLabel = remember(model) {
        model?.name ?: "Model"
    }
    val modelIconUrl = remember(model) {
        model?.iconUrl?.trim()?.takeIf { it.isNotEmpty() }
    }

    var showUsageDialog by remember(chat.sessionId) { mutableStateOf(false) }

    Box(modifier = Modifier.fillMaxSize()) {
        MessageList(
            hazeState = hazeState,
            chat = chat,
            connectorIcons = connectorIcons,
            topContentPadding = topBarHeight + 8.dp,
            bottomContentPadding = composerBottomClearance + 24.dp,
            emptyBottomPadding = composerBottomClearance + 24.dp,
            floatingBottomClearance = composerBottomClearance + 10.dp,
            snackbarLift = snackbarLift,
            loadBlob = loadBlob,
            loadDiff = loadDiff,
            onPickProject = onPickProject,
            onOpenFile = onOpenFile,
            onOpenDiff = onOpenDiff,
            onLoadEarlier = onLoadEarlier,
            onRetryLoad = onRetryLoad
        )

        TopBar(
            hazeState = hazeState,
            title = title,
            project = chat.project,
            showMenuButton = showMenuButton,
            onMenu = onMenu,
            onPickProject = onPickProject,
            onOpenExplorer = onOpenExplorer,
            onOpenTerminal = onOpenTerminal,
            modifier = Modifier
                .align(Alignment.TopCenter)
                .onSizeChanged { topBarHeightPx = it.height }
        )

        Box(
            contentAlignment = Alignment.BottomCenter,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
        ) {
            key(chat.sessionId) {
                Composer(
                    hazeState = hazeState,
                    placeholder = when {
                        chat.loading -> "Loading chat…"
                        chat.loadFailed -> "This chat could not be loaded"
                        else -> "Ask anything"
                    },
                    streaming = chat.streaming,
                    loading = chat.loading,
                    canSend = chat.canSend && !chat.loading,
                    attachments = attachments,
                    modelLabel = modelLabel,
                    modelIconUrl = modelIconUrl,
                    contextRatio = contextRatio,
                    cacheHitPercent = chat.usage.cacheHitPercent,
                    onOpenUsage = { showUsageDialog = true },
                    onSend = onSend,
                    onStop = onStop,
                    onAttach = onAttach,
                    onPickModel = onPickModel,
                    onRemoveAttachment = onRemoveAttachment,
                    onStartDictation = onStartDictation,
                    onPushDictationPcm = onPushDictationPcm,
                    onStopDictation = onStopDictation,
                    onCancelDictation = onCancelDictation,
                    onSearchFiles = onSearchFiles,
                    onNotify = onNotify,
                    onCapsuleHeightChanged = { capsuleHeightPx = it },
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth + OrchDimens.ScreenPadding * 2)
                        .navigationBarsPadding()
                        .imePadding()
                )
            }
        }
    }

    if (showUsageDialog) {
        TokenUsageDialog(
            usage = chat.usage,
            contextWindow = model?.contextWindow?.toLong() ?: 0L,
            contextRatio = contextRatio,
            onDismiss = { showUsageDialog = false }
        )
    }
}

@Composable
private fun TopBar(
    hazeState: HazeState,
    title: String,
    project: CloudProjectDto?,
    showMenuButton: Boolean,
    onMenu: () -> Unit,
    onPickProject: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .obsidianTopScrim()
            .statusBarsPadding()
            .padding(horizontal = 13.dp, vertical = 8.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .hazeGlassContainer(mergeDistance = 10.dp)
        ) {
            if (showMenuButton) {
                FloatingGlassOrb(
                    hazeState = hazeState,
                    icon = Codicons.Menu,
                    contentDescription = "Projects and chats",
                    onClick = onMenu,
                    modifier = Modifier.testTag("topbar_menu_button")
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp)
                    .obsidianGlass(
                        hazeState = hazeState,
                        shape = RoundedCornerShape(22.dp),
                        tintAlpha = 0.11f
                    )
                    .clickable(role = Role.Button, onClick = onPickProject)
                    .padding(horizontal = 14.dp, vertical = 5.dp),
                verticalArrangement = Arrangement.Center
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Codicon(
                        glyph = Codicons.Folder,
                        contentDescription = null,
                        tint = OrchGlassHighlight.copy(alpha = 0.76f),
                        size = 11.dp
                    )
                    Text(
                        text = project?.name ?: DEFAULT_WORKSPACE_NAME,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    Codicon(
                        glyph = Codicons.ChevronDown,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f),
                        size = 11.dp
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                FloatingGlassOrb(
                    hazeState = hazeState,
                    icon = Codicons.FolderOpened,
                    contentDescription = "File explorer",
                    onClick = onOpenExplorer,
                    modifier = Modifier.testTag("topbar_explorer_button")
                )
                FloatingGlassOrb(
                    hazeState = hazeState,
                    icon = Codicons.Terminal,
                    contentDescription = "Terminal",
                    onClick = onOpenTerminal,
                    modifier = Modifier.testTag("topbar_terminal_button")
                )
            }
        }
    }
}

@Composable
private fun FloatingGlassOrb(
    hazeState: HazeState,
    icon: String,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .size(48.dp)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(42.dp)
                .obsidianGlass(
                    hazeState = hazeState,
                    shape = CircleShape,
                    tintAlpha = 0.12f,
                    strongBorder = true
                )
        ) {
            Codicon(
                glyph = icon,
                contentDescription = contentDescription,
                tint = MaterialTheme.colorScheme.onSurface,
                size = 18.dp
            )
        }
    }
}

private fun gapAbove(above: ChatRow?, row: ChatRow): Dp = when {
    above == null -> 0.dp
    row is CopyRow -> CopyGap
    row is UserRow || above is UserRow || row is EarlierRow || above is EarlierRow -> MessageGap
    else -> BlockGap
}

private data class AutoFollowSnap(
    val total: Int,
    val lastVisibleIndex: Int,
    val overflow: Int,
    val scrolling: Boolean
)

@Composable
private fun MessageList(
    hazeState: HazeState,
    chat: ChatUi,
    connectorIcons: Map<String, String>,
    topContentPadding: Dp,
    bottomContentPadding: Dp,
    emptyBottomPadding: Dp,
    floatingBottomClearance: Dp,
    snackbarLift: Dp,
    loadBlob: suspend (String) -> File?,
    loadDiff: suspend (String) -> FileDiffDocument,
    onPickProject: () -> Unit,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit,
    onLoadEarlier: () -> Unit,
    onRetryLoad: () -> Unit
) {
    key(chat.sessionId) {
        val listState = rememberLazyListState()
        val scope = rememberCoroutineScope()
        val rows = chat.rows
        val latestRows by rememberUpdatedState(rows)
        val latestOnLoadEarlier by rememberUpdatedState(onLoadEarlier)
        var autoFollow by remember { mutableStateOf(true) }

        val scrollIntentConnection = remember(listState) {
            object : NestedScrollConnection {
                override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                    if (source == NestedScrollSource.UserInput && available.y > 0f && listState.canScrollBackward) {
                        autoFollow = false
                    }
                    return Offset.Zero
                }
            }
        }

        LaunchedEffect(listState) {
            snapshotFlow {
                Triple(
                    listState.isScrollInProgress,
                    listState.canScrollForward,
                    listState.firstVisibleItemIndex
                )
            }.distinctUntilChanged().collect { (scrolling, canForward, firstIdx) ->
                if (!scrolling && !canForward) {
                    autoFollow = true
                } else if (!autoFollow && !scrolling && firstIdx == 0 && !listState.canScrollBackward) {
                    val topRow = latestRows.firstOrNull()
                    if (topRow is EarlierRow && !topRow.loading && !topRow.failed) {
                        latestOnLoadEarlier()
                    }
                }
            }
        }

        val newestPromptKey = remember(rows) { rows.lastOrNull { it is UserRow }?.key }
        var lastSeenPromptKey by remember { mutableStateOf<String?>(null) }
        var initializedPrompt by remember { mutableStateOf(false) }
        LaunchedEffect(newestPromptKey) {
            if (!initializedPrompt) {
                if (newestPromptKey != null) {
                    lastSeenPromptKey = newestPromptKey
                    initializedPrompt = true
                }
                return@LaunchedEffect
            }
            if (newestPromptKey != null && newestPromptKey != lastSeenPromptKey) {
                lastSeenPromptKey = newestPromptKey
                autoFollow = true
                val lastIdx = (listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                listState.animateScrollToItem(lastIdx)
            }
        }

        LaunchedEffect(autoFollow, listState) {
            if (!autoFollow) return@LaunchedEffect
            snapshotFlow {
                val info = listState.layoutInfo
                val last = info.visibleItemsInfo.lastOrNull() ?: return@snapshotFlow null
                val targetBottom = info.viewportEndOffset - info.afterContentPadding
                val overflow = (last.offset + last.size) - targetBottom
                AutoFollowSnap(
                    total = info.totalItemsCount,
                    lastVisibleIndex = last.index,
                    overflow = overflow,
                    scrolling = listState.isScrollInProgress
                )
            }.distinctUntilChanged().collect { snap ->
                if (!autoFollow || snap == null || snap.scrolling) return@collect
                if (snap.lastVisibleIndex < snap.total - 1) {
                    listState.scrollToItem((snap.total - 1).coerceAtLeast(0))
                } else if (snap.overflow > 0) {
                    listState.scrollBy(snap.overflow.toFloat())
                }
            }
        }

        val showPinToBottom by remember(listState) {
            derivedStateOf {
                listState.layoutInfo.totalItemsCount > 0 && !autoFollow && listState.canScrollForward
            }
        }
        val lift by animateDpAsState(
            targetValue = snackbarLift,
            animationSpec = OrchMotion.GentleDp,
            label = "snackbarLift"
        )

        Box(modifier = Modifier.fillMaxSize()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .hazeSource(state = hazeState)
                    .obsidianAmbientBackdrop(intensity = if (rows.isEmpty()) 1.15f else 0.72f)
            ) {
                if (rows.isEmpty()) {
                    EmptyState(
                        chat = chat,
                        topPadding = topContentPadding,
                        bottomPadding = emptyBottomPadding,
                        onPickProject = onPickProject,
                        onRetryLoad = onRetryLoad
                    )
                } else {
                    LazyColumn(
                        state = listState,
                        contentPadding = PaddingValues(
                            start = OrchDimens.ScreenPadding,
                            end = OrchDimens.ScreenPadding,
                            top = topContentPadding,
                            bottom = bottomContentPadding
                        ),
                        modifier = Modifier
                            .fillMaxSize()
                            .nestedScroll(scrollIntentConnection)
                    ) {
                        itemsIndexed(
                            items = rows,
                            key = { _, row -> row.key },
                            contentType = { _, row -> row::class }
                        ) { index, row ->
                            Box(
                                contentAlignment = Alignment.TopCenter,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = gapAbove(rows.getOrNull(index - 1), row))
                            ) {
                                Box(
                                    modifier = Modifier
                                        .widthIn(max = OrchDimens.ContentMaxWidth)
                                        .fillMaxWidth()
                                ) {
                                    ChatRowView(
                                        row = row,
                                        connectorIcons = connectorIcons,
                                        loadBlob = loadBlob,
                                        loadDiff = loadDiff,
                                        onOpenFile = onOpenFile,
                                        onOpenDiff = onOpenDiff,
                                        onLoadEarlier = onLoadEarlier
                                    )
                                }
                            }
                        }
                    }
                }
            }

            AnimatedVisibility(
                visible = showPinToBottom,
                enter = fadeIn(tween(160)) + scaleIn(initialScale = 0.85f, animationSpec = OrchMotion.SnappyFloat),
                exit = fadeOut(tween(120)) + scaleOut(targetScale = 0.85f),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .offset { IntOffset(0, -lift.roundToPx()) }
                    .padding(bottom = floatingBottomClearance)
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .clickable(role = Role.Button) {
                            autoFollow = true
                            scope.launch {
                                val lastIdx = (listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                                listState.animateScrollToItem(lastIdx)
                            }
                        }
                        .testTag("chat_scroll_to_bottom_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(44.dp)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                tintAlpha = 0.14f,
                                strongBorder = true
                            )
                    ) {
                        Codicon(
                            glyph = Codicons.ArrowDown,
                            contentDescription = "Scroll to latest",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 19.dp
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyState(
    chat: ChatUi,
    topPadding: Dp,
    bottomPadding: Dp,
    onPickProject: () -> Unit,
    onRetryLoad: () -> Unit
) {
    when {
        chat.loading -> Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = topPadding, bottom = bottomPadding)
        ) {
            OrchCenteredSpinner()
        }
        chat.loadFailed -> Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = topPadding, bottom = bottomPadding)
        ) {
            OrchEmptyMessage(
                text = "Couldn't load this chat",
                actionLabel = "Try again",
                onAction = onRetryLoad
            )
        }
        else -> {
            val headline = if (chat.project != null) {
                "What should we work on in ${chat.project.name}?"
            } else {
                "What should we work on?"
            }
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(
                        start = 28.dp,
                        end = 28.dp,
                        top = topPadding,
                        bottom = bottomPadding
                    )
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    modifier = Modifier.widthIn(max = 360.dp)
                ) {
                    Image(
                        painter = painterResource(id = R.drawable.ic_orch_logo),
                        contentDescription = stringResource(R.string.app_name),
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.size(54.dp)
                    )

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .minimumInteractiveComponentSize()
                            .heightIn(min = 40.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.72f))
                            .border(OrchGlass.CardBorder, CircleShape)
                            .clickable(role = Role.Button, onClick = onPickProject)
                            .padding(horizontal = 14.dp, vertical = 8.dp)
                    ) {
                        Codicon(
                            glyph = Codicons.Folder,
                            contentDescription = null,
                            tint = OrchGlassHighlight.copy(alpha = 0.76f),
                            size = 13.dp
                        )
                        Text(
                            text = chat.project?.name ?: DEFAULT_WORKSPACE_NAME,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Codicon(
                            glyph = Codicons.ChevronDown,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.76f),
                            size = 11.dp
                        )
                    }

                    Text(
                        text = headline,
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Medium),
                        color = MaterialTheme.colorScheme.onSurface,
                        textAlign = TextAlign.Center
                    )
                }
            }
        }
    }
}

@Composable
private fun TokenUsageDialog(
    usage: SessionTokenUsage,
    contextWindow: Long,
    contextRatio: Float,
    onDismiss: () -> Unit
) {
    val pct = (contextRatio * 100f).toInt().coerceIn(0, 100)
    val contextLabel = if (contextWindow > 0L) {
        "${formatTokenCount(usage.contextTokens)} / ${formatTokenCount(contextWindow)} ($pct%)"
    } else {
        formatTokenCount(usage.contextTokens)
    }
    val cachedLabel = usage.cacheHitPercent?.let {
        "${formatTokenCount(usage.cachedTokens)} ($it%)"
    } ?: formatTokenCount(usage.cachedTokens)

    OrchAlertDialog(
        title = "Token usage",
        dismissLabel = "Close",
        onDismiss = onDismiss
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            UsageMetricRow(label = "Context", value = contextLabel)
            if (contextWindow > 0L) {
                LinearProgressIndicator(
                    progress = { contextRatio },
                    color = if (contextRatio > 0.85f) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    trackColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(5.dp)
                        .clip(CircleShape)
                )
            }
            UsageMetricRow(label = "Input", value = formatTokenCount(usage.inputTokens))
            UsageMetricRow(label = "Cached", value = cachedLabel)
            UsageMetricRow(label = "Output", value = formatTokenCount(usage.outputTokens))
            if (usage.reasoningTokens > 0L) {
                UsageMetricRow(label = "Reasoning", value = formatTokenCount(usage.reasoningTokens))
            }
        }
    }
}

@Composable
private fun UsageMetricRow(label: String, value: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
        modifier = Modifier.fillMaxWidth()
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Text(
            text = value,
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
            color = MaterialTheme.colorScheme.onSurface
        )
    }
}

private fun formatTokenCount(tokens: Long): String = when {
    tokens >= 1_000_000L -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0)
    tokens >= 1_000L -> String.format(Locale.US, "%.1fK", tokens / 1_000.0)
    else -> tokens.toString()
}

