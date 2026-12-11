package com.orch.app.ui.chat

import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.ui.ChatUi
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import com.orch.app.protocol.CloudFileEntry
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ModelInfo
import com.orch.app.protocol.ToolDiffSummary
import java.io.File

private val BottomGap = 120.dp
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

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        TopBar(
            title = title,
            project = chat.project,
            showMenuButton = showMenuButton,
            onMenu = onMenu,
            onPickProject = onPickProject,
            onOpenExplorer = onOpenExplorer,
            onOpenTerminal = onOpenTerminal
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            MessageList(
                chat = chat,
                connectorIcons = connectorIcons,
                snackbarVisible = snackbar.currentSnackbarData != null,
                loadBlob = loadBlob,
                loadDiff = loadDiff,
                onOpenFile = onOpenFile,
                onOpenDiff = onOpenDiff,
                onLoadEarlier = onLoadEarlier,
                onRetryLoad = onRetryLoad
            )
            SnackbarHost(
                hostState = snackbar,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 12.dp, vertical = 8.dp)
            )
        }
        key(chat.sessionId) {
            Composer(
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
                    .navigationBarsPadding()
                    .imePadding()
            )
        }
    }
}

@Composable
private fun TopBar(
    title: String,
    project: CloudProjectDto?,
    showMenuButton: Boolean,
    onMenu: () -> Unit,
    onPickProject: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .height(OrchDimens.TopBarHeight)
            .padding(
                start = if (showMenuButton) OrchDimens.TightGap else OrchDimens.ScreenPadding,
                end = OrchDimens.TightGap
            )
    ) {
        if (showMenuButton) {
            IconButton(
                onClick = onMenu,
                modifier = Modifier.testTag("topbar_menu_button")
            ) {
                Codicon(
                    glyph = Codicons.Menu,
                    contentDescription = "Projects and chats",
                    tint = MaterialTheme.colorScheme.onSurface
                )
            }
        }
        Column(
            modifier = Modifier
                .weight(1f)
                .heightIn(min = OrchDimens.TouchTarget)
                .clip(MaterialTheme.shapes.small)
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
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 12.dp
                )
                Text(
                    text = project?.name ?: "General workspace",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        IconButton(
            onClick = onOpenExplorer,
            modifier = Modifier.testTag("topbar_explorer_button")
        ) {
            Codicon(
                glyph = Codicons.FolderOpened,
                contentDescription = "File explorer",
                tint = MaterialTheme.colorScheme.onSurface
            )
        }
        IconButton(
            onClick = onOpenTerminal,
            modifier = Modifier.testTag("topbar_terminal_button")
        ) {
            Codicon(
                glyph = Codicons.Terminal,
                contentDescription = "Terminal",
                tint = MaterialTheme.colorScheme.onSurface
            )
        }
    }
}

@Composable
private fun EdgeFade(top: Boolean, modifier: Modifier) {
    val bg = MaterialTheme.colorScheme.background
    val brush = remember(top, bg) {
        val colors = if (top) listOf(bg, Color.Transparent) else listOf(Color.Transparent, bg)
        Brush.verticalGradient(colors)
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(14.dp)
            .background(brush)
    )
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
    chat: ChatUi,
    connectorIcons: Map<String, String>,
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
        val lift by animateDpAsState(if (snackbarVisible) SnackbarLift else 0.dp, label = "snackbarLift")

        Box(modifier = Modifier.fillMaxSize()) {
            if (rows.isEmpty()) {
                EmptyState(chat, onRetryLoad)
            }
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(
                    start = OrchDimens.ScreenPadding,
                    end = OrchDimens.ScreenPadding,
                    top = 12.dp,
                    bottom = BottomGap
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
                            ChatRowView(row, connectorIcons, loadBlob, loadDiff, onOpenFile, onOpenDiff, onLoadEarlier)
                        }
                    }
                }
                item(key = "end") { Spacer(Modifier.height(1.dp)) }
            }
            EdgeFade(top = true, modifier = Modifier.align(Alignment.TopCenter))
            EdgeFade(top = false, modifier = Modifier.align(Alignment.BottomCenter))
            AnimatedVisibility(
                visible = showPinToBottom,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .offset { IntOffset(0, -lift.roundToPx()) }
                    .padding(bottom = 12.dp)
            ) {
                Surface(
                    onClick = {
                        autoFollow = true
                        scope.launch {
                            val lastIdx = (listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)
                            listState.animateScrollToItem(lastIdx)
                        }
                    },
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                    shadowElevation = 4.dp,
                    modifier = Modifier
                        .size(OrchDimens.TouchTarget)
                        .testTag("chat_scroll_to_bottom_button")
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Codicon(
                            glyph = Codicons.ArrowDown,
                            contentDescription = "Scroll to latest",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 20.dp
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
    onRetryLoad: () -> Unit
) {
    when {
        chat.loading -> OrchCenteredSpinner()
        chat.loadFailed -> OrchEmptyMessage(
            text = "Couldn't load this chat",
            actionLabel = "Try again",
            onAction = onRetryLoad
        )
        chat.project != null -> OrchEmptyMessage(
            text = "What should we work on in ${chat.project.name}?"
        )
        else -> OrchEmptyMessage(
            text = "What should we work on?"
        )
    }
}

