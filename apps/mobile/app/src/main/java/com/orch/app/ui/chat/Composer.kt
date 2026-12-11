package com.orch.app.ui.chat

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import coil3.compose.AsyncImage
import com.orch.app.protocol.CloudFileEntry
import com.orch.app.protocol.DictationEvent
import com.orch.app.ui.PendingAttachment
import com.orch.app.ui.components.OrchCircleIconButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMonoLabel
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchPulsingDot
import com.orch.app.ui.theme.OrchRunningPulse
import com.orch.app.ui.theme.obsidianGlass
import com.orch.app.voice.VoicePromptRecorder
import dev.chrisbanes.haze.HazeState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private data class MentionToken(
    val startIndex: Int,
    val endIndex: Int,
    val query: String
)

private fun extractActiveMention(text: CharSequence): MentionToken? {
    if (text.isEmpty()) return null
    val str = text.toString()
    val atIdx = str.lastIndexOf('@')
    if (atIdx < 0) return null
    if (atIdx > 0 && !str[atIdx - 1].isWhitespace()) return null
    val query = str.substring(atIdx + 1)
    if (query.any { it.isWhitespace() }) return null
    return MentionToken(startIndex = atIdx, endIndex = str.length, query = query)
}

@Composable
fun Composer(
    hazeState: HazeState,
    placeholder: String,
    streaming: Boolean,
    canSend: Boolean,
    attachments: List<PendingAttachment>,
    modelLabel: String,
    modelIconUrl: String? = null,
    contextRatio: Float,
    onSend: (String) -> Boolean,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onRemoveAttachment: (Uri) -> Unit,
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onSearchFiles: (suspend (String) -> List<CloudFileEntry>)? = null,
    onCapsuleHeightChanged: (Int) -> Unit = {},
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val view = LocalView.current
    val haptics = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val state = rememberTextFieldState()
    val hasText by remember { derivedStateOf { state.text.isNotBlank() } }
    val hasContent = hasText || attachments.isNotEmpty()
    val sendEnabled = canSend && hasContent
    var micActive by remember { mutableStateOf(false) }
    var partialRange by remember { mutableStateOf<IntRange?>(null) }

    val activeMention by remember { derivedStateOf { extractActiveMention(state.text) } }
    var mentionSuggestions by remember { mutableStateOf<List<CloudFileEntry>>(emptyList()) }

    LaunchedEffect(activeMention?.query, onSearchFiles) {
        val token = activeMention
        val searcher = onSearchFiles
        if (token == null || searcher == null) {
            mentionSuggestions = emptyList()
            return@LaunchedEffect
        }
        delay(150)
        mentionSuggestions = runCatching { searcher(token.query) }.getOrDefault(emptyList()).take(6)
    }

    fun dismissKeyboard() {
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
        context.getSystemService(InputMethodManager::class.java)
            ?.hideSoftInputFromWindow(view.windowToken, 0)
    }

    fun applyDictationText(text: String, isFinal: Boolean) {
        val clean = text.trim()
        val prev = partialRange
        if (clean.isEmpty()) {
            if (!isFinal && prev != null) {
                state.edit {
                    if (prev.first >= 0 && prev.last <= length) {
                        replace(prev.first, prev.last, "")
                    }
                }
            }
            partialRange = null
            return
        }
        state.edit {
            val start = if (prev != null && prev.first >= 0 && prev.last <= length) {
                prev.first
            } else {
                length
            }
            val end = if (prev != null && prev.first >= 0 && prev.last <= length) {
                prev.last
            } else {
                length
            }
            val prefix = if (start > 0 && !asCharSequence()[start - 1].isWhitespace()) " " else ""
            val inserted = prefix + clean
            replace(start, end, inserted)
            partialRange = if (isFinal) null else IntRange(start, start + inserted.length)
        }
    }

    val capsuleShape = RoundedCornerShape(OrchDimens.ComposerCapsuleRadius)

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
    ) {
        AnimatedVisibility(
            visible = activeMention != null && mentionSuggestions.isNotEmpty(),
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .obsidianGlass(
                        hazeState = hazeState,
                        shape = RoundedCornerShape(20.dp),
                        tintAlpha = 0.14f,
                        borderTopAlpha = 0.28f
                    )
            ) {
                mentionSuggestions.forEachIndexed { index, entry ->
                    if (index > 0) {
                        HorizontalDivider(color = OrchGlassHighlight.copy(alpha = 0.08f))
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                val token = activeMention ?: return@clickable
                                state.edit {
                                    if (token.startIndex >= 0 && token.endIndex <= length) {
                                        replace(token.startIndex, token.endIndex, "@${entry.path} ")
                                    }
                                }
                                mentionSuggestions = emptyList()
                            }
                            .padding(horizontal = 14.dp, vertical = 10.dp)
                    ) {
                        FileIcon(name = entry.name, size = 16.dp)
                        Text(
                            text = entry.name,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = entry.path,
                            style = OrchMonoLabel,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .onSizeChanged { onCapsuleHeightChanged(it.height) }
                .padding(top = 4.dp, bottom = 10.dp)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .obsidianGlass(
                        hazeState = hazeState,
                        shape = capsuleShape,
                        tintAlpha = if (micActive) 0.16f else 0.12f,
                        borderTopAlpha = if (micActive) 0.36f else 0.28f
                    )
                    .animateContentSize(animationSpec = OrchMotion.GentleSize)
                    .padding(horizontal = 6.dp, vertical = 6.dp)
            ) {
            if (attachments.isNotEmpty()) {
                AttachmentStrip(attachments, onRemoveAttachment)
            }
            BasicTextField(
                state = state,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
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
                                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.85f),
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
                    modifier = Modifier.testTag("composer_attach_button")
                ) {
                    Codicon(
                        glyph = Codicons.Add,
                        contentDescription = "Attach",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 21.dp
                    )
                }
                Box(modifier = Modifier.weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .minimumInteractiveComponentSize()
                            .heightIn(min = OrchDimens.TouchTarget)
                            .clip(CircleShape)
                            .clickable(onClick = onPickModel)
                            .padding(horizontal = 10.dp, vertical = 6.dp)
                            .testTag("composer_model_button")
                    ) {
                        if (modelIconUrl != null) {
                            AsyncImage(
                                model = modelIconUrl,
                                contentDescription = null,
                                contentScale = ContentScale.Fit,
                                modifier = Modifier.size(15.dp)
                            )
                        }
                        Text(
                            text = modelLabel,
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                        Codicon(
                            glyph = Codicons.ChevronDown,
                            contentDescription = "Select model",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            size = 15.dp
                        )
                    }
                }
                if (contextRatio > 0f) {
                    CircularProgressIndicator(
                        progress = { contextRatio },
                        modifier = Modifier
                            .padding(end = 6.dp)
                            .size(16.dp),
                        strokeWidth = 2.dp,
                        color = if (contextRatio > 0.85f) {
                            MaterialTheme.colorScheme.error
                        } else {
                            OrchGlassHighlight.copy(alpha = 0.72f)
                        },
                        trackColor = OrchGlassHighlight.copy(alpha = 0.14f)
                    )
                }
                val showMic = canSend && (micActive || !hasContent)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(end = 2.dp)
                ) {
                    if (streaming && !showMic) {
                        OrchCircleIconButton(
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                onStop()
                            },
                            enabled = true,
                            icon = Codicons.PrimitiveSquare,
                            contentDescription = "Stop",
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = MaterialTheme.colorScheme.onError,
                            modifier = Modifier.testTag("composer_stop_button")
                        )
                    }
                    AnimatedContent(
                        targetState = showMic,
                        transitionSpec = {
                            (fadeIn() + scaleIn(initialScale = 0.82f, animationSpec = OrchMotion.SnappyFloat)) togetherWith
                                (fadeOut() + scaleOut(targetScale = 0.82f))
                        },
                        label = "composerAction"
                    ) { isMic ->
                        if (isMic) {
                            MicButton(
                                onStartDictation = onStartDictation,
                                onPushDictationPcm = onPushDictationPcm,
                                onStopDictation = onStopDictation,
                                onCancelDictation = onCancelDictation,
                                onBusyChange = { micActive = it },
                                onPartial = { text -> applyDictationText(text, isFinal = false) },
                                onFinal = { text -> applyDictationText(text, isFinal = true) },
                                onResetPartial = { partialRange = null }
                            )
                        } else {
                            OrchCircleIconButton(
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    if (onSend(state.text.toString())) {
                                        state.clearText()
                                        dismissKeyboard()
                                    }
                                },
                                enabled = sendEnabled,
                                icon = Codicons.ArrowUp,
                                contentDescription = if (streaming) "Steer" else "Send",
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                                modifier = Modifier.testTag("composer_send_button")
                            )
                        }
                    }
                    if (streaming && showMic) {
                        OrchCircleIconButton(
                            onClick = {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                onStop()
                            },
                            enabled = true,
                            icon = Codicons.PrimitiveSquare,
                            contentDescription = "Stop",
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = MaterialTheme.colorScheme.onError,
                            modifier = Modifier.testTag("composer_stop_button")
                        )
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun AttachmentStrip(attachments: List<PendingAttachment>, onRemove: (Uri) -> Unit) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 8.dp)
    ) {
        attachments.forEach { attachment ->
            if (attachment.isImage) {
                Box(modifier = Modifier.padding(top = 6.dp, end = 6.dp)) {
                    AsyncImage(
                        model = attachment.uri,
                        contentDescription = attachment.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(56.dp)
                            .clip(MaterialTheme.shapes.small)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                            .border(OrchGlass.cardBorder(), MaterialTheme.shapes.small)
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 8.dp, y = (-8).dp)
                            .minimumInteractiveComponentSize()
                            .clickable { onRemove(attachment.uri) }
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                                .border(OrchGlass.specularBorder(topAlpha = 0.24f, bottomAlpha = 0.08f), CircleShape)
                        ) {
                            Codicon(
                                glyph = Codicons.Close,
                                contentDescription = "Remove ${attachment.name}",
                                tint = MaterialTheme.colorScheme.onSurface,
                                size = 14.dp
                            )
                        }
                    }
                }
            } else {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.85f))
                        .border(OrchGlass.cardBorder(), CircleShape)
                        .padding(start = 10.dp, top = 5.dp, bottom = 5.dp, end = 6.dp)
                ) {
                    FileIcon(
                        name = attachment.name,
                        size = 15.dp
                    )
                    Text(
                        text = attachment.name,
                        style = OrchMonoLabel,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 160.dp)
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(26.dp)
                            .clip(CircleShape)
                            .clickable { onRemove(attachment.uri) }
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

@Composable
private fun MicButton(
    onStartDictation: suspend ((DictationEvent) -> Unit) -> Result<Unit>,
    onPushDictationPcm: (ByteArray) -> Unit,
    onStopDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onBusyChange: (Boolean) -> Unit,
    onPartial: (String) -> Unit,
    onFinal: (String) -> Unit,
    onResetPartial: () -> Unit
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val recorder = remember { VoicePromptRecorder() }
    var recording by remember { mutableStateOf(false) }
    var connecting by remember { mutableStateOf(false) }
    var stopping by remember { mutableStateOf(false) }
    var stopDrainJob by remember { mutableStateOf<Job?>(null) }
    var elapsedSeconds by remember { mutableIntStateOf(0) }
    val latestStart by rememberUpdatedState(onStartDictation)
    val latestPush by rememberUpdatedState(onPushDictationPcm)
    val latestStop by rememberUpdatedState(onStopDictation)
    val latestCancel by rememberUpdatedState(onCancelDictation)
    val latestPartial by rememberUpdatedState(onPartial)
    val latestFinal by rememberUpdatedState(onFinal)
    val latestReset by rememberUpdatedState(onResetPartial)

    LaunchedEffect(recording, connecting, stopping) {
        onBusyChange(recording || connecting || stopping)
    }

    DisposableEffect(recorder) {
        onDispose {
            stopDrainJob?.cancel()
            recorder.stop()
            latestCancel()
            latestReset()
            onBusyChange(false)
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (recording || connecting || stopping) {
            stopDrainJob?.cancel()
            stopDrainJob = null
            recorder.stop()
            latestCancel()
            latestReset()
            recording = false
            connecting = false
            stopping = false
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
        recording = false
        stopping = true
        recorder.stop()
        latestStop()
        stopDrainJob?.cancel()
        stopDrainJob = scope.launch {
            delay(1500)
            if (stopping) {
                stopping = false
                latestCancel()
                latestReset()
            }
        }
    }

    fun begin() {
        if (recording || connecting || stopping) return
        connecting = true
        latestReset()
        scope.launch {
            val started = latestStart { ev ->
                scope.launch(Dispatchers.Main.immediate) {
                    when (ev) {
                        is DictationEvent.Partial -> latestPartial(ev.text)
                        is DictationEvent.Final -> latestFinal(ev.text)
                        is DictationEvent.Stopped -> {
                            stopDrainJob?.cancel()
                            stopDrainJob = null
                            recorder.stop()
                            recording = false
                            connecting = false
                            stopping = false
                            latestReset()
                        }
                        is DictationEvent.Error -> {
                            stopDrainJob?.cancel()
                            stopDrainJob = null
                            recorder.stop()
                            recording = false
                            connecting = false
                            stopping = false
                            latestReset()
                            Toast.makeText(context, ev.message, Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
            if (started.isFailure) {
                connecting = false
                Toast.makeText(
                    context,
                    started.exceptionOrNull()?.message ?: "Dictation connection failed.",
                    Toast.LENGTH_SHORT
                ).show()
                return@launch
            }
            val rec = recorder.start(
                onChunk = { bytes -> latestPush(bytes) },
                onLimit = { scope.launch(Dispatchers.Main.immediate) { finish() } }
            )
            connecting = false
            rec.onSuccess { recording = true }
                .onFailure {
                    latestCancel()
                    Toast.makeText(context, it.message ?: "Microphone unavailable", Toast.LENGTH_SHORT).show()
                }
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) begin()
    }

    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (recording) {
            OrchPulsingDot(color = OrchRunningPulse, size = 7.dp)
            Text(
                text = "%d:%02d".format(elapsedSeconds / 60, elapsedSeconds % 60),
                style = OrchMonoLabel,
                color = MaterialTheme.colorScheme.primary
            )
        }
        OrchCircleIconButton(
            onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                when {
                    recording -> finish()
                    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                        PackageManager.PERMISSION_GRANTED -> begin()
                    else -> permission.launch(Manifest.permission.RECORD_AUDIO)
                }
            },
            enabled = !connecting && !stopping,
            loading = connecting || stopping,
            icon = if (recording) Codicons.PrimitiveSquare else Codicons.Mic,
            contentDescription = if (recording) "Stop recording" else "Dictate",
            containerColor = if (recording) {
                OrchRunningPulse.copy(alpha = 0.22f)
            } else {
                MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.86f)
            },
            contentColor = if (recording) {
                OrchRunningPulse
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
            modifier = Modifier.testTag("composer_mic_button")
        )
    }
}
