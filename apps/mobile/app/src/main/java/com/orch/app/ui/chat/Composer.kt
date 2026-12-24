package com.orch.app.ui.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.ButtonShapes
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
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
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.ui.DictationCommand
import com.orch.app.ui.DictationUi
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
import com.orch.app.ui.theme.OrchShapes
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.util.Locale

sealed interface ComposerRequest {
    data object Focus : ComposerRequest
    data object Dictate : ComposerRequest
    data class Insert(val text: String) : ComposerRequest
}

@Immutable
data class ComposerActions(
    val onSend: suspend (String) -> Boolean,
    val onStop: () -> Unit,
    val onAttach: () -> Unit,
    val onPickModel: () -> Unit,
    val onSelectEffort: (ThinkingLevel) -> Unit,
    val onApproveTool: (String, ApprovalDecision) -> Unit,
    val onRespondQuestion: (String, String) -> Unit,
    val onRemoveAttachment: (Uri) -> Unit,
    val onBeginDictation: () -> Unit,
    val onFinishDictation: () -> Unit,
    val onCancelDictation: () -> Unit,
    val onSearchFiles: (suspend (String) -> List<FileSearchMatch>)?,
    val onNotify: (String) -> Unit,
)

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
            return MentionToken(startIndex = idx, endIndex = cursor, query = text.subSequence(idx + 1, cursor).toString())
        }
        idx--
    }
    return null
}

fun ThinkingLevel.label(): String = value.replaceFirstChar { it.titlecase(Locale.ROOT) }

@Composable
fun Composer(
    conversationKey: String,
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
    dictation: DictationUi,
    dictationLevels: StateFlow<List<Float>>,
    dictationCommands: Flow<DictationCommand>,
    requests: Flow<ComposerRequest>,
    actions: ComposerActions,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val focusRequester = remember { FocusRequester() }
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val state = key(conversationKey) { rememberTextFieldState() }
    val isTextEmpty by remember(state) { derivedStateOf { state.text.isEmpty() } }
    val hasText by remember(state) { derivedStateOf { state.text.isNotBlank() } }
    val hasContent = hasText || attachments.isNotEmpty()
    val controlsEnabled = !loading && !loadFailed && !sending
    val sendEnabled = canSend && hasContent && controlsEnabled
    val expanded = focused || hasContent || dictation.listening
    var partialSpan by remember(conversationKey) { mutableStateOf<DictationSpan?>(null) }
    val activeMention by remember(state) { derivedStateOf { extractActiveMention(state.text, state.selection.end) } }
    var mentionSuggestions by remember(conversationKey) { mutableStateOf<List<FileSearchMatch>>(emptyList()) }

    LaunchedEffect(activeMention?.query, actions.onSearchFiles, controlsEnabled) {
        val token = activeMention
        val searcher = actions.onSearchFiles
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

    LaunchedEffect(dictationCommands, state) {
        dictationCommands.collect { cmd ->
            when (cmd) {
                is DictationCommand.Partial -> applyDictationText(cmd.text, isFinal = false)
                is DictationCommand.Final -> applyDictationText(cmd.text, isFinal = true)
                is DictationCommand.ClearPartial -> clearPartial(cmd.removeText)
            }
        }
    }

    val dictationAllowed = canSend && controlsEnabled
    val latestDictationAllowed by rememberUpdatedState(dictationAllowed)
    val latestActions by rememberUpdatedState(actions)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && latestDictationAllowed) {
            latestActions.onBeginDictation()
        } else if (!granted) {
            latestActions.onNotify("Microphone permission is required for dictation.")
        }
    }
    val startDictation: () -> Unit = {
        if (latestDictationAllowed && !dictation.listening) {
            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
            if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                latestActions.onBeginDictation()
            } else {
                permission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    LaunchedEffect(requests, state) {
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
        scope.launch {
            if (actions.onSend(promptText)) {
                if (state.text.toString() == promptText) state.clearText()
                partialSpan = null
                mentionSuggestions = emptyList()
                focusManager.clearFocus(force = true)
                keyboardController?.hide()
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
                resetKey = conversationKey
            )
        }
        pendingInteractions.forEach { interaction ->
            key(interaction.id) {
                InteractionSegment(
                    interaction = interaction,
                    submitting = interaction.id in submittingInteractions,
                    workspaceName = workspaceName,
                    shape = stackShape(stackPosition(segmentIndex++, segmentCount)),
                    onApprove = actions.onApproveTool,
                    onRespond = actions.onRespondQuestion
                )
            }
        }
        Surface(
            shape = stackShape(stackPosition(segmentIndex, segmentCount)),
            color = scheme.surfaceContainer,
            contentColor = scheme.onSurface,
            modifier = Modifier
                .fillMaxWidth()
                .animateContentSize()
        ) {
            Column(
                modifier = if (expanded) {
                    Modifier.padding(8.dp)
                } else {
                    Modifier.padding(horizontal = 8.dp)
                }
            ) {
                if (attachments.isNotEmpty()) {
                    AttachmentStrip(attachments, enabled = controlsEnabled, onRemove = actions.onRemoveAttachment)
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = if (expanded) 42.dp else 56.dp)
                ) {
                    if (!expanded) {
                        OrchIconButton(
                            glyph = Symbols.Add,
                            contentDescription = "Add to run",
                            onClick = actions.onAttach,
                            enabled = controlsEnabled,
                            size = 40.dp,
                            iconSize = 22.dp,
                            containerColor = Color.Transparent,
                            contentColor = scheme.onSurfaceVariant
                        )
                    }
                    BasicTextField(
                        state = state,
                        enabled = controlsEnabled,
                        interactionSource = interactionSource,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(
                            lineHeight = 22.sp,
                            color = if (controlsEnabled) scheme.onSurface else colors.textTertiary
                        ),
                        cursorBrush = SolidColor(scheme.primary),
                        lineLimits = if (expanded) {
                            TextFieldLineLimits.MultiLine(minHeightInLines = 1, maxHeightInLines = 6)
                        } else {
                            TextFieldLineLimits.SingleLine
                        },
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        decorator = { inner ->
                            Box(
                                contentAlignment = Alignment.CenterStart,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(
                                        start = if (expanded) 12.dp else 4.dp,
                                        end = if (expanded) 12.dp else 4.dp,
                                        top = if (expanded) 10.dp else 0.dp,
                                        bottom = if (expanded) 4.dp else 0.dp
                                    )
                            ) {
                                if (isTextEmpty) {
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
                            .weight(1f)
                            .focusRequester(focusRequester)
                    )
                    if (!expanded) {
                        OrchIconButton(
                            glyph = Symbols.Mic,
                            contentDescription = "Dictate",
                            onClick = startDictation,
                            enabled = dictationAllowed,
                            size = 40.dp,
                            iconSize = 22.dp,
                            containerColor = Color.Transparent,
                            contentColor = scheme.onSurfaceVariant
                        )
                        if (streaming) {
                            StopRunButton(onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                actions.onStop()
                            })
                        }
                    }
                }
                AnimatedVisibility(visible = expanded) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 44.dp)
                    ) {
                        if (dictation.listening) {
                            OrchIconButton(
                                glyph = Symbols.Close,
                                contentDescription = "Cancel dictation",
                                onClick = actions.onCancelDictation,
                                size = 40.dp,
                                iconSize = 20.dp,
                                containerColor = scheme.surfaceContainerHigh
                            )
                            LevelBars(
                                levelsFlow = dictationLevels,
                                active = dictation.recording,
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(horizontal = 6.dp)
                            )
                            if (dictation.recording) {
                                Text(
                                    text = String.format(Locale.US, "%d:%02d", dictation.elapsedSeconds / 60, dictation.elapsedSeconds % 60),
                                    style = OrchTextStyles.CodeTabular.copy(fontSize = 13.sp),
                                    color = colors.accentInk
                                )
                            }
                            if (dictation.connecting || dictation.stopping) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(48.dp)
                                        .semantics { contentDescription = if (dictation.connecting) "Connecting" else "Finishing" }
                                ) {
                                    OrchLoader(size = 22.dp, color = scheme.primary)
                                }
                            } else {
                                OrchIconButton(
                                    glyph = Symbols.Check,
                                    contentDescription = "Finish dictation",
                                    onClick = actions.onFinishDictation,
                                    size = 40.dp,
                                    iconSize = 22.dp,
                                    containerColor = scheme.primary,
                                    contentColor = scheme.onPrimary
                                )
                            }
                        } else {
                            OrchIconButton(
                                glyph = Symbols.Add,
                                contentDescription = "Add to run",
                                onClick = actions.onAttach,
                                enabled = controlsEnabled,
                                size = 40.dp,
                                iconSize = 22.dp,
                                containerColor = scheme.surfaceContainerHigh
                            )
                            if (modelLabel.isNotBlank()) {
                                ModelGroup(
                                    modelLabel = modelLabel,
                                    effort = effort,
                                    effortOptions = effortOptions,
                                    enabled = controlsEnabled,
                                    onPickModel = actions.onPickModel,
                                    onSelectEffort = actions.onSelectEffort,
                                    modifier = Modifier.weight(1f)
                                )
                            } else {
                                Spacer(Modifier.weight(1f))
                            }
                            if (!hasContent && !sending) {
                                OrchIconButton(
                                    glyph = Symbols.Mic,
                                    contentDescription = "Dictate",
                                    onClick = startDictation,
                                    enabled = dictationAllowed,
                                    size = 40.dp,
                                    iconSize = 22.dp,
                                    containerColor = Color.Transparent,
                                    contentColor = scheme.onSurfaceVariant
                                )
                            } else if (sending) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(40.dp)
                                        .clip(CircleShape)
                                        .background(scheme.primary)
                                        .semantics { contentDescription = "Sending" }
                                ) {
                                    OrchLoader(size = 20.dp, color = scheme.onPrimary)
                                }
                            } else {
                                OrchIconButton(
                                    glyph = Symbols.ArrowUpward,
                                    contentDescription = if (streaming) "Steer" else "Send",
                                    onClick = submit,
                                    enabled = sendEnabled,
                                    size = 40.dp,
                                    iconSize = 22.dp,
                                    containerColor = if (sendEnabled) scheme.primary else scheme.surfaceContainerHigh,
                                    contentColor = if (sendEnabled) scheme.onPrimary else colors.textTertiary
                                )
                            }
                            if (streaming) {
                                StopRunButton(onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    actions.onStop()
                                })
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StopRunButton(onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    OrchIconButton(
        glyph = Symbols.Stop,
        contentDescription = "Stop",
        onClick = onClick,
        size = 40.dp,
        iconSize = 20.dp,
        containerColor = scheme.inverseSurface,
        contentColor = scheme.inverseOnSurface,
        filled = true
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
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
    val scheme = MaterialTheme.colorScheme
    var menuOpen by remember { mutableStateOf(false) }
    val showEffort = effort != null && effortOptions.size > 1
    val buttonColors = ButtonDefaults.filledTonalButtonColors(
        containerColor = scheme.surfaceContainerHigh,
        contentColor = scheme.onSurface,
        disabledContainerColor = scheme.surfaceContainerHigh,
        disabledContentColor = colors.textTertiary
    )
    Row(
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        modifier = modifier
    ) {
        Button(
            onClick = onPickModel,
            enabled = enabled,
            shapes = ButtonShapes(
                shape = segmentShape(if (showEffort) SegmentPosition.Leading else SegmentPosition.Single, 18.dp, 6.dp),
                pressedShape = MaterialTheme.shapes.medium
            ),
            colors = buttonColors,
            elevation = null,
            contentPadding = PaddingValues(horizontal = 12.dp),
            modifier = Modifier
                .heightIn(min = 36.dp)
                .weight(1f, fill = false)
        ) {
            Text(
                text = modelLabel,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (showEffort && effort != null) {
            Box {
                Button(
                    onClick = { menuOpen = true },
                    enabled = enabled,
                    shapes = ButtonShapes(
                        shape = segmentShape(SegmentPosition.Trailing, 18.dp, 6.dp),
                        pressedShape = MaterialTheme.shapes.medium
                    ),
                    colors = ButtonDefaults.filledTonalButtonColors(
                        containerColor = scheme.surfaceContainerHigh,
                        contentColor = scheme.onSurfaceVariant,
                        disabledContainerColor = scheme.surfaceContainerHigh,
                        disabledContentColor = colors.textTertiary
                    ),
                    elevation = null,
                    contentPadding = PaddingValues(horizontal = 12.dp),
                    modifier = Modifier.heightIn(min = 36.dp)
                ) {
                    Text(text = effort.label(), style = MaterialTheme.typography.labelMedium, maxLines = 1)
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    shape = OrchShapes.Menu,
                    containerColor = colors.menu,
                    shadowElevation = 0.dp,
                    tonalElevation = 0.dp
                ) {
                    effortOptions.forEach { option ->
                        DropdownMenuItem(
                            text = { Text(text = option.label(), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface) },
                            onClick = {
                                menuOpen = false
                                onSelectEffort(option)
                            },
                            trailingIcon = if (option == effort) {
                                { Symbol(Symbols.Check, contentDescription = "Selected", size = 18.dp, tint = scheme.primary) }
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
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = shape,
        color = scheme.surfaceContainer,
        contentColor = scheme.onSurface,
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
                        .clip(MaterialTheme.shapes.large)
                        .clickable(role = Role.Button) { onPick(entry) }
                        .padding(horizontal = 12.dp, vertical = 9.dp)
                ) {
                    FileIcon(name = name, size = 18.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = name, style = OrchTextStyles.StatusPlain, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (parent != null) {
                            Text(
                                text = parent,
                                style = MaterialTheme.typography.labelSmall,
                                color = scheme.onSurfaceVariant,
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
    val scheme = MaterialTheme.colorScheme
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
                            .clip(MaterialTheme.shapes.large)
                            .background(scheme.surfaceContainerHighest)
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
                            size = 24.dp,
                            iconSize = 14.dp,
                            containerColor = scheme.inverseSurface,
                            contentColor = scheme.inverseOnSurface,
                            enforceMinTouchTarget = false,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .offset(x = (-4).dp, y = 4.dp)
                        )
                    }
                } else {
                    Surface(
                        shape = CircleShape,
                        color = scheme.surfaceContainerHigh,
                        contentColor = scheme.onSurface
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
                                contentColor = scheme.onSurfaceVariant,
                                enforceMinTouchTarget = false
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
    levelsFlow: StateFlow<List<Float>>,
    active: Boolean,
    modifier: Modifier = Modifier
) {
    val levels by levelsFlow.collectAsStateWithLifecycle()
    val scheme = MaterialTheme.colorScheme
    val barColor = if (active) scheme.primary else scheme.outline
    Canvas(
        modifier = modifier
            .height(32.dp)
            .semantics { contentDescription = if (active) "Listening" else "Starting microphone" }
    ) {
        val count = levels.size
        if (count == 0) return@Canvas
        val barWidth = 3.dp.toPx()
        val gap = 3.dp.toPx()
        val minHeight = 4.dp.toPx()
        val extraHeight = 24.dp.toPx()
        val radius = CornerRadius(barWidth / 2f, barWidth / 2f)
        val totalWidth = count * barWidth + (count - 1) * gap
        val startX = ((size.width - totalWidth) / 2f).coerceAtLeast(0f)
        for (i in 0 until count) {
            val h = (minHeight + extraHeight * (if (active) levels[i] else 0f)).coerceAtMost(size.height)
            val x = startX + i * (barWidth + gap)
            val y = (size.height - h) / 2f
            drawRoundRect(
                color = barColor,
                topLeft = Offset(x, y),
                size = Size(barWidth, h),
                cornerRadius = radius
            )
        }
    }
}
