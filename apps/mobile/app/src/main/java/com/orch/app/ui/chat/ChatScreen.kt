package com.orch.app.ui.chat

import android.net.Uri
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.orch.app.R
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.ui.ChatUi
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchChip
import com.orch.app.ui.components.OrchContextRing
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchIconGroup
import com.orch.app.ui.components.OrchIconGroupItem
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.components.orchTopBarFade
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.isScratchWorkspace
import com.orch.app.ui.sheets.UsageSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.workspaces.isGitHubRepo
import com.orch.app.ui.workspaces.repoShortName
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.time.LocalTime
import java.util.Locale

private val MessageGap = 20.dp
private val BlockGap = 8.dp
private val CopyGap = 2.dp

@Composable
fun ChatScreen(
    title: String,
    chat: ChatUi,
    userName: String?,
    workspaceRepo: String?,
    attachments: List<PendingAttachment>,
    models: List<ModelOption>,
    selectedModelId: String,
    thinkingEffort: ThinkingLevel,
    submittingInteractions: Set<String>,
    composerRequests: Flow<ComposerRequest>,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onSend: suspend (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onSelectEffort: (ThinkingLevel) -> Unit,
    onPickWorkspace: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenWork: (WorkRow) -> Unit,
    onOpenFile: (String) -> Unit,
    onApproveTool: (String, ApprovalDecision) -> Unit,
    onRespondQuestion: (String, String) -> Unit,
    onRemoveAttachment: (Uri) -> Unit,
    onRetryLoad: () -> Unit,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: suspend (String) -> List<FileSearchMatch>,
    onNotify: (String) -> Unit
) {
    val colors = OrchTheme.colors
    val scope = rememberCoroutineScope()
    val listState = key(chat.conversationKey) { rememberLazyListState() }
    var autoFollow by remember(chat.conversationKey) { mutableStateOf(true) }
    val showJumpToLatest by remember(listState) {
        derivedStateOf { listState.layoutInfo.totalItemsCount > 0 && !autoFollow && listState.canScrollForward }
    }
    val model = remember(models, selectedModelId) { models.firstOrNull { it.id == selectedModelId } }
    val contextWindow = if (chat.contextWindow > 0L) chat.contextWindow else model?.contextWindow ?: 0L
    val contextRatio = remember(chat.promptTokens, contextWindow) {
        if (contextWindow > 0L) (chat.promptTokens.toFloat() / contextWindow.toFloat()).coerceIn(0f, 1f) else 0f
    }
    var showUsage by remember(chat.threadId) { mutableStateOf(false) }
    val isNewRun = chat.threadId == null && !chat.loading && !chat.loadFailed
    val toolsEnabled = chat.workspaceUri.isNotBlank() && !chat.loading && !chat.loadFailed
    val isDefaultWorkspace = isScratchWorkspace(chat.workspaceUri)

    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.background)
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
        ) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                MessageList(
                    chat = chat,
                    userName = userName,
                    listState = listState,
                    topInset = topBarInset,
                    autoFollow = autoFollow,
                    onAutoFollowChange = { autoFollow = it },
                    onOpenWork = onOpenWork,
                    onOpenFile = onOpenFile,
                    onRetryLoad = onRetryLoad
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .orchTopBarFade(colors.background)
                        .statusBarsPadding()
                        .height(OrchDimens.BarHeight)
                        .padding(horizontal = 14.dp)
                ) {
                    OrchIconButton(
                        glyph = Symbols.ArrowBack,
                        contentDescription = "Back",
                        onClick = onBack,
                        autoMirror = true
                    )
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(start = 2.dp)
                    ) {
                        AnimatedContent(targetState = title, label = "runTitle") { current ->
                            Text(
                                text = current,
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.text,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Symbol(
                                glyph = if (isDefaultWorkspace) Symbols.Cloud else Symbols.DeployedCode,
                                contentDescription = null,
                                size = 14.dp,
                                tint = colors.textTertiary
                            )
                            Text(
                                text = chat.workspaceName,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textTertiary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    OrchIconGroup {
                        if (contextRatio > 0f || chat.compacting) {
                            OrchIconGroupItem(
                                contentDescription = "Context usage",
                                onClick = { showUsage = true }
                            ) {
                                if (chat.compacting && contextRatio == 0f) {
                                    OrchLoader(size = 18.dp, color = colors.accent)
                                } else {
                                    OrchContextRing(ratio = contextRatio, color = if (chat.compacting) colors.accent else null)
                                }
                            }
                        }
                        OrchIconGroupItem(
                            contentDescription = "Workspace files",
                            onClick = onOpenFiles,
                            enabled = toolsEnabled
                        ) {
                            Symbol(glyph = Symbols.FolderOpen, contentDescription = null, size = 20.dp)
                        }
                        OrchIconGroupItem(
                            contentDescription = "Terminal",
                            onClick = onOpenTerminal,
                            enabled = toolsEnabled
                        ) {
                            Symbol(glyph = Symbols.Terminal, contentDescription = null, size = 20.dp)
                        }
                    }
                }
                JumpToLatestButton(
                    visible = showJumpToLatest,
                    onClick = {
                        scope.launch {
                            listState.scrollToBottomExact()
                            autoFollow = true
                        }
                    },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 10.dp)
                )
                if (snackbarHostState != null) {
                    OrchSnackbarHost(
                        hostState = snackbarHostState,
                        modifier = Modifier.align(Alignment.BottomCenter)
                    )
                }
            }

            if (isNewRun) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(start = 12.dp, end = 12.dp, bottom = 6.dp)
                ) {
                    OrchChip(
                        label = chat.workspaceName,
                        onClick = onPickWorkspace,
                        leading = {
                            Symbol(
                                glyph = if (isDefaultWorkspace) Symbols.Cloud else Symbols.DeployedCode,
                                contentDescription = null,
                                size = 18.dp
                            )
                        },
                        trailingGlyph = Symbols.ExpandMore
                    )
                    val repo = repoShortName(workspaceRepo)
                    if (repo != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            if (isGitHubRepo(workspaceRepo)) {
                                Icon(
                                    painter = painterResource(R.drawable.ic_github),
                                    contentDescription = null,
                                    tint = colors.textSecondary,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                            Text(
                                text = repo,
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.textSecondary,
                                maxLines = 1
                            )
                        }
                    }
                }
            }

            Box(contentAlignment = Alignment.BottomCenter, modifier = Modifier.fillMaxWidth()) {
                Composer(
                    threadId = chat.threadId,
                    placeholder = when {
                        chat.loading -> "Loading run…"
                        chat.loadFailed -> "This run couldn't be loaded"
                        chat.streaming -> "Steer or ask…"
                        chat.threadId == null -> "Describe a task…"
                        else -> "Ask a follow-up…"
                    },
                    streaming = chat.streaming,
                    loading = chat.loading,
                    loadFailed = chat.loadFailed,
                    sending = chat.sending,
                    canSend = chat.canSend,
                    attachments = attachments,
                    taskStatus = chat.taskStatus,
                    pendingInteractions = chat.pendingInteractions,
                    submittingInteractions = submittingInteractions,
                    workspaceName = chat.workspaceName,
                    modelLabel = model?.name.orEmpty(),
                    effort = thinkingEffort.takeIf { model?.thinkingLevels?.isNotEmpty() == true },
                    effortOptions = model?.thinkingLevels.orEmpty(),
                    requests = composerRequests,
                    onSend = onSend,
                    onStop = onStop,
                    onAttach = onAttach,
                    onPickModel = onPickModel,
                    onSelectEffort = onSelectEffort,
                    onApproveTool = onApproveTool,
                    onRespondQuestion = onRespondQuestion,
                    onRemoveAttachment = onRemoveAttachment,
                    onStartDictation = onStartDictation,
                    onPushDictationPcm = onPushDictationPcm,
                    onStopDictation = onStopDictation,
                    onCancelDictation = onCancelDictation,
                    onSearchFiles = onSearchFiles,
                    onNotify = onNotify,
                    modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
                )
            }
        }
    }

    if (showUsage) {
        UsageSheet(
            promptTokens = chat.promptTokens,
            contextWindow = contextWindow,
            ratio = contextRatio,
            compacting = chat.compacting,
            onDismiss = { showUsage = false }
        )
    }
}

private fun gapAbove(above: ChatRow?, row: ChatRow): Dp = when {
    above == null -> 0.dp
    row is CopyRow -> CopyGap
    row is UserRow || above is UserRow -> MessageGap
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
    chat: ChatUi,
    userName: String?,
    listState: LazyListState,
    topInset: Dp,
    autoFollow: Boolean,
    onAutoFollowChange: (Boolean) -> Unit,
    onOpenWork: (WorkRow) -> Unit,
    onOpenFile: (String) -> Unit,
    onRetryLoad: () -> Unit,
) {
    val rows = chat.rows
    val updateAutoFollow by rememberUpdatedState(onAutoFollowChange)
    val scrollIntent = remember(listState) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y > 0f && listState.canScrollBackward) {
                    updateAutoFollow(false)
                }
                return Offset.Zero
            }
        }
    }

    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to listState.canScrollForward }
            .distinctUntilChanged()
            .collect { (scrolling, canForward) ->
                if (!scrolling && !canForward) updateAutoFollow(true)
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
            updateAutoFollow(true)
        }
    }

    LaunchedEffect(autoFollow, listState) {
        if (!autoFollow) return@LaunchedEffect
        snapshotFlow {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull() ?: return@snapshotFlow null
            val targetBottom = info.viewportEndOffset - info.afterContentPadding
            AutoFollowSnap(
                total = info.totalItemsCount,
                lastVisibleIndex = last.index,
                overflow = (last.offset + last.size) - targetBottom,
                scrolling = listState.isScrollInProgress
            )
        }.distinctUntilChanged().collect { snap ->
            if (snap == null || snap.scrolling) return@collect
            if (snap.lastVisibleIndex < snap.total - 1 || snap.overflow > 0) {
                listState.scrollToBottomExact()
            }
        }
    }

    AnimatedContent(
        targetState = rows.isEmpty(),
        label = "runEmptyOrList",
        modifier = Modifier.fillMaxSize()
    ) { isEmpty ->
        if (isEmpty) {
            RunEmptyState(
                chat = chat,
                userName = userName,
                onRetryLoad = onRetryLoad,
                modifier = Modifier.padding(top = topInset)
            )
        } else {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = topInset + 6.dp, bottom = 16.dp),
                modifier = Modifier
                    .fillMaxSize()
                    .nestedScroll(scrollIntent)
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
                            .animateItem()
                            .padding(top = gapAbove(rows.getOrNull(index - 1), row))
                    ) {
                        Box(
                            modifier = Modifier
                                .widthIn(max = OrchDimens.ContentMaxWidth)
                                .fillMaxWidth()
                        ) {
                            ChatRowView(row = row, onOpenWork = onOpenWork, onOpenFile = onOpenFile)
                        }
                    }
                }
            }
        }
    }
}

private fun greeting(name: String?, hour: Int): String {
    val part = when (hour) {
        in 5..11 -> "Morning"
        in 12..16 -> "Afternoon"
        else -> "Evening"
    }
    val first = name?.trim()?.split(Regex("\\s+"))?.firstOrNull()?.takeIf { it.isNotEmpty() }
    return if (first != null) "$part, $first" else "Good ${part.lowercase(Locale.ROOT)}"
}

@Composable
private fun RunEmptyState(
    chat: ChatUi,
    userName: String?,
    onRetryLoad: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    when {
        chat.loading -> Box(contentAlignment = Alignment.Center, modifier = modifier.fillMaxSize()) {
            OrchLoader(size = 44.dp, color = colors.accent)
        }
        chat.loadFailed -> OrchEmptyState(
            title = "Couldn't load this run",
            body = chat.errorMessage,
            glyph = Symbols.Warning,
            isError = true,
            actionLabel = "Try again",
            onAction = onRetryLoad,
            modifier = modifier
        )
        else -> {
            var hour by remember { mutableIntStateOf(LocalTime.now().hour) }
            LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
                hour = LocalTime.now().hour
            }
            val prompt = if (chat.workspaceName != OrchConstants.DEFAULT_WORKSPACE_LABEL) {
                "What should we build in ${chat.workspaceName}?"
            } else {
                "What should we build?"
            }
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
                modifier = modifier
                    .fillMaxSize()
                    .padding(horizontal = 32.dp)
            ) {
                Image(
                    painter = painterResource(R.drawable.ic_orch_logo),
                    contentDescription = stringResource(R.string.app_name),
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(54.dp)
                )
                Spacer(Modifier.height(20.dp))
                Text(
                    text = greeting(userName, hour),
                    style = MaterialTheme.typography.displaySmall,
                    color = colors.text,
                    textAlign = TextAlign.Center
                )
                Text(
                    text = prompt,
                    style = MaterialTheme.typography.displaySmall,
                    color = colors.textTertiary,
                    textAlign = TextAlign.Center
                )
            }
        }
    }
}

@Composable
private fun JumpToLatestButton(
    visible: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(MaterialTheme.motionScheme.fastEffectsSpec()) + scaleIn(MaterialTheme.motionScheme.fastSpatialSpec()),
        exit = fadeOut(MaterialTheme.motionScheme.fastEffectsSpec()) + scaleOut(MaterialTheme.motionScheme.fastSpatialSpec()),
        modifier = modifier
    ) {
        OrchIconButton(
            glyph = Symbols.ArrowDownward,
            contentDescription = "Scroll to latest",
            onClick = onClick,
            size = 42.dp,
            containerColor = colors.containerHigh
        )
    }
}
