package com.orch.app.ui

import androidx.compose.runtime.Immutable
import com.orch.app.chat.ChatRow
import com.orch.app.chat.rowsOfTimeline
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.TimelineBlock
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
    val blocks: List<TimelineBlock> = emptyList(),
    val pendingInteractions: List<Interaction> = emptyList(),
    val appliedSeq: Long = 0L,
    val promptTokens: Long = 0L,
    val contextWindow: Long = 0L,
    val compacting: Boolean = false,
    val workspaceUri: String = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
    val workspaceLabel: String = OrchConstants.DEFAULT_WORKSPACE_LABEL,
    val loading: Boolean = false,
    val loadFailed: Boolean = false,
    val sending: Boolean = false,
    val errorMessage: String? = null,
) {
    val streaming: Boolean
        get() = activeRun?.status == RunStatus.RUNNING || activeRun?.status == RunStatus.WAITING_INTERACTION

    val rows: List<ChatRow> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        rowsOfTimeline(blocks, activeRun?.status, errorMessage)
    }

    val canSend: Boolean
        get() = !loading && !loadFailed && !sending

    val workspaceName: String
        get() = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
}
