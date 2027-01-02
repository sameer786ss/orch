package com.orch.app.ui.chat

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.ButtonShapes
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonShapes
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import coil3.compose.AsyncImage
import com.orch.app.data.runCoreCatching
import com.orch.app.ui.DictationCommand
import com.orch.app.ui.DictationUi
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.IconTone
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.stackPosition
import com.orch.app.ui.components.stackShape
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.ModelLogo
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import com.orch.app.model.ApprovalDecision
import com.orch.app.model.FileSearchMatchDto
import com.orch.app.model.InteractionDto
import com.orch.app.model.ThinkingLevel
import com.orch.app.model.ThreadStatusDto
import android.text.format.DateUtils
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
    val onSearchFiles: suspend (String, String) -> List<FileSearchMatchDto>,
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

fun ThinkingLevel.label(): String = name.lowercase(Locale.ROOT).replaceFirstChar { it.titlecase(Locale.ROOT) }

@Composable
fun Composer(
    conversationKey: String,
    placeholder: String,
    streaming: Boolean,
    workspaceUri: String,
    sending: Boolean,
    canSend: Boolean,
    attachments: List<PendingAttachment>,
    taskStatus: ThreadStatusDto?,
    pendingInteractions: List<InteractionDto>,
    submittingInteractions: Set<String>,
    workspaceName: String,
    modelId: String,
    modelProvider: String,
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
    val sendEnabled = canSend && hasContent
    val expanded = focused || hasContent || dictation.listening || sending
    var partialSpan by remember(conversationKey) { mutableStateOf<DictationSpan?>(null) }
    val activeMention by remember(state) { derivedStateOf { extractActiveMention(state.text, state.selection.end) } }
    val token = activeMention
    var mentionSuggestions by remember(conversationKey, workspaceUri, token, canSend) {
        mutableStateOf<List<FileSearchMatchDto>>(emptyList())
    }
    LaunchedEffect(conversationKey, workspaceUri, token, canSend) {
        if (!canSend || token == null) return@LaunchedEffect
        delay(150)
        runCoreCatching { actions.onSearchFiles(workspaceUri, token.query) }
            .onSuccess { mentionSuggestions = it.distinctBy(FileSearchMatchDto::path).take(6) }
            .onFailure { actions.onNotify("Couldn't search workspace files.") }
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

    val latestDictationAllowed by rememberUpdatedState(canSend)
    val latestActions by rememberUpdatedState(actions)
    val latestConversation by rememberUpdatedState(conversationKey)
    var permissionOwner by rememberSaveable { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val owner = permissionOwner
        permissionOwner = null
        if (owner != conversationKey) return@rememberLauncherForActivityResult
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
                permissionOwner = conversationKey
                permission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    val windowFocused = LocalWindowInfo.current.isWindowFocused
    val lifecycleOwner = LocalLifecycleOwner.current
    val latestCanSend by rememberUpdatedState(canSend)
    val latestWindowFocused by rememberUpdatedState(windowFocused)
    val latestStartDictation by rememberUpdatedState(startDictation)
    LaunchedEffect(requests, lifecycleOwner, state) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            requests.collect { request ->
                snapshotFlow { latestCanSend && latestWindowFocused }.first { it }
                when (request) {
                    ComposerRequest.Dictate -> latestStartDictation()
                    ComposerRequest.Focus, is ComposerRequest.Insert -> {
                        focusRequester.requestFocus()
                        if (request is ComposerRequest.Insert) {
                            state.edit {
                                val at = selection.end.coerceIn(0, length)
                                val prefix = if (at > 0 && !asCharSequence()[at - 1].isWhitespace()) " " else ""
                                val inserted = prefix + request.text
                                replace(at, at, inserted)
                                selection = TextRange(at + inserted.length)
                            }
                        }
                        keyboardController?.show()
                    }
                }
            }
        }
    }

    val submit: () -> Unit = {
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        val promptText = state.text.toString()
        scope.launch {
            if (actions.onSend(promptText) && latestConversation == conversationKey) {
                if (state.text.toString() == promptText) state.clearText()
                partialSpan = null
                mentionSuggestions = emptyList()
                focusManager.clearFocus(force = true)
                keyboardController?.hide()
            }
        }
    }

    val addButton: @Composable () -> Unit = {
        OrchIconButton(
            glyph = Symbols.Add,
            contentDescription = stringResource(R.string.add_to_run),
            onClick = actions.onAttach,
            enabled = canSend,
            tone = if (expanded) IconTone.Tonal else IconTone.Standard
        )
    }
    val micButton: @Composable () -> Unit = {
        OrchIconButton(
            glyph = Symbols.Mic,
            contentDescription = stringResource(R.string.dictate),
            onClick = startDictation,
            enabled = canSend,
            tone = IconTone.Standard
        )
    }
    val stopButton: @Composable () -> Unit = {
        if (streaming) {
            OrchIconButton(
                glyph = Symbols.Stop,
                contentDescription = stringResource(R.string.stop),
                onClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    actions.onStop()
                },
                tone = IconTone.Inverse,
                filled = true
            )
        }
    }
    val showMentions = canSend && activeMention != null && mentionSuggestions.isNotEmpty()
    val hasTask = taskStatus != null && taskStatus.steps.isNotEmpty()
    val segmentCount = (if (showMentions) 1 else 0) + (if (hasTask) 1 else 0) + pendingInteractions.size + 1
    val firstInteraction = segmentCount - pendingInteractions.size - 1

    BoxWithConstraints(modifier.fillMaxWidth()) {
        val editorLimit = (maxHeight * 0.32f).coerceAtLeast(48.dp)
        Column(
            verticalArrangement = Arrangement.spacedBy(3.dp),
            modifier = Modifier
                .heightIn(max = maxHeight * 0.82f)
                .padding(start = OrchDimens.DockGutter, end = OrchDimens.DockGutter, bottom = 6.dp)
        ) {
            if (segmentCount > 1 || attachments.isNotEmpty()) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(3.dp),
                    modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())
                ) {
                    if (showMentions) {
                        MentionSegment(
                            suggestions = mentionSuggestions,
                            shape = stackShape(stackPosition(0, segmentCount)),
                            onPick = { entry ->
                                if (token != null && token == activeMention && entry in mentionSuggestions) {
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
                            shape = stackShape(stackPosition(firstInteraction - 1, segmentCount)),
                            resetKey = conversationKey
                        )
                    }
                    pendingInteractions.forEachIndexed { index, interaction ->
                        key(interaction.id) {
                            InteractionSegment(
                                interaction = interaction,
                                submitting = interaction.id in submittingInteractions,
                                workspaceName = workspaceName,
                                shape = stackShape(stackPosition(firstInteraction + index, segmentCount)),
                                onApprove = actions.onApproveTool,
                                onRespond = actions.onRespondQuestion
                            )
                        }
                    }
                    if (attachments.isNotEmpty()) {
                        AttachmentStrip(attachments, enabled = canSend, onRemove = actions.onRemoveAttachment)
                    }
                }
            }
            Surface(
                shape = stackShape(stackPosition(segmentCount - 1, segmentCount)),
                color = scheme.surfaceContainer,
                contentColor = scheme.onSurface,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = if (expanded) {
                        Modifier.padding(8.dp)
                    } else {
                        Modifier.padding(horizontal = 8.dp)
                    }
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = if (expanded) 42.dp else 56.dp)
                    ) {
                        if (!expanded) {
                            addButton()
                        }
                        BasicTextField(
                            state = state,
                            enabled = canSend,
                            interactionSource = interactionSource,
                            textStyle = MaterialTheme.typography.bodyLarge.copy(
                                color = if (canSend) scheme.onSurface else scheme.onSurfaceVariant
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
                                            color = scheme.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    inner()
                                }
                            },
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(max = editorLimit)
                                .focusRequester(focusRequester)
                        )
                        if (!expanded) {
                            micButton()
                            stopButton()
                        }
                    }
                    if (expanded) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                        ) {
                            if (dictation.listening) {
                                OrchIconButton(
                                    glyph = Symbols.Close,
                                    contentDescription = "Cancel dictation",
                                    onClick = actions.onCancelDictation,
                                    tone = IconTone.Tonal,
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
                                        text = DateUtils.formatElapsedTime(dictation.elapsedSeconds.toLong()),
                                        style = OrchTextStyles.CodeTabular,
                                        color = scheme.onPrimaryContainer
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
                                        tone = IconTone.Primary,
                                    )
                                }
                            } else {
                                addButton()
                                if (modelLabel.isNotBlank()) {
                                    ModelGroup(
                                        modelId = modelId,
                                        modelProvider = modelProvider,
                                        modelLabel = modelLabel,
                                        effort = effort,
                                        effortOptions = effortOptions,
                                        enabled = canSend,
                                        onPickModel = actions.onPickModel,
                                        onSelectEffort = actions.onSelectEffort,
                                        modifier = Modifier.weight(1f)
                                    )
                                } else {
                                    Spacer(Modifier.weight(1f))
                                }
                                if (!hasContent && !sending) {
                                    micButton()
                                } else {
                                    OrchIconButton(
                                        glyph = Symbols.ArrowUpward,
                                        contentDescription = when {
                                            sending -> stringResource(R.string.sending)
                                            streaming -> stringResource(R.string.steer)
                                            else -> stringResource(R.string.send)
                                        },
                                        loading = sending,
                                        onClick = submit,
                                        enabled = sendEnabled,
                                        tone = IconTone.Primary,
                                    )
                                }
                                stopButton()
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ModelGroup(
    modelId: String,
    modelProvider: String,
    modelLabel: String,
    effort: ThinkingLevel?,
    effortOptions: List<ThinkingLevel>,
    enabled: Boolean,
    onPickModel: () -> Unit,
    onSelectEffort: (ThinkingLevel) -> Unit,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    var menuOpen by remember { mutableStateOf(false) }
    val showEffort = effort != null && effortOptions.size > 1
    Row(
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        modifier = modifier
    ) {
        FilledTonalButton(
            onClick = onPickModel,
            enabled = enabled,
            shapes = if (showEffort) ButtonGroupDefaults.connectedLeadingButtonShapes().asButtonShapes() else ButtonDefaults.shapes(),
            contentPadding = PaddingValues(horizontal = 12.dp),
            modifier = Modifier.weight(1f, fill = false)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                ModelLogo(
                    modelId = modelId,
                    provider = modelProvider,
                    size = 16.dp
                )
                Text(
                    text = modelLabel,
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (showEffort) {
            Box {
                FilledTonalButton(
                    onClick = { menuOpen = true },
                    enabled = enabled,
                    shapes = ButtonGroupDefaults.connectedTrailingButtonShapes().asButtonShapes(),
                    contentPadding = PaddingValues(horizontal = 12.dp)
                ) {
                    Text(text = effort.label(), style = MaterialTheme.typography.labelMedium, maxLines = 1)
                }
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                ) {
                    effortOptions.forEach { option ->
                        DropdownMenuItem(
                            modifier = Modifier.semantics { selected = option == effort },
                            text = { Text(text = option.label(), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface) },
                            onClick = {
                                menuOpen = false
                                onSelectEffort(option)
                            },
                            trailingIcon = if (option == effort) {
                                { Symbol(Symbols.Check, contentDescription = stringResource(R.string.selected), size = 18.dp, tint = scheme.primary) }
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

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private fun ToggleButtonShapes.asButtonShapes() = ButtonShapes(shape = shape, pressedShape = pressedShape)

@Composable
private fun MentionSegment(
    suggestions: List<FileSearchMatchDto>,
    shape: Shape,
    onPick: (FileSearchMatchDto) -> Unit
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
                            tone = IconTone.Inverse,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                        )
                    }
                } else {
                    InputChip(
                        selected = true,
                        enabled = enabled,
                        onClick = { onRemove(attachment.uri) },
                        leadingIcon = { FileIcon(name = attachment.name, size = 16.dp) },
                        trailingIcon = { Symbol(Symbols.Close, contentDescription = "Remove", size = 18.dp) },
                        label = {
                            Text(
                                text = attachment.name,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.widthIn(max = 160.dp)
                            )
                        }
                    )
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
