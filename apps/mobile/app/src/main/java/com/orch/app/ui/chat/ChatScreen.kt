package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.orch.app.R
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.TimelineRows
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.ui.ChatControls
import com.orch.app.ui.DictationCommand
import com.orch.app.ui.DictationUi
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.IconTone
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchIconGroup
import com.orch.app.ui.components.OrchIconGroupItem
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchProgressRing
import com.orch.app.ui.components.OrchScaffold
import com.orch.app.ui.components.OrchTopBar
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.isScratchWorkspace
import com.orch.app.ui.sheets.UsageSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.workspaces.isGitHubRepo
import com.orch.app.ui.workspaces.repoShortName
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.time.LocalTime
import java.util.Locale

private val MessageGap = 20.dp
private val BlockGap = 8.dp
private val CopyGap = 2.dp

@Immutable
data class ChatScreenActions(
    val onBack: () -> Unit,
    val onPickWorkspace: () -> Unit,
    val onOpenFiles: () -> Unit,
    val onOpenTerminal: () -> Unit,
    val onOpenWork: (WorkRow) -> Unit,
    val onOpenFile: (String) -> Unit,
    val onRetryLoad: () -> Unit,
    val composer: ComposerActions,
)

@Composable
fun ChatScreen(
    title: String,
    chat: ChatControls,
    timeline: StateFlow<TimelineRows?>,
    userName: String?,
    workspaceRepo: String?,
    attachments: List<PendingAttachment>,
    models: List<ModelOption>,
    selectedModelId: String,
    thinkingEffort: ThinkingLevel,
    submittingInteractions: Set<String>,
    dictation: DictationUi,
    dictationLevels: StateFlow<List<Float>>,
    dictationCommands: Flow<DictationCommand>,
    launch: ComposerLaunch?,
    onConsumed: (ComposerLaunch) -> Unit,
    snackbarHostState: SnackbarHostState?,
    actions: ChatScreenActions
) {
    val scheme = MaterialTheme.colorScheme
    val model = remember(models, selectedModelId) { models.firstOrNull { it.id == selectedModelId } }
    val contextWindow = if (chat.contextWindow > 0L) chat.contextWindow else model?.contextWindow ?: 0L
    val contextRatio = remember(chat.promptTokens, contextWindow) {
        if (contextWindow > 0L) (chat.promptTokens.toFloat() / contextWindow.toFloat()).coerceIn(0f, 1f) else 0f
    }
    var showUsage by rememberSaveable(chat.conversationKey) { mutableStateOf(false) }
    val isNewRun = chat.threadId == null && !chat.loading && !chat.loadFailed && !chat.sending
    val toolsEnabled = chat.workspaceUri.isNotBlank() && !chat.loading && !chat.loadFailed
    val isDefaultWorkspace = isScratchWorkspace(chat.workspaceUri)

    OrchScaffold(
        snackbarHostState = snackbarHostState,
        topBar = {
            OrchTopBar(
                leading = {
                    OrchIconButton(
                        glyph = Symbols.ArrowBack,
                        contentDescription = stringResource(R.string.back),
                        onClick = actions.onBack,
                        autoMirror = true
                    )
                },
                title = {
                    Column(modifier = Modifier.padding(start = 2.dp)) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleMedium,
                            color = scheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Symbol(
                                glyph = if (isDefaultWorkspace) Symbols.Cloud else Symbols.DeployedCode,
                                contentDescription = null,
                                size = 14.dp,
                                tint = scheme.onSurfaceVariant
                            )
                            Text(
                                text = chat.workspaceName,
                                style = MaterialTheme.typography.labelSmall,
                                color = scheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                },
                actions = {
                    OrchIconGroup {
                        if (contextRatio > 0f || chat.compacting) {
                            OrchIconGroupItem(
                                contentDescription = "Context usage",
                                onClick = { showUsage = true }
                            ) {
                                if (chat.compacting && contextRatio == 0f) {
                                    OrchLoader(size = 18.dp, color = scheme.primary)
                                } else {
                                    OrchProgressRing(
                                        ratio = contextRatio,
                                        color = when {
                                            chat.compacting -> scheme.primary
                                            contextRatio >= OrchConstants.COMPACTION_THRESHOLD_PCT / 100f -> scheme.error
                                            else -> scheme.onSurfaceVariant
                                        }
                                    )
                                }
                            }
                        }
                        OrchIconGroupItem(
                            contentDescription = "Workspace files",
                            onClick = actions.onOpenFiles,
                            enabled = toolsEnabled
                        ) {
                            Symbol(glyph = Symbols.FolderOpen, contentDescription = null, size = 20.dp)
                        }
                        OrchIconGroupItem(
                            contentDescription = stringResource(R.string.terminal),
                            onClick = actions.onOpenTerminal,
                            enabled = toolsEnabled
                        ) {
                            Symbol(glyph = Symbols.Terminal, contentDescription = null, size = 20.dp)
                        }
                    }
                }
            )
        },
        bottomBar = {
            Column(Modifier.fillMaxWidth()) {
                if (isNewRun) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(start = 12.dp, end = 12.dp, bottom = 6.dp)
                    ) {
                        OrchActionChip(
                            label = chat.workspaceName,
                            onClick = actions.onPickWorkspace,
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
                                        tint = scheme.onSurfaceVariant,
                                        modifier = Modifier.size(14.dp)
                                    )
                                }
                                Text(
                                    text = repo,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 1
                                )
                            }
                        }
                    }
                }

                Box(contentAlignment = Alignment.BottomCenter, modifier = Modifier.fillMaxWidth()) {
                    Composer(
                        conversationKey = chat.conversationKey,
                        placeholder = when {
                            chat.loading -> "Loading run…"
                            chat.loadFailed -> "This run couldn't be loaded"
                            chat.streaming -> "Steer or ask…"
                            chat.threadId == null -> "Describe a task…"
                            else -> "Ask a follow-up…"
                        },
                        streaming = chat.streaming,
                        workspaceUri = chat.workspaceUri,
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
                        dictation = dictation,
                        dictationLevels = dictationLevels,
                        dictationCommands = dictationCommands,
                        launch = launch,
                        onConsumed = onConsumed,
                        actions = actions.composer,
                    )
                }
            }
        }
    ) {
        key(chat.conversationKey) {
            val projection by timeline.collectAsStateWithLifecycle()
            val current = projection?.takeIf { it.conversation == chat.conversationKey }
            if (current == null || (chat.hasBlocks && !current.hasBlocks)) {
                OrchCenteredLoader()
            } else if (current.rows.isEmpty()) {
                RunEmptyState(chat = chat, userName = userName, onRetryLoad = actions.onRetryLoad)
            } else {
                Column(Modifier.fillMaxSize()) {
                    if (chat.loadError != null) {
                        OrchNotice(
                            text = chat.loadError,
                            actionLabel = stringResource(R.string.retry),
                            onAction = actions.onRetryLoad,
                            modifier = Modifier.padding(horizontal = OrchDimens.PageGutter)
                        )
                    }
                    Box(Modifier.weight(1f)) {
                        MessageList(current, actions.onOpenWork, actions.onOpenFile)
                    }
                }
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

@Composable
private fun BoxScope.MessageList(
    projection: TimelineRows,
    onOpenWork: (WorkRow) -> Unit,
    onOpenFile: (String) -> Unit
) {
    val rows = projection.rows
    val listState = rememberLazyListState()
    var follow by rememberSaveable { mutableStateOf(true) }
    var lastPrompt by rememberSaveable { mutableStateOf(projection.latestPrompt) }
    val showJump by remember(listState) { derivedStateOf { !follow && listState.canScrollForward } }
    val intent = remember(listState) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && available.y > 0f && listState.canScrollBackward) {
                    follow = false
                }
                return Offset.Zero
            }
        }
    }
    LaunchedEffect(projection.latestPrompt) {
        if (lastPrompt != projection.latestPrompt) {
            lastPrompt = projection.latestPrompt
            follow = true
        }
    }
    LaunchedEffect(listState, follow) {
        snapshotFlow {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()
            when {
                last == null || listState.isScrollInProgress -> null
                !listState.canScrollForward -> false
                follow && (last.index < info.totalItemsCount - 1 ||
                    last.offset + last.size > info.viewportEndOffset - info.afterContentPadding) -> true
                else -> null
            }
        }.collect { needsScroll ->
            when (needsScroll) {
                true -> listState.scrollToBottomExact()
                false -> follow = true
                null -> Unit
            }
        }
    }

    LazyColumn(
        state = listState,
        contentPadding = PaddingValues(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, top = 6.dp, bottom = 16.dp),
        modifier = Modifier
            .fillMaxSize()
            .nestedScroll(intent)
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
                    ChatRowView(row = row, onOpenWork = onOpenWork, onOpenFile = onOpenFile)
                }
            }
        }
    }
    JumpToLatestButton(
        visible = showJump,
        onClick = { follow = true },
        modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp)
    )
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
    chat: ChatControls,
    userName: String?,
    onRetryLoad: () -> Unit,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    when {
        chat.loading -> OrchCenteredLoader(modifier = modifier)
        chat.loadFailed -> OrchEmptyState(
            title = "Couldn't load this run",
            body = chat.loadError,
            glyph = Symbols.Warning,
            isError = true,
            actionLabel = stringResource(R.string.try_again),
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
                    color = scheme.onSurface,
                    textAlign = TextAlign.Center
                )
                Text(
                    text = prompt,
                    style = MaterialTheme.typography.displaySmall,
                    color = scheme.onSurfaceVariant,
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
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(MaterialTheme.motionScheme.fastEffectsSpec()) + scaleIn(MaterialTheme.motionScheme.fastEffectsSpec()),
        exit = fadeOut(MaterialTheme.motionScheme.fastEffectsSpec()) + scaleOut(MaterialTheme.motionScheme.fastEffectsSpec()),
        modifier = modifier
    ) {
        OrchIconButton(
            glyph = Symbols.ArrowDownward,
            contentDescription = "Scroll to latest",
            onClick = onClick,
            tone = IconTone.Tonal,
        )
    }
}
