package com.orch.app.ui.chat

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orch.app.R
import com.orch.app.chat.ApprovalRow
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.QuestionRow
import com.orch.app.chat.UserRow
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.ModelOption
import com.orch.app.ui.ChatUi
import com.orch.app.ui.DEFAULT_WORKSPACE_NAME
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchCenteredShimmer
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.ui.theme.obsidianGlass
import com.orch.app.ui.theme.obsidianTopScrim
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.roundToInt

private val MessageGap = 18.dp
private val BlockGap = 6.dp
private val CopyGap = 6.dp
// Matches --chat-tail: 140px in apps/ui/src/global.css
private val ChatTailGap = 140.dp

@Composable
fun ChatScreen(
    title: String,
    chat: ChatUi,
    attachments: List<PendingAttachment>,
    models: List<ModelOption>,
    selectedModelId: String,
    submittingInteractions: Set<String> = emptySet(),
    connectorIcons: Map<String, String> = emptyMap(),
    snackbarLift: Dp = 0.dp,
    showMenuButton: Boolean = true,
    onMenu: () -> Unit,
    onPickWorkspace: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    onSend: suspend (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onApproveTool: ((String, ApprovalDecision) -> Unit)? = null,
    onRespondQuestion: ((String, String) -> Unit)? = null,
    onRemoveAttachment: (Uri) -> Unit,
    onOpenFile: (String) -> Unit,
    onRetryLoad: () -> Unit,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: (suspend (String) -> List<FileSearchMatch>)? = null,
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
    val effectiveContextWindow = if (chat.contextWindow > 0L) chat.contextWindow else model?.contextWindow ?: 0L
    val contextRatio = remember(chat.promptTokens, effectiveContextWindow) {
        if (effectiveContextWindow > 0L) {
            (chat.promptTokens.toFloat() / effectiveContextWindow.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
    }
    val modelLabel = remember(model) {
        model?.name ?: "Model"
    }

    var showUsageDialog by remember(chat.threadId) { mutableStateOf(false) }

    Box(modifier = Modifier.fillMaxSize()) {
        MessageList(
            hazeState = hazeState,
            chat = chat,
            submittingInteractions = submittingInteractions,
            connectorIcons = connectorIcons,
            topContentPadding = topBarHeight + 8.dp,
            bottomContentPadding = composerBottomClearance + ChatTailGap,
            emptyStateBottomPadding = composerBottomClearance + 24.dp,
            floatingBottomClearance = composerBottomClearance + 10.dp,
            snackbarLift = snackbarLift,
            onOpenFile = onOpenFile,
            onRetryLoad = onRetryLoad,
            onApproveTool = onApproveTool,
            onRespondQuestion = onRespondQuestion,
        )

        TopBar(
            hazeState = hazeState,
            title = title,
            workspaceLabel = chat.workspaceName,
            showMenuButton = showMenuButton,
            onMenu = onMenu,
            onPickWorkspace = onPickWorkspace,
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
            Composer(
                hazeState = hazeState,
                threadId = chat.threadId,
                placeholder = when {
                    chat.loading -> "Loading chat…"
                    chat.loadFailed -> "This chat could not be loaded"
                    else -> "Ask anything"
                },
                streaming = chat.streaming,
                loading = chat.loading,
                loadFailed = chat.loadFailed,
                sending = chat.sending,
                canSend = chat.canSend,
                attachments = attachments,
                modelLabel = modelLabel,
                contextRatio = contextRatio,
                compacting = chat.compacting,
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
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .imePadding()
            )
        }
    }

    if (showUsageDialog) {
        TokenUsageDialog(
            promptTokens = chat.promptTokens,
            compacting = chat.compacting,
            contextWindow = effectiveContextWindow,
            contextRatio = contextRatio,
            onDismiss = { showUsageDialog = false }
        )
    }
}

@Composable
private fun TopBar(
    hazeState: HazeState,
    title: String,
    workspaceLabel: String,
    showMenuButton: Boolean,
    onMenu: () -> Unit,
    onPickWorkspace: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    modifier: Modifier = Modifier
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .fillMaxWidth()
            .obsidianTopScrim()
            .statusBarsPadding()
            .padding(horizontal = OrchDimens.ScreenPadding, vertical = 8.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .fillMaxWidth()
                .heightIn(min = OrchDimens.TopBarHeight)
                .obsidianGlass(
                    hazeState = hazeState,
                    shape = CircleShape,
                    tintAlpha = 0.12f,
                    strongBorder = true
                )
                .padding(
                    start = if (showMenuButton) 6.dp else 14.dp,
                    end = 6.dp,
                    top = 6.dp,
                    bottom = 6.dp
                )
        ) {
            if (showMenuButton) {
                TopBarIconButton(
                    icon = Codicons.Menu,
                    contentDescription = "Threads and workspaces",
                    onClick = onMenu,
                    modifier = Modifier.testTag("topbar_menu_button")
                )
            }

            Surface(
                onClick = onPickWorkspace,
                shape = RoundedCornerShape(14.dp),
                color = Color.Transparent,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = OrchDimens.TouchTarget)
                    .testTag("topbar_workspace_picker")
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalArrangement = Arrangement.Center
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(
                            text = workspaceLabel,
                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                        Codicon(
                            glyph = Codicons.ChevronDown,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            size = 13.dp
                        )
                    }
                    AnimatedContent(
                        targetState = title,
                        transitionSpec = { OrchMotion.FadeThrough },
                        label = "topBarTitle"
                    ) { activeTitle ->
                        Text(
                            text = activeTitle,
                            style = MaterialTheme.typography.titleMedium.copy(
                                fontWeight = FontWeight.SemiBold,
                                lineHeight = 20.sp
                            ),
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically
            ) {
                TopBarIconButton(
                    icon = Codicons.FolderOpened,
                    contentDescription = "File explorer",
                    onClick = onOpenExplorer,
                    modifier = Modifier.testTag("topbar_explorer_button")
                )
                TopBarIconButton(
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
private fun TopBarIconButton(
    icon: String,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    iconSize: Dp = 20.dp
) {
    IconButton(
        onClick = onClick,
        modifier = modifier.size(OrchDimens.TouchTarget)
    ) {
        Codicon(
            glyph = icon,
            contentDescription = contentDescription,
            tint = MaterialTheme.colorScheme.onSurface,
            size = iconSize
        )
    }
}

private fun gapAbove(above: ChatRow?, row: ChatRow): Dp = when {
    above == null -> 0.dp
    row is CopyRow -> CopyGap
    row is UserRow ||
        above is UserRow ||
        row is ApprovalRow ||
        above is ApprovalRow ||
        row is QuestionRow ||
        above is QuestionRow -> MessageGap
    else -> BlockGap
}

private suspend fun LazyListState.scrollToBottomExact() {
    val total = layoutInfo.totalItemsCount
    if (total == 0) return
    val lastIndex = total - 1
    val last = layoutInfo.visibleItemsInfo.lastOrNull()
    if (last == null || last.index < lastIndex) {
        scrollToItem(lastIndex)
    }
    val updated = layoutInfo
    val updatedLast = updated.visibleItemsInfo.lastOrNull() ?: return
    val targetBottom = updated.viewportEndOffset - updated.afterContentPadding
    val overflow = (updatedLast.offset + updatedLast.size) - targetBottom
    if (overflow > 0) {
        scrollBy(overflow.toFloat())
    }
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
    submittingInteractions: Set<String>,
    connectorIcons: Map<String, String>,
    topContentPadding: Dp,
    bottomContentPadding: Dp,
    emptyStateBottomPadding: Dp,
    floatingBottomClearance: Dp,
    snackbarLift: Dp,
    onOpenFile: (String) -> Unit,
    onRetryLoad: () -> Unit,
    onApproveTool: ((String, ApprovalDecision) -> Unit)? = null,
    onRespondQuestion: ((String, String) -> Unit)? = null,
) {
    AnimatedContent(
        targetState = chat.threadId ?: "new",
        transitionSpec = { OrchMotion.FadeThrough },
        label = "chatThreadSwitch"
    ) { _ ->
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
                Pair(
                    listState.isScrollInProgress,
                    listState.canScrollForward,
                )
            }.distinctUntilChanged().collect { (scrolling, canForward) ->
                if (!scrolling && !canForward) {
                    autoFollow = true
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
                if (snap.lastVisibleIndex < snap.total - 1 || snap.overflow > 0) {
                    listState.scrollToBottomExact()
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
                AnimatedContent(
                    targetState = rows.isEmpty(),
                    transitionSpec = { OrchMotion.FadeThrough },
                    label = "chatEmptyOrList"
                ) { isEmpty ->
                    if (isEmpty) {
                        EmptyState(
                            chat = chat,
                            topPadding = topContentPadding,
                            bottomPadding = emptyStateBottomPadding,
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
                                        .animateItem(
                                            fadeInSpec = tween(210, easing = OrchMotion.EmphasizedDecelerate),
                                            placementSpec = null,
                                            fadeOutSpec = null
                                        )
                                        .padding(top = gapAbove(rows.getOrNull(index - 1), row))
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .widthIn(max = OrchDimens.ContentMaxWidth)
                                            .fillMaxWidth()
                                    ) {
                                        ChatRowView(
                                            row = row,
                                            submittingInteractions = submittingInteractions,
                                            connectorIcons = connectorIcons,
                                            onOpenFile = onOpenFile,
                                            onApproveTool = onApproveTool,
                                            onRespondQuestion = onRespondQuestion,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            AnimatedVisibility(
                visible = showPinToBottom,
                enter = fadeIn(tween(180, easing = OrchMotion.EmphasizedDecelerate)) + scaleIn(
                    initialScale = 0.85f,
                    animationSpec = OrchMotion.SnappyFloat
                ),
                exit = fadeOut(tween(110, easing = OrchMotion.EmphasizedAccelerate)) + scaleOut(targetScale = 0.85f),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .offset { IntOffset(0, -lift.roundToPx()) }
                    .padding(bottom = floatingBottomClearance)
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.minimumInteractiveComponentSize()
                ) {
                    Surface(
                        onClick = {
                            scope.launch {
                                listState.scrollToBottomExact()
                                autoFollow = true
                            }
                        },
                        shape = CircleShape,
                        color = Color.Transparent,
                        modifier = Modifier
                            .size(44.dp)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                tintAlpha = 0.14f,
                                strongBorder = true
                            )
                            .testTag("chat_scroll_to_bottom_button")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.fillMaxSize()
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
            OrchCenteredShimmer()
        }
        chat.loadFailed -> Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = topPadding, bottom = bottomPadding)
        ) {
            OrchEmptyMessage(
                text = "Couldn't load this chat",
                isError = true,
                actionLabel = "Try again",
                onAction = onRetryLoad
            )
        }
        else -> {
            val headline = if (chat.workspaceName != DEFAULT_WORKSPACE_NAME) {
                "What should we work on in ${chat.workspaceName}?"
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
                        modifier = Modifier.size(OrchDimens.BrandLogoSize)
                    )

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
    promptTokens: Long,
    compacting: Boolean,
    contextWindow: Long,
    contextRatio: Float,
    onDismiss: () -> Unit
) {
    val pct = (contextRatio * 100f).roundToInt().coerceIn(0, 100)
    val contextLabel = if (contextWindow > 0L) {
        "${formatTokenCount(promptTokens)} / ${formatTokenCount(contextWindow)} ($pct%)"
    } else {
        formatTokenCount(promptTokens)
    }
    val threshold = OrchConstants.COMPACTION_THRESHOLD_RATIO.toFloat()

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
                    color = if (contextRatio >= threshold) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    trackColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(5.dp)
                        .clip(CircleShape)
                )
            }
            UsageMetricRow(
                label = "Compaction",
                value = if (compacting) "Compacting…" else "Auto at ${OrchConstants.COMPACTION_THRESHOLD_PCT}%"
            )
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

internal fun formatTokenCount(tokens: Long): String = when {
    tokens >= 1_000_000L -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0)
    tokens >= 1_000L -> String.format(Locale.US, "%.1fK", tokens / 1_000.0)
    else -> tokens.toString()
}

