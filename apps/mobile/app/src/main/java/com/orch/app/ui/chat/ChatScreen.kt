package com.orch.app.ui.chat

import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.CloudFileEntry
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ModelInfo
import com.orch.app.protocol.ToolDiffSummary
import com.orch.app.ui.ChatUi
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchBackground
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchIceTint
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.ui.theme.obsidianFrostedBar
import com.orch.app.ui.theme.obsidianGlass
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.glass.hazeGlassContainer
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.io.File

private val PromptToReplyGap = 20.dp
private val WorkToReplyGap = 10.dp
private val BlockGap = 10.dp
private val CopyGap = 6.dp
private val TurnGap = 28.dp
private val SnackbarLift = 64.dp

@Composable
fun ChatScreen(
    title: String,
    chat: ChatUi,
    attachments: List<PendingAttachment>,
    models: List<ModelInfo>,
    selectedModelId: String,
    thinkingEffort: String,
    connectorIcons: Map<String, String> = emptyMap(),
    snackbar: SnackbarHostState,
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
    onSearchFiles: (suspend (String) -> List<CloudFileEntry>)? = null
) {
    val hazeState = rememberHazeState()
    val density = LocalDensity.current
    var topBarHeightPx by remember { mutableIntStateOf(0) }
    var composerHeightPx by remember { mutableIntStateOf(0) }

    val topBarHeight = with(density) { topBarHeightPx.toDp() }.coerceAtLeast(OrchDimens.TopBarHeight)
    val composerHeight = with(density) { composerHeightPx.toDp() }.coerceAtLeast(112.dp)

    val model = remember(models, selectedModelId) { models.firstOrNull { it.id == selectedModelId } }
    val contextRatio = remember(chat.contextTokens, model) {
        if (model != null && model.contextWindow > 0uL) {
            (chat.contextTokens.toFloat() / model.contextWindow.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
    }
    val modelLabel = remember(model, thinkingEffort) {
        model?.let {
            "${it.name} · ${thinkingEffort.replaceFirstChar(Char::uppercase)}"
        } ?: "Model"
    }
    val modelIconUrl = remember(model) {
        model?.iconUrl?.trim()?.takeIf { it.isNotEmpty() }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(OrchBackground)
    ) {
        MessageList(
            hazeState = hazeState,
            chat = chat,
            connectorIcons = connectorIcons,
            topContentPadding = topBarHeight + 12.dp,
            bottomContentPadding = composerHeight + 24.dp,
            floatingBottomClearance = composerHeight + 12.dp,
            snackbarVisible = snackbar.currentSnackbarData != null,
            loadBlob = loadBlob,
            loadDiff = loadDiff,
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

        SnackbarHost(
            hostState = snackbar,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(
                    start = 14.dp,
                    end = 14.dp,
                    bottom = composerHeight + 8.dp
                )
        )

        Box(
            contentAlignment = Alignment.BottomCenter,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { composerHeightPx = it.height }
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
                    canSend = chat.canSend && !chat.loading,
                    attachments = attachments,
                    modelLabel = modelLabel,
                    modelIconUrl = modelIconUrl,
                    contextRatio = contextRatio,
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
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth + 24.dp)
                        .navigationBarsPadding()
                        .imePadding()
                )
            }
        }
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
    Column(
        modifier = modifier
            .fillMaxWidth()
            .obsidianFrostedBar(
                hazeState = hazeState,
                blurRadius = 26.dp,
                topEdgeFade = true
            )
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .height(OrchDimens.TopBarHeight)
                .padding(
                    start = if (showMenuButton) 8.dp else OrchDimens.ScreenPadding,
                    end = 8.dp
                )
        ) {
            if (showMenuButton) {
                IconButton(
                    onClick = onMenu,
                    modifier = Modifier.testTag("topbar_menu_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(38.dp)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                clear = true,
                                tintAlpha = 0.08f,
                                borderTopAlpha = 0.22f
                            )
                    ) {
                        Codicon(
                            glyph = Codicons.Menu,
                            contentDescription = "Projects and chats",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 18.dp
                        )
                    }
                }
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = OrchDimens.TouchTarget)
                    .clip(MaterialTheme.shapes.medium)
                    .clickable(onClick = onPickProject)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.Center
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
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
                        tint = OrchIceTint.copy(alpha = 0.72f),
                        size = 12.dp
                    )
                    Text(
                        text = project?.name ?: "General workspace",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    Codicon(
                        glyph = Codicons.ChevronDown,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f),
                        size = 12.dp
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.hazeGlassContainer(mergeDistance = 10.dp)
            ) {
                IconButton(
                    onClick = onOpenExplorer,
                    modifier = Modifier.testTag("topbar_explorer_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(38.dp)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                clear = true,
                                tintAlpha = 0.08f,
                                borderTopAlpha = 0.22f
                            )
                    ) {
                        Codicon(
                            glyph = Codicons.FolderOpened,
                            contentDescription = "File explorer",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 18.dp
                        )
                    }
                }
                IconButton(
                    onClick = onOpenTerminal,
                    modifier = Modifier.testTag("topbar_terminal_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(38.dp)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                clear = true,
                                tintAlpha = 0.08f,
                                borderTopAlpha = 0.22f
                            )
                    ) {
                        Codicon(
                            glyph = Codicons.Terminal,
                            contentDescription = "Terminal",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 18.dp
                        )
                    }
                }
            }
        }
        HorizontalDivider(
            thickness = 0.75.dp,
            color = OrchIceTint.copy(alpha = 0.09f)
        )
    }
}

private fun gapAbove(above: ChatRow?, row: ChatRow): Dp = when {
    above == null -> 0.dp
    above is EarlierRow || row is EarlierRow -> 12.dp
    row is CopyRow -> CopyGap
    row is UserRow && above !is UserRow -> TurnGap
    row is UserRow -> BlockGap
    above is UserRow -> PromptToReplyGap
    above is WorkRow || row is WorkRow -> WorkToReplyGap
    else -> BlockGap
}

@Composable
private fun MessageList(
    hazeState: HazeState,
    chat: ChatUi,
    connectorIcons: Map<String, String>,
    topContentPadding: Dp,
    bottomContentPadding: Dp,
    floatingBottomClearance: Dp,
    snackbarVisible: Boolean,
    loadBlob: suspend (String) -> File?,
    loadDiff: suspend (String) -> FileDiffDocument,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit,
    onLoadEarlier: () -> Unit,
    onRetryLoad: () -> Unit
) {
    key(chat.sessionId) {
        val listState = rememberLazyListState()
        val scope = rememberCoroutineScope()
        val rows = chat.rows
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
                    val topRow = chat.rows.firstOrNull()
                    if (topRow is EarlierRow && !topRow.loading && !topRow.failed) {
                        onLoadEarlier()
                    }
                }
            }
        }

        val newestPromptKey = rows.lastOrNull { it is UserRow }?.key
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
                Triple(info.totalItemsCount, last.index, overflow)
            }.distinctUntilChanged().collect { snap ->
                if (!autoFollow || listState.isScrollInProgress || snap == null) return@collect
                val (total, lastVisibleIndex, overflow) = snap
                if (lastVisibleIndex < total - 1) {
                    listState.scrollToItem((total - 1).coerceAtLeast(0))
                } else if (overflow > 0) {
                    listState.scrollBy(overflow.toFloat())
                }
            }
        }

        val showPinToBottom by remember {
            derivedStateOf { !autoFollow && listState.canScrollForward }
        }
        val lift by animateDpAsState(
            targetValue = if (snackbarVisible) SnackbarLift else 0.dp,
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
                        bottomPadding = bottomContentPadding,
                        onRetryLoad = onRetryLoad
                    )
                }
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
                    item(key = "end") { Spacer(Modifier.height(1.dp)) }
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
                        .minimumInteractiveComponentSize()
                        .size(44.dp)
                        .obsidianGlass(
                            hazeState = hazeState,
                            shape = CircleShape,
                            tintAlpha = 0.14f,
                            borderTopAlpha = 0.30f
                        )
                        .clickable(role = Role.Button) {
                            autoFollow = true
                            scope.launch {
                                val lastIdx = (listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                                listState.animateScrollToItem(lastIdx)
                            }
                        }
                        .testTag("chat_scroll_to_bottom_button")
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

@Composable
private fun EmptyState(
    chat: ChatUi,
    topPadding: Dp,
    bottomPadding: Dp,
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
            val breath = rememberInfiniteTransition(label = "emptyHalo")
            val haloScale by breath.animateFloat(
                initialValue = 0.94f,
                targetValue = 1.07f,
                animationSpec = infiniteRepeatable(
                    animation = tween(durationMillis = 3600, easing = FastOutSlowInEasing),
                    repeatMode = RepeatMode.Reverse
                ),
                label = "emptyHaloScale"
            )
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
                    Box(contentAlignment = Alignment.Center) {
                        Box(
                            modifier = Modifier
                                .size(96.dp)
                                .scale(haloScale)
                                .background(
                                    brush = Brush.radialGradient(
                                        colors = listOf(
                                            OrchIceTint.copy(alpha = 0.14f),
                                            Color.Transparent
                                        )
                                    ),
                                    shape = CircleShape
                                )
                        )
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(62.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.85f))
                                .border(
                                    border = OrchGlass.specularBorder(topAlpha = 0.24f, bottomAlpha = 0.06f),
                                    shape = RoundedCornerShape(20.dp)
                                )
                        ) {
                            Image(
                                painter = painterResource(id = R.drawable.ic_orch_logo),
                                contentDescription = stringResource(R.string.app_name),
                                contentScale = ContentScale.Fit,
                                modifier = Modifier.size(34.dp)
                            )
                        }
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.72f))
                            .border(OrchGlass.cardBorder(), CircleShape)
                            .padding(horizontal = 12.dp, vertical = 5.dp)
                    ) {
                        Codicon(
                            glyph = Codicons.Folder,
                            contentDescription = null,
                            tint = OrchIceTint.copy(alpha = 0.76f),
                            size = 13.dp
                        )
                        Text(
                            text = chat.project?.name ?: "General workspace",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }

                    Text(
                        text = headline,
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Medium),
                        color = MaterialTheme.colorScheme.onSurface,
                        textAlign = TextAlign.Center
                    )

                    Text(
                        text = "Inspect files, run commands, or build features directly in your cloud workspace.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center
                    )
                }
            }
        }
    }
}
