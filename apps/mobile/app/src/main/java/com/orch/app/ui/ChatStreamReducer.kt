package com.orch.app.ui

import androidx.compose.runtime.Immutable
import com.orch.app.chat.TimelineSnapshot
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.RunInfo
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.model.ThreadSummary
import java.util.UUID

val ModelOption.defaultThinkingEffort: ThinkingLevel
    get() = thinkingLevels.firstOrNull { it == OrchConstants.DEFAULT_THINKING_LEVEL }
        ?: thinkingLevels.firstOrNull()
        ?: OrchConstants.DEFAULT_THINKING_LEVEL

fun resolveThinkingEffort(model: ModelOption, preferred: ThinkingLevel?): ThinkingLevel {
    if (model.thinkingLevels.isEmpty()) return OrchConstants.DEFAULT_THINKING_LEVEL
    if (preferred != null && preferred in model.thinkingLevels) return preferred
    return model.defaultThinkingEffort
}

@Immutable
data class ModelUi(
    val models: List<ModelOption> = emptyList(),
    val selectedModelId: String = "",
    val thinkingEffort: ThinkingLevel = OrchConstants.DEFAULT_THINKING_LEVEL
)

@Immutable
data class ChatUi(
    val conversationKey: String = UUID.randomUUID().toString(),
    val threadId: String? = null,
    val thread: ThreadSummary? = null,
    val activeRun: RunInfo? = null,
    val taskStatus: ThreadStatus? = null,
    val timeline: TimelineSnapshot = TimelineSnapshot.Empty,
    val pendingInteractions: List<Interaction> = emptyList(),
    val appliedSeq: Long = 0L,
    val promptTokens: Long = 0L,
    val contextWindow: Long = 0L,
    val compacting: Boolean = false,
    val workspaceUri: String = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
    val workspaceLabel: String = OrchConstants.DEFAULT_WORKSPACE_LABEL,
    val loading: Boolean = false,
    val loadError: String? = null,
    val sending: Boolean = false,
    val errorMessage: String? = null,
) {
    val loadFailed: Boolean get() = loadError != null

    internal fun controls() = ChatControls(
        conversationKey, threadId, workspaceUri, workspaceName, loading, loadError, sending, canSend,
        streaming, taskStatus, pendingInteractions, promptTokens, contextWindow, compacting, timeline.blocks.isNotEmpty()
    )

    val streaming: Boolean
        get() = activeRun?.status == RunStatus.RUNNING || activeRun?.status == RunStatus.WAITING_INTERACTION

    val canSend: Boolean
        get() = !loading && !loadFailed && !sending

    val workspaceName: String
        get() = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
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
    val taskStatus: ThreadStatus?,
    val pendingInteractions: List<Interaction>,
    val promptTokens: Long,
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
