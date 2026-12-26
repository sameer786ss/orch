package com.orch.app.ui

import androidx.compose.runtime.Immutable
import com.orch.app.chat.TimelineSnapshot
import com.orch.app.data.clientConstants
import uniffi.orch_protocol.InteractionDto
import uniffi.orch_protocol.ModelOptionDto
import uniffi.orch_protocol.RunInfoDto
import uniffi.orch_protocol.RunStatus
import uniffi.orch_protocol.ThinkingLevel
import uniffi.orch_protocol.ThreadStatusDto
import uniffi.orch_protocol.ThreadSummaryDto
import java.util.UUID

val ModelOptionDto.defaultThinkingEffort: ThinkingLevel
    get() = thinkingLevels.firstOrNull { it == clientConstants.defaultThinkingLevel }
        ?: thinkingLevels.firstOrNull()
        ?: clientConstants.defaultThinkingLevel

fun resolveThinkingEffort(model: ModelOptionDto, preferred: ThinkingLevel?): ThinkingLevel {
    if (model.thinkingLevels.isEmpty()) return clientConstants.defaultThinkingLevel
    if (preferred != null && preferred in model.thinkingLevels) return preferred
    return model.defaultThinkingEffort
}

@Immutable
data class ModelUi(
    val models: List<ModelOptionDto> = clientConstants.modelCatalog,
    val selectedModelId: String = clientConstants.modelCatalog.firstOrNull()?.id.orEmpty(),
    val thinkingEffort: ThinkingLevel = clientConstants.defaultThinkingLevel
)

@Immutable
data class ChatUi(
    val conversationKey: String = UUID.randomUUID().toString(),
    val threadId: String? = null,
    val thread: ThreadSummaryDto? = null,
    val activeRun: RunInfoDto? = null,
    val taskStatus: ThreadStatusDto? = null,
    val timeline: TimelineSnapshot = TimelineSnapshot.Empty,
    val pendingInteractions: List<InteractionDto> = emptyList(),
    val appliedSeq: Long = 0L,
    val promptTokens: Long = 0L,
    val cachedTokens: Long = 0L,
    val totalInputTokens: Long = 0L,
    val totalOutputTokens: Long = 0L,
    val totalReasoningTokens: Long = 0L,
    val totalCachedTokens: Long = 0L,
    val contextWindow: Long = 0L,
    val compacting: Boolean = false,
    val workspaceUri: String = clientConstants.cloudDefaultWorkspace,
    val workspaceLabel: String = clientConstants.defaultWorkspaceLabel,
    val loading: Boolean = false,
    val loadError: String? = null,
    val sending: Boolean = false,
    val errorMessage: String? = null,
) {
    val loadFailed: Boolean get() = loadError != null

    internal fun controls() = ChatControls(
        conversationKey, threadId, workspaceUri, workspaceName, loading, loadError, sending, canSend,
        streaming, taskStatus, pendingInteractions, promptTokens, cachedTokens,
        totalInputTokens, totalOutputTokens, totalReasoningTokens, totalCachedTokens,
        contextWindow, compacting, timeline.blocks.isNotEmpty()
    )

    val streaming: Boolean
        get() = activeRun?.status == RunStatus.RUNNING || activeRun?.status == RunStatus.WAITING_INTERACTION

    val canSend: Boolean
        get() = !loading && !loadFailed && !sending

    val workspaceName: String
        get() = workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel }
}

@Immutable
data class ChatControls(
    val conversationKey: String,
    val threadId: String?,
    val workspaceUri: String,
    val workspaceName: String,
    val loading: Boolean,
    val loadError: String?,
    val sending: Boolean,
    val canSend: Boolean,
    val streaming: Boolean,
    val taskStatus: ThreadStatusDto?,
    val pendingInteractions: List<InteractionDto>,
    val promptTokens: Long,
    val cachedTokens: Long,
    val totalInputTokens: Long,
    val totalOutputTokens: Long,
    val totalReasoningTokens: Long,
    val totalCachedTokens: Long,
    val contextWindow: Long,
    val compacting: Boolean,
    val hasBlocks: Boolean
) {
    val loadFailed get() = loadError != null
}

internal const val DICTATION_LEVEL_BARS = 22
internal val EmptyDictationLevels = List(DICTATION_LEVEL_BARS) { 0f }

@Immutable
data class DictationUi(
    val recording: Boolean = false,
    val connecting: Boolean = false,
    val stopping: Boolean = false,
    val elapsedSeconds: Int = 0,
) {
    val listening: Boolean
        get() = recording || connecting || stopping
}

sealed interface DictationCommand {
    data class Partial(val text: String) : DictationCommand
    data class Final(val text: String) : DictationCommand
    data class ClearPartial(val removeText: Boolean) : DictationCommand
}
