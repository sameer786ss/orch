package com.orch.app.ui.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import coil3.compose.AsyncImage
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.voice.VoicePromptRecorder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.roundToInt

private data class MentionToken(
    val startIndex: Int,
    val endIndex: Int,
    val query: String
)

private data class DictationSpan(
    val start: Int,
    val endExclusive: Int,
    val inserted: String
)

private fun extractActiveMention(text: CharSequence, selectionEnd: Int): MentionToken? {
    if (text.isEmpty()) return null
    val cursor = selectionEnd.coerceIn(0, text.length)
    var idx = cursor - 1
    while (idx >= 0 && !text[idx].isWhitespace()) {
        if (text[idx] == '@') {
            if (idx > 0 && !text[idx - 1].isWhitespace()) return null
            val query = text.subSequence(idx + 1, cursor).toString()
            return MentionToken(startIndex = idx, endIndex = cursor, query = query)
        }
        idx--
    }
    return null
}

@Composable
fun Composer(
    threadId: String? = null,
    placeholder: String,
    streaming: Boolean,
    loading: Boolean = false,
    loadFailed: Boolean = false,
    sending: Boolean = false,
    canSend: Boolean,
    attachments: List<PendingAttachment>,
    taskStatus: ThreadStatus? = null,
    pendingInteractions: List<Interaction> = emptyList(),
    submittingInteractions: Set<String> = emptySet(),
    onApproveTool: ((String, ApprovalDecision) -> Unit)? = null,
    onRespondQuestion: ((String, String) -> Unit)? = null,
    modelLabel: String,
    contextRatio: Float,
    compacting: Boolean = false,
    onOpenUsage: () -> Unit,
    onSend: suspend (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onRemoveAttachment: (Uri) -> Unit,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: (suspend (String) -> List<FileSearchMatch>)? = null,
    onNotify: (String) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val state = rememberTextFieldState()
    val hasText by remember { derivedStateOf { state.text.isNotBlank() } }
    val hasContent = hasText || attachments.isNotEmpty()
    val controlsEnabled = !loading && !loadFailed && !sending
    val sendEnabled = canSend && hasContent && controlsEnabled
    var micActive by remember { mutableStateOf(false) }
    var partialSpan by remember { mutableStateOf<DictationSpan?>(null) }
    var sendingFromNewChat by remember { mutableStateOf(false) }
    var prevThreadId by remember { mutableStateOf(threadId) }
    var resetSignal by remember { mutableIntStateOf(0) }

    val activeMention by remember {
        derivedStateOf { extractActiveMention(state.text, state.selection.end) }
    }
    var mentionSuggestions by remember { mutableStateOf<List<FileSearchMatch>>(emptyList()) }

    LaunchedEffect(threadId) {
        val prev = prevThreadId
        prevThreadId = threadId
        if (prev != threadId && !(prev == null && threadId != null && sendingFromNewChat)) {
            mentionSuggestions = emptyList()
            partialSpan = null
            state.clearText()
            resetSignal += 1
        }
    }

    LaunchedEffect(activeMention?.query, onSearchFiles, controlsEnabled) {
        val token = activeMention
        val searcher = onSearchFiles
        if (!controlsEnabled || token == null || searcher == null) {
            mentionSuggestions = emptyList()
            return@LaunchedEffect
        }
        delay(150)
        mentionSuggestions = runCatchingSuspend { searcher(token.query) }.getOrDefault(emptyList()).take(6)
    }

    fun dismissKeyboard() {
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
    }

    fun applyDictationText(text: String, isFinal: Boolean) {
        val clean = text.trim()
        val prev = partialSpan
        if (clean.isEmpty()) {
            if (prev != null) {
                state.edit {
                    if (
                        prev.start >= 0 &&
                        prev.endExclusive <= length &&
                        asCharSequence().subSequence(prev.start, prev.endExclusive).toString() == prev.inserted
                    ) {
                        replace(prev.start, prev.endExclusive, "")
                    }
                }
            }
            partialSpan = null
            return
        }
        state.edit {
            val prevMatches = prev != null &&
                prev.start >= 0 &&
                prev.endExclusive <= length &&
                asCharSequence().subSequence(prev.start, prev.endExclusive).toString() == prev.inserted
            val start = if (prevMatches) prev.start else length
            val end = if (prevMatches) prev.endExclusive else length
            val prefix = if (start > 0 && !asCharSequence()[start - 1].isWhitespace()) " " else ""
            val inserted = prefix + clean
            replace(start, end, inserted)
            partialSpan = if (isFinal) null else DictationSpan(start, start + inserted.length, inserted)
        }
    }

    val threshold = OrchConstants.COMPACTION_THRESHOLD_RATIO.toFloat()

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = OrchDimens.ScreenPadding)
    ) {
        AnimatedVisibility(
            visible = controlsEnabled && activeMention != null && mentionSuggestions.isNotEmpty()
        ) {
            OutlinedCard(
                shape = MaterialTheme.shapes.large,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .heightIn(max = 240.dp)
            ) {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    mentionSuggestions.forEachIndexed { index, entry ->
                        if (index > 0) {
                            HorizontalDivider()
                        }
                        Surface(
                            onClick = {
                                val token = activeMention ?: return@Surface
                                state.edit {
                                    if (token.startIndex >= 0 && token.endIndex <= length) {
                                        replace(token.startIndex, token.endIndex, "@${entry.path} ")
                                    }
                                }
                                mentionSuggestions = emptyList()
                            },
                            color = Color.Transparent,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = OrchDimens.TouchTarget)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp)
                            ) {
                                val fileName = entry.path.substringAfterLast('/').ifEmpty { entry.path }
                                val parentDir = entry.path.substringBeforeLast('/', "").takeIf { it.isNotEmpty() && it != entry.path }
                                FileIcon(name = fileName, size = 16.dp)
                                Text(
                                    text = fileName,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false)
                                )
                                if (parentDir != null) {
                                    Text(
                                        text = parentDir,
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        val hasStatus = taskStatus != null && taskStatus.steps.isNotEmpty()
        val hasInteractions = pendingInteractions.isNotEmpty()

        AnimatedVisibility(visible = hasStatus || hasInteractions) {
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .animateContentSize()
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    if (hasStatus) {
                        StatusDock(
                            status = taskStatus!!,
                            resetKey = threadId,
                        )
                    }
                    if (hasStatus && hasInteractions) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                    if (hasInteractions) {
                        InteractionDock(
                            interactions = pendingInteractions,
                            submittingInteractions = submittingInteractions,
                            onApproveTool = onApproveTool,
                            onRespondQuestion = onRespondQuestion,
                        )
                    }
                }
            }
        }

        Surface(
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            border = BorderStroke(
                width = 1.dp,
                color = if (micActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
            ),
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 10.dp)
                .animateContentSize()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp, vertical = 6.dp)
            ) {
                if (attachments.isNotEmpty()) {
                    AttachmentStrip(attachments, enabled = controlsEnabled, onRemove = onRemoveAttachment)
                }
                BasicTextField(
                    state = state,
                    enabled = controlsEnabled,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(
                        color = if (controlsEnabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
                    ),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 1, maxHeightInLines = 6),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    decorator = { inner ->
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 40.dp)
                                .padding(top = 7.dp, bottom = 2.dp),
                            contentAlignment = Alignment.CenterStart
                        ) {
                            if (state.text.isEmpty()) {
                                Text(
                                    text = placeholder,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            inner()
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp)
                        .testTag("composer_input")
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    IconButton(
                        onClick = onAttach,
                        enabled = controlsEnabled,
                        modifier = Modifier.testTag("composer_attach_button")
                    ) {
                        Codicon(
                            glyph = Codicons.Add,
                            contentDescription = "Attach",
                            tint = if (controlsEnabled) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                            size = 21.dp
                        )
                    }
                    Box(modifier = Modifier.weight(1f)) {
                        Surface(
                            onClick = onPickModel,
                            enabled = controlsEnabled,
                            shape = CircleShape,
                            color = Color.Transparent,
                            modifier = Modifier
                                .heightIn(min = OrchDimens.TouchTarget)
                                .testTag("composer_model_button")
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                            ) {
                                val modelTint = if (controlsEnabled) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                                Text(
                                    text = modelLabel,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = modelTint,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false)
                                )
                                Codicon(
                                    glyph = Codicons.ChevronDown,
                                    contentDescription = null,
                                    tint = modelTint,
                                    size = 15.dp
                                )
                            }
                        }
                    }
                    if (contextRatio > 0f || compacting) {
                        val contextPercent = (contextRatio * 100f).roundToInt().coerceIn(0, 100)
                        val usageDescription = buildString {
                            append("Context window $contextPercent% used")
                            if (compacting) append(", compacting context")
                        }
                        val ringColor = when {
                            contextRatio >= threshold -> MaterialTheme.colorScheme.error
                            compacting -> MaterialTheme.colorScheme.primary
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        }
                        val ringContent: @Composable () -> Unit = {
                            if (compacting && contextRatio == 0f) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = ringColor
                                )
                            } else {
                                CircularProgressIndicator(
                                    progress = { contextRatio },
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = ringColor
                                )
                            }
                        }
                        IconButton(
                            onClick = onOpenUsage,
                            modifier = Modifier
                                .semantics { contentDescription = usageDescription }
                                .testTag("composer_context_ring"),
                            content = ringContent
                        )
                    }
                    val showMic = (canSend || micActive) && !sending && (micActive || !hasContent)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.padding(end = 2.dp)
                    ) {
                        if (streaming) {
                            FilledIconButton(
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onStop()
                                },
                                colors = IconButtonDefaults.filledIconButtonColors(
                                    containerColor = MaterialTheme.colorScheme.error,
                                    contentColor = MaterialTheme.colorScheme.onError
                                ),
                                modifier = Modifier.testTag("composer_stop_button")
                            ) {
                                Codicon(
                                    glyph = Codicons.PrimitiveSquare,
                                    contentDescription = "Stop",
                                    size = 18.dp
                                )
                            }
                        }
                        AnimatedContent(
                            targetState = showMic,
                            label = "composerAction"
                        ) { isMic ->
                            if (isMic) {
                                MicButton(
                                    enabled = canSend && controlsEnabled,
                                    resetSignal = resetSignal,
                                    onStartDictation = onStartDictation,
                                    onPushDictationPcm = onPushDictationPcm,
                                    onStopDictation = onStopDictation,
                                    onCancelDictation = onCancelDictation,
                                    onBusyChange = { micActive = it },
                                    onPartial = { text -> applyDictationText(text, isFinal = false) },
                                    onFinal = { text -> applyDictationText(text, isFinal = true) },
                                    onResetPartial = { partialSpan = null },
                                    onNotify = onNotify
                                )
                            } else {
                                FilledIconButton(
                                    onClick = {
                                        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                                        val promptText = state.text.toString()
                                        val isNewChat = threadId == null
                                        if (isNewChat) sendingFromNewChat = true
                                        scope.launch {
                                            try {
                                                if (onSend(promptText)) {
                                                    if (state.text.toString() == promptText) {
                                                        state.clearText()
                                                    }
                                                    partialSpan = null
                                                    mentionSuggestions = emptyList()
                                                    dismissKeyboard()
                                                }
                                            } finally {
                                                if (isNewChat) sendingFromNewChat = false
                                            }
                                        }
                                    },
                                    enabled = sendEnabled && !sending,
                                    modifier = Modifier.testTag("composer_send_button")
                                ) {
                                    if (sending) {
                                        CircularProgressIndicator(
                                            modifier = Modifier
                                                .size(18.dp)
                                                .semantics { contentDescription = "Sending" },
                                            strokeWidth = 2.dp,
                                            color = LocalContentColor.current
                                        )
                                    } else {
                                        Codicon(
                                            glyph = Codicons.ArrowUp,
                                            contentDescription = if (streaming) "Steer" else "Send",
                                            size = 20.dp
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AttachmentStrip(
    attachments: List<PendingAttachment>,
    enabled: Boolean,
    onRemove: (Uri) -> Unit
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 8.dp)
    ) {
        attachments.forEach { attachment ->
            androidx.compose.runtime.key(attachment.uri) {
                if (attachment.isImage) {
                    Box(modifier = Modifier.padding(top = 8.dp, end = 8.dp)) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainerHighest,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            modifier = Modifier.size(56.dp)
                        ) {
                            AsyncImage(
                                model = attachment.uri,
                                contentDescription = attachment.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize()
                            )
                        }
                        IconButton(
                            onClick = { onRemove(attachment.uri) },
                            enabled = enabled,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = 14.dp, y = (-14).dp)
                        ) {
                            Surface(
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                                modifier = Modifier.size(22.dp)
                            ) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier.fillMaxSize()
                                ) {
                                    Codicon(
                                        glyph = Codicons.Close,
                                        contentDescription = "Remove ${attachment.name}",
                                        tint = MaterialTheme.colorScheme.onSurface,
                                        size = 13.dp
                                    )
                                }
                            }
                        }
                    }
                } else {
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.padding(start = 10.dp, end = 2.dp)
                        ) {
                            FileIcon(
                                name = attachment.name,
                                size = 15.dp
                            )
                            Text(
                                text = attachment.name,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier
                                    .widthIn(max = 160.dp)
                                    .padding(vertical = 8.dp)
                            )
                            IconButton(
                                onClick = { onRemove(attachment.uri) },
                                enabled = enabled
                            ) {
                                Codicon(
                                    glyph = Codicons.Close,
                                    contentDescription = "Remove ${attachment.name}",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    size = 14.dp
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MicButton(
    enabled: Boolean,
    resetSignal: Int,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onBusyChange: (Boolean) -> Unit,
    onPartial: (String) -> Unit,
    onFinal: (String) -> Unit,
    onResetPartial: () -> Unit,
    onNotify: (String) -> Unit
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val recorder = remember { VoicePromptRecorder() }
    var recording by remember { mutableStateOf(false) }
    var connecting by remember { mutableStateOf(false) }
    var stopping by remember { mutableStateOf(false) }
    var sessionToken by remember { mutableIntStateOf(0) }
    var startJob by remember { mutableStateOf<Job?>(null) }
    var stopDrainJob by remember { mutableStateOf<Job?>(null) }
    var elapsedSeconds by remember { mutableIntStateOf(0) }
    val latestStart by rememberUpdatedState(onStartDictation)
    val latestPush by rememberUpdatedState(onPushDictationPcm)
    val latestStop by rememberUpdatedState(onStopDictation)
    val latestCancel by rememberUpdatedState(onCancelDictation)
    val latestBusyChange by rememberUpdatedState(onBusyChange)
    val latestPartial by rememberUpdatedState(onPartial)
    val latestFinal by rememberUpdatedState(onFinal)
    val latestReset by rememberUpdatedState(onResetPartial)
    val latestNotify by rememberUpdatedState(onNotify)

    fun resetSessionState(notifyCancel: Boolean) {
        val wasActive = recording || connecting || stopping
        sessionToken += 1
        startJob?.cancel()
        startJob = null
        stopDrainJob?.cancel()
        stopDrainJob = null
        recorder.stop()
        if (notifyCancel && wasActive) {
            latestCancel()
        }
        recording = false
        connecting = false
        stopping = false
        latestReset()
        latestBusyChange(false)
    }

    fun cancelSession() {
        resetSessionState(notifyCancel = true)
    }

    LaunchedEffect(resetSignal) {
        if (resetSignal > 0) {
            cancelSession()
        }
    }

    DisposableEffect(recorder) {
        onDispose {
            cancelSession()
            recorder.shutdown()
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (recording || connecting || stopping) {
            cancelSession()
        }
    }

    LaunchedEffect(recording) {
        elapsedSeconds = 0
        while (recording) {
            delay(1000)
            elapsedSeconds++
        }
    }

    fun finish() {
        if (!recording) return
        val token = sessionToken
        recording = false
        stopping = true
        recorder.stop()
        latestStop()
        stopDrainJob?.cancel()
        stopDrainJob = scope.launch {
            delay(1500)
            if (sessionToken == token && stopping) {
                cancelSession()
            }
        }
    }

    fun begin() {
        if (recording || connecting || stopping) return
        val token = ++sessionToken
        connecting = true
        latestBusyChange(true)
        latestReset()
        startJob = scope.launch {
            val started = latestStart { ev ->
                scope.launch(Dispatchers.Main.immediate) {
                    if (sessionToken != token) return@launch
                    when (ev) {
                        is DictationEvent.Partial -> latestPartial(ev.text)
                        is DictationEvent.Final -> latestFinal(ev.text)
                        is DictationEvent.Stopped -> resetSessionState(notifyCancel = false)
                        is DictationEvent.Error -> {
                            resetSessionState(notifyCancel = false)
                            latestNotify(ev.message)
                        }
                    }
                }
            }
            if (sessionToken != token) {
                if (started.isSuccess) latestCancel()
                return@launch
            }
            if (started.isFailure) {
                resetSessionState(notifyCancel = false)
                latestNotify(started.exceptionOrNull()?.message ?: "Dictation connection failed.")
                return@launch
            }
            val rec = recorder.start(
                onChunk = { bytes -> latestPush(bytes) },
                onLimit = {
                    scope.launch(Dispatchers.Main.immediate) {
                        if (sessionToken == token) finish()
                    }
                },
                onError = { message ->
                    scope.launch(Dispatchers.Main.immediate) {
                        if (sessionToken == token) {
                            cancelSession()
                            latestNotify(message)
                        }
                    }
                }
            )
            if (sessionToken != token) {
                recorder.stop()
                latestCancel()
                return@launch
            }
            connecting = false
            rec.onSuccess { recording = true }
                .onFailure {
                    latestCancel()
                    latestBusyChange(false)
                    latestNotify(it.message ?: "Microphone unavailable")
                }
        }
    }

    val latestEnabled by rememberUpdatedState(enabled)

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && latestEnabled) {
            begin()
        } else if (!granted) {
            latestNotify("Microphone permission is required for dictation.")
        }
    }

    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (recording) {
            Text(
                text = String.format(Locale.US, "%d:%02d", elapsedSeconds / 60, elapsedSeconds % 60),
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.primary
            )
        }
        val activeCanStopOrCancel = recording || connecting
        val contentDesc = when {
            connecting -> "Cancel dictation"
            stopping -> "Stopping dictation"
            recording -> "Stop recording"
            else -> "Dictate"
        }
        val onClickAction = {
            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
            when {
                connecting -> cancelSession()
                recording -> finish()
                context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED -> begin()
                else -> permission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
        FilledTonalIconButton(
            onClick = { onClickAction() },
            enabled = (enabled || activeCanStopOrCancel) && !stopping,
            colors = if (recording) {
                IconButtonDefaults.filledTonalIconButtonColors(
                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                    contentColor = MaterialTheme.colorScheme.primary
                )
            } else {
                IconButtonDefaults.filledTonalIconButtonColors()
            },
            modifier = Modifier.testTag("composer_mic_button")
        ) {
            if (connecting || stopping) {
                CircularProgressIndicator(
                    modifier = Modifier
                        .size(18.dp)
                        .semantics { contentDescription = contentDesc },
                    strokeWidth = 2.dp,
                    color = LocalContentColor.current
                )
            } else {
                Codicon(
                    glyph = if (recording) Codicons.PrimitiveSquare else Codicons.Mic,
                    contentDescription = contentDesc,
                    size = 20.dp
                )
            }
        }
    }
}
