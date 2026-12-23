package com.orch.app.ui.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import coil3.compose.AsyncImage
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.SegmentPosition
import com.orch.app.ui.components.segmentShape
import com.orch.app.ui.components.stackPosition
import com.orch.app.ui.components.stackShape
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.voice.VoicePromptRecorder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.sqrt

sealed interface ComposerRequest {
    data object Focus : ComposerRequest
    data object Dictate : ComposerRequest
    data class Insert(val text: String) : ComposerRequest
}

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

private const val LevelBars = 22

private fun extractActiveMention(text: CharSequence, selectionEnd: Int): MentionToken? {
    if (text.isEmpty()) return null
    val cursor = selectionEnd.coerceIn(0, text.length)
    var idx = cursor - 1
    while (idx >= 0 && !text[idx].isWhitespace()) {
        if (text[idx] == '@') {
            if (idx > 0 && !text[idx - 1].isWhitespace()) return null
            return MentionToken(startIndex = idx, endIndex = cursor, query = text.subSequence(idx + 1, cursor).toString())
        }
        idx--
    }
    return null
}

private fun pcmLevel(bytes: ByteArray): Float {
    var sum = 0.0
    var count = 0
    var i = 0
    while (i + 1 < bytes.size) {
        val sample = ((bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 0xFF)).toShort() / 32768.0
        sum += sample * sample
        count++
        i += 2
    }
    if (count == 0) return 0f
    return (sqrt(sum / count) * 5.0).toFloat().coerceIn(0f, 1f)
}

fun ThinkingLevel.label(): String = value.replaceFirstChar { it.titlecase(Locale.ROOT) }

@Composable
fun Composer(
    threadId: String?,
    placeholder: String,
    streaming: Boolean,
    loading: Boolean,
    loadFailed: Boolean,
    sending: Boolean,
    canSend: Boolean,
    attachments: List<PendingAttachment>,
    taskStatus: ThreadStatus?,
    pendingInteractions: List<Interaction>,
    submittingInteractions: Set<String>,
    workspaceName: String,
    modelLabel: String,
    effort: ThinkingLevel?,
    effortOptions: List<ThinkingLevel>,
    requests: Flow<ComposerRequest>,
    onSend: suspend (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onSelectEffort: (ThinkingLevel) -> Unit,
    onApproveTool: (String, ApprovalDecision) -> Unit,
    onRespondQuestion: (String, String) -> Unit,
    onRemoveAttachment: (Uri) -> Unit,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: (suspend (String) -> List<FileSearchMatch>)?,
    onNotify: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }
    val state = rememberTextFieldState()
    val hasText by remember { derivedStateOf { state.text.isNotBlank() } }
    val hasContent = hasText || attachments.isNotEmpty()
    val controlsEnabled = !loading && !loadFailed && !sending
    val sendEnabled = canSend && hasContent && controlsEnabled
    var partialSpan by remember { mutableStateOf<DictationSpan?>(null) }
    var sendingFromNewChat by remember { mutableStateOf(false) }
    var prevThreadId by remember { mutableStateOf(threadId) }
    var resetSignal by remember { mutableIntStateOf(0) }
    val activeMention by remember { derivedStateOf { extractActiveMention(state.text, state.selection.end) } }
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

    fun applyDictationText(text: String, isFinal: Boolean) {
        val clean = text.trim()
        val prev = partialSpan
        state.edit {
            val prevMatches = prev != null &&
                prev.start >= 0 &&
                prev.endExclusive <= length &&
                asCharSequence().subSequence(prev.start, prev.endExclusive).toString() == prev.inserted
            if (clean.isEmpty()) {
                if (prevMatches) replace(prev.start, prev.endExclusive, "")
                partialSpan = null
                return@edit
            }
            val start = if (prevMatches) prev.start else length
            val end = if (prevMatches) prev.endExclusive else length
            val prefix = if (start > 0 && !asCharSequence()[start - 1].isWhitespace()) " " else ""
            val inserted = prefix + clean
            replace(start, end, inserted)
            partialSpan = if (isFinal) null else DictationSpan(start, start + inserted.length, inserted)
        }
    }

    fun clearPartial(removeText: Boolean) {
        val prev = partialSpan
        partialSpan = null
        if (!removeText || prev == null) return
        state.edit {
            val prevMatches = prev.start >= 0 &&
                prev.endExclusive <= length &&
                asCharSequence().subSequence(prev.start, prev.endExclusive).toString() == prev.inserted
            if (prevMatches) replace(prev.start, prev.endExclusive, "")
        }
    }

    val dictation = rememberDictation(
        resetSignal = resetSignal,
        onStartDictation = onStartDictation,
        onPushDictationPcm = onPushDictationPcm,
        onStopDictation = onStopDictation,
        onCancelDictation = onCancelDictation,
        onPartial = { applyDictationText(it, isFinal = false) },
        onFinal = { applyDictationText(it, isFinal = true) },
        onResetPartial = ::clearPartial,
        onNotify = onNotify
    )
    val dictationAllowed = canSend && controlsEnabled
    val latestDictationAllowed by rememberUpdatedState(dictationAllowed)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && latestDictationAllowed) {
            dictation.begin()
        } else if (!granted) {
            onNotify("Microphone permission is required for dictation.")
        }
    }
    val startDictation: () -> Unit = {
        if (latestDictationAllowed && !dictation.listening) {
            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
            if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                dictation.begin()
            } else {
                permission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    LaunchedEffect(requests) {
        requests.collect { request ->
            when (request) {
                ComposerRequest.Focus -> {
                    withFrameNanos {}
                    focusRequester.requestFocus()
                    keyboardController?.show()
                }
                ComposerRequest.Dictate -> startDictation()
                is ComposerRequest.Insert -> {
                    state.edit {
                        val at = selection.end.coerceIn(0, length)
                        val prefix = if (at > 0 && !asCharSequence()[at - 1].isWhitespace()) " " else ""
                        val inserted = prefix + request.text
                        replace(at, at, inserted)
                        selection = TextRange(at + inserted.length)
                    }
                    withFrameNanos {}
                    focusRequester.requestFocus()
                    keyboardController?.show()
                }
            }
        }
    }

    val submit: () -> Unit = {
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        val promptText = state.text.toString()
        val isNewChat = threadId == null
        if (isNewChat) sendingFromNewChat = true
        scope.launch {
            try {
                if (onSend(promptText)) {
                    if (state.text.toString() == promptText) state.clearText()
                    partialSpan = null
                    mentionSuggestions = emptyList()
                    focusManager.clearFocus(force = true)
                    keyboardController?.hide()
                }
            } finally {
                if (isNewChat) sendingFromNewChat = false
            }
        }
    }

    val showMentions = controlsEnabled && activeMention != null && mentionSuggestions.isNotEmpty()
    val hasTask = taskStatus != null && taskStatus.steps.isNotEmpty()
    val segmentCount = (if (showMentions) 1 else 0) + (if (hasTask) 1 else 0) + pendingInteractions.size + 1
    var segmentIndex = 0

    Column(
        verticalArrangement = Arrangement.spacedBy(3.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 10.dp, end = 10.dp, bottom = 6.dp)
            .animateContentSize(MaterialTheme.motionScheme.defaultSpatialSpec())
    ) {
        if (showMentions) {
            MentionSegment(
                suggestions = mentionSuggestions,
                shape = stackShape(stackPosition(segmentIndex++, segmentCount)),
                onPick = { entry ->
                    val token = activeMention
                    if (token != null) {
                        state.edit {
                            if (token.startIndex >= 0 && token.endIndex <= length) {
                                replace(token.startIndex, token.endIndex, "@${entry.path} ")
                            }
                        }
                    }
                    mentionSuggestions = emptyList()
                }
            )
        }
        if (taskStatus != null && hasTask) {
            TaskSegment(
                status = taskStatus,
                shape = stackShape(stackPosition(segmentIndex++, segmentCount)),
                resetKey = threadId
            )
        }
        pendingInteractions.forEach { interaction ->
            key(interaction.id) {
                InteractionSegment(
                    interaction = interaction,
                    submitting = interaction.id in submittingInteractions,
                    workspaceName = workspaceName,
                    shape = stackShape(stackPosition(segmentIndex++, segmentCount)),
                    onApprove = onApproveTool,
                    onRespond = onRespondQuestion
                )
            }
        }
        Surface(
            shape = stackShape(stackPosition(segmentIndex, segmentCount)),
            color = colors.container,
            contentColor = colors.text,
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(6.dp)) {
                if (attachments.isNotEmpty()) {
                    AttachmentStrip(attachments, enabled = controlsEnabled, onRemove = onRemoveAttachment)
                }
                BasicTextField(
                    state = state,
                    enabled = controlsEnabled,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(
                        lineHeight = 22.sp,
                        color = if (controlsEnabled) colors.text else colors.textTertiary
                    ),
                    cursorBrush = SolidColor(colors.accent),
                    lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 1, maxHeightInLines = 6),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    decorator = { inner ->
                        Box(
                            contentAlignment = Alignment.CenterStart,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 42.dp)
                                .padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 4.dp)
                        ) {
                            if (state.text.isEmpty()) {
                                Text(
                                    text = placeholder,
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
                        .fillMaxWidth()
                        .focusRequester(focusRequester)
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp)
                ) {
                    if (dictation.listening) {
                        OrchIconButton(
                            glyph = Symbols.Close,
                            contentDescription = "Cancel dictation",
                            onClick = dictation::cancel,
                            size = 40.dp,
                            iconSize = 20.dp,
                            containerColor = colors.containerHigh
                        )
                        LevelBars(
                            levels = dictation.levels,
                            active = dictation.recording,
                            modifier = Modifier
                                .weight(1f)
                                .padding(horizontal = 6.dp)
                        )
                        if (dictation.recording) {
                            Text(
                                text = String.format(Locale.US, "%d:%02d", dictation.elapsedSeconds / 60, dictation.elapsedSeconds % 60),
                                style = CodeTextStyle.copy(fontSize = 13.sp),
                                color = colors.accentInk
                            )
                        }
                        if (dictation.connecting || dictation.stopping) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(40.dp)
                                    .semantics { contentDescription = if (dictation.connecting) "Connecting" else "Finishing" }
                            ) {
                                OrchLoader(size = 22.dp, color = colors.accent)
                            }
                        } else {
                            OrchIconButton(
                                glyph = Symbols.Check,
                                contentDescription = "Finish dictation",
                                onClick = dictation::finish,
                                size = 40.dp,
                                iconSize = 22.dp,
                                containerColor = colors.accent,
                                contentColor = colors.onAccent
                            )
                        }
                    } else {
                        OrchIconButton(
                            glyph = Symbols.Add,
                            contentDescription = "Add to run",
                            onClick = onAttach,
                            enabled = controlsEnabled,
                            size = 40.dp,
                            iconSize = 22.dp,
                            containerColor = colors.containerHigh
                        )
                        if (modelLabel.isNotBlank()) {
                            ModelGroup(
                                modelLabel = modelLabel,
                                effort = effort,
                                effortOptions = effortOptions,
                                enabled = controlsEnabled,
                                onPickModel = onPickModel,
                                onSelectEffort = onSelectEffort,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                        }
                        Spacer(Modifier.weight(1f))
                        if (!hasContent && !sending) {
                            OrchIconButton(
                                glyph = Symbols.Mic,
                                contentDescription = "Dictate",
                                onClick = startDictation,
                                enabled = dictationAllowed,
                                size = 40.dp,
                                iconSize = 22.dp,
                                containerColor = Color.Transparent,
                                contentColor = colors.textSecondary
                            )
                        } else if (sending) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(40.dp)
                                    .clip(CircleShape)
                                    .background(colors.accent)
                                    .semantics { contentDescription = "Sending" }
                            ) {
                                OrchLoader(size = 20.dp, color = colors.onAccent)
                            }
                        } else {
                            OrchIconButton(
                                glyph = Symbols.ArrowUpward,
                                contentDescription = if (streaming) "Steer" else "Send",
                                onClick = submit,
                                enabled = sendEnabled,
                                size = 40.dp,
                                iconSize = 22.dp,
                                containerColor = if (sendEnabled) colors.accent else colors.containerHigh,
                                contentColor = if (sendEnabled) colors.onAccent else colors.textTertiary
                            )
                        }
                        if (streaming) {
                            OrchIconButton(
                                glyph = Symbols.Stop,
                                contentDescription = "Stop",
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onStop()
                                },
                                size = 40.dp,
                                iconSize = 20.dp,
                                containerColor = colors.inverse,
                                contentColor = colors.onInverse,
                                filled = true
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ModelGroup(
    modelLabel: String,
    effort: ThinkingLevel?,
    effortOptions: List<ThinkingLevel>,
    enabled: Boolean,
    onPickModel: () -> Unit,
    onSelectEffort: (ThinkingLevel) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    var menuOpen by remember { mutableStateOf(false) }
    val showEffort = effort != null && effortOptions.size > 1
    Row(
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        modifier = modifier
    ) {
        Surface(
            onClick = onPickModel,
            enabled = enabled,
            shape = segmentShape(if (showEffort) SegmentPosition.Leading else SegmentPosition.Single, 18.dp, 6.dp),
            color = colors.containerHigh,
            contentColor = if (enabled) colors.text else colors.textTertiary,
            modifier = Modifier
                .height(36.dp)
                .weight(1f, fill = false)
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 12.dp)) {
                Text(
                    text = modelLabel,
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 150.dp)
                )
            }
        }
        if (showEffort && effort != null) {
            Box {
                Surface(
                    onClick = { menuOpen = true },
                    enabled = enabled,
                    shape = segmentShape(SegmentPosition.Trailing, 18.dp, 6.dp),
                    color = colors.containerHigh,
                    contentColor = if (enabled) colors.textSecondary else colors.textTertiary,
                    modifier = Modifier.height(36.dp)
                ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 12.dp)) {
                        Text(text = effort.label(), style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    shape = RoundedCornerShape(20.dp),
                    containerColor = colors.menu,
                    shadowElevation = 0.dp,
                    tonalElevation = 0.dp
                ) {
                    effortOptions.forEach { option ->
                        DropdownMenuItem(
                            text = { Text(text = option.label(), style = MaterialTheme.typography.bodyMedium, color = colors.text) },
                            onClick = {
                                menuOpen = false
                                onSelectEffort(option)
                            },
                            trailingIcon = if (option == effort) {
                                { Symbol(Symbols.Check, contentDescription = "Selected", size = 18.dp, tint = colors.accent) }
                            } else {
                                null
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MentionSegment(
    suggestions: List<FileSearchMatch>,
    shape: Shape,
    onPick: (FileSearchMatch) -> Unit
) {
    val colors = OrchTheme.colors
    Surface(
        shape = shape,
        color = colors.container,
        contentColor = colors.text,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(6.dp)) {
            suggestions.forEach { entry ->
                val name = entry.path.substringAfterLast('/').ifEmpty { entry.path }
                val parent = entry.path.substringBeforeLast('/', "").takeIf { it.isNotEmpty() && it != entry.path }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(18.dp))
                        .clickable(role = Role.Button) { onPick(entry) }
                        .padding(horizontal = 12.dp, vertical = 9.dp)
                ) {
                    FileIcon(name = name, size = 18.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = name, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (parent != null) {
                            Text(
                                text = parent,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.StartEllipsis
                            )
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
    val colors = OrchTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Bottom,
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 2.dp)
    ) {
        attachments.forEach { attachment ->
            key(attachment.uri) {
                if (attachment.isImage) {
                    Box(
                        modifier = Modifier
                            .size(60.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .background(colors.containerHighest)
                    ) {
                        AsyncImage(
                            model = attachment.uri,
                            contentDescription = attachment.name,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                        )
                        OrchIconButton(
                            glyph = Symbols.Close,
                            contentDescription = "Remove ${attachment.name}",
                            onClick = { onRemove(attachment.uri) },
                            enabled = enabled,
                            size = 22.dp,
                            iconSize = 14.dp,
                            containerColor = colors.inverse,
                            contentColor = colors.onInverse,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = (-4).dp, y = 4.dp)
                        )
                    }
                } else {
                    Surface(
                        shape = CircleShape,
                        color = colors.containerHigh,
                        contentColor = colors.text
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.padding(start = 10.dp, end = 4.dp)
                        ) {
                            FileIcon(name = attachment.name, size = 16.dp)
                            Text(
                                text = attachment.name,
                                style = MaterialTheme.typography.labelMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 160.dp)
                            )
                            OrchIconButton(
                                glyph = Symbols.Close,
                                contentDescription = "Remove ${attachment.name}",
                                onClick = { onRemove(attachment.uri) },
                                enabled = enabled,
                                size = 32.dp,
                                iconSize = 16.dp,
                                containerColor = Color.Transparent,
                                contentColor = colors.textSecondary
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LevelBars(
    levels: List<Float>,
    active: Boolean,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .height(32.dp)
            .semantics { contentDescription = if (active) "Listening" else "Starting microphone" }
    ) {
        levels.forEach { level ->
            val height by animateDpAsState(
                targetValue = 4.dp + 24.dp * (if (active) level else 0f),
                animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
                label = "level"
            )
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .height(height.coerceAtLeast(3.dp))
                    .clip(CircleShape)
                    .background(if (active) colors.accent else colors.outline)
            )
        }
    }
}

@Stable
private class DictationController(
    private val scope: CoroutineScope,
    private val recorder: VoicePromptRecorder,
    private val callbacks: () -> DictationCallbacks,
) {
    var recording by mutableStateOf(false)
        private set
    var connecting by mutableStateOf(false)
        private set
    var stopping by mutableStateOf(false)
        private set
    var elapsedSeconds by mutableIntStateOf(0)
    var levels by mutableStateOf(List(LevelBars) { 0f })
        private set

    val listening: Boolean
        get() = recording || connecting || stopping

    private var sessionToken = 0
    private var startJob: Job? = null
    private var stopDrainJob: Job? = null

    private fun reset(notifyCancel: Boolean, removeText: Boolean = notifyCancel) {
        val wasActive = listening
        sessionToken += 1
        startJob?.cancel()
        startJob = null
        stopDrainJob?.cancel()
        stopDrainJob = null
        recorder.stop()
        if (notifyCancel && wasActive) callbacks().cancel()
        recording = false
        connecting = false
        stopping = false
        levels = List(LevelBars) { 0f }
        callbacks().resetPartial(removeText)
    }

    fun cancel() = reset(notifyCancel = true, removeText = true)

    fun shutdown() {
        cancel()
        recorder.shutdown()
    }

    fun finish() {
        if (!recording) return
        val token = sessionToken
        recording = false
        stopping = true
        recorder.stop()
        callbacks().stop()
        stopDrainJob?.cancel()
        stopDrainJob = scope.launch {
            delay(1500)
            if (sessionToken == token && stopping) cancel()
        }
    }

    fun begin() {
        if (listening) return
        val token = ++sessionToken
        connecting = true
        callbacks().resetPartial(false)
        startJob = scope.launch {
            val started = callbacks().start { event ->
                scope.launch(Dispatchers.Main.immediate) {
                    if (sessionToken != token) return@launch
                    when (event) {
                        is DictationEvent.Partial -> callbacks().partial(event.text)
                        is DictationEvent.Final -> callbacks().final(event.text)
                        is DictationEvent.Stopped -> reset(notifyCancel = false)
                        is DictationEvent.Error -> {
                            reset(notifyCancel = false)
                            callbacks().notify(event.message)
                        }
                    }
                }
            }
            if (sessionToken != token) {
                if (started.isSuccess) callbacks().cancel()
                return@launch
            }
            if (started.isFailure) {
                reset(notifyCancel = false)
                callbacks().notify(started.exceptionOrNull()?.message ?: "Dictation connection failed.")
                return@launch
            }
            val result = recorder.start(
                onChunk = { bytes ->
                    callbacks().push(bytes)
                    val level = pcmLevel(bytes)
                    scope.launch(Dispatchers.Main.immediate) {
                        if (sessionToken == token && recording) levels = levels.drop(1) + level
                    }
                },
                onLimit = {
                    scope.launch(Dispatchers.Main.immediate) {
                        if (sessionToken == token) finish()
                    }
                },
                onError = { message ->
                    scope.launch(Dispatchers.Main.immediate) {
                        if (sessionToken == token) {
                            cancel()
                            callbacks().notify(message)
                        }
                    }
                }
            )
            if (sessionToken != token) {
                recorder.stop()
                callbacks().cancel()
                return@launch
            }
            connecting = false
            result
                .onSuccess { recording = true }
                .onFailure {
                    callbacks().cancel()
                    callbacks().notify(it.message ?: "Microphone unavailable")
                }
        }
    }
}

private class DictationCallbacks(
    var start: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    var push: (ByteArray) -> Unit,
    var stop: () -> Unit,
    var cancel: () -> Unit,
    var partial: (String) -> Unit,
    var final: (String) -> Unit,
    var resetPartial: (Boolean) -> Unit,
    var notify: (String) -> Unit,
)

@Composable
private fun rememberDictation(
    resetSignal: Int,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onPartial: (String) -> Unit,
    onFinal: (String) -> Unit,
    onResetPartial: (Boolean) -> Unit,
    onNotify: (String) -> Unit,
): DictationController {
    val scope = rememberCoroutineScope()
    val callbacks = remember {
        DictationCallbacks(
            start = onStartDictation,
            push = onPushDictationPcm,
            stop = onStopDictation,
            cancel = onCancelDictation,
            partial = onPartial,
            final = onFinal,
            resetPartial = onResetPartial,
            notify = onNotify,
        )
    }.apply {
        start = onStartDictation
        push = onPushDictationPcm
        stop = onStopDictation
        cancel = onCancelDictation
        partial = onPartial
        final = onFinal
        resetPartial = onResetPartial
        notify = onNotify
    }
    val controller = remember(scope) {
        DictationController(scope = scope, recorder = VoicePromptRecorder(), callbacks = { callbacks })
    }
    DisposableEffect(controller) {
        onDispose { controller.shutdown() }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (controller.listening) controller.cancel()
    }
    LaunchedEffect(resetSignal) {
        if (resetSignal > 0) controller.cancel()
    }
    LaunchedEffect(controller.recording) {
        controller.elapsedSeconds = 0
        while (controller.recording) {
            delay(1000)
            controller.elapsedSeconds += 1
        }
    }
    return controller
}
