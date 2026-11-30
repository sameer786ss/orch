package com.orch.app.chat

import androidx.compose.runtime.Immutable
import com.orch.app.data.ToolDisplay

enum class Role { User, Assistant }

enum class ToolStatus { Running, Done, Error }

@Immutable
sealed interface ChatItem {
    val id: String
}

@Immutable
data class WorkGroupItem(
    override val id: String,
    val items: List<ChatItem> = emptyList(),
    val durationSeconds: Long? = null,
    val stopped: Boolean = false,
    val active: Boolean = false
) : ChatItem

@Immutable
data class TextItem(
    override val id: String,
    val text: String,
    val active: Boolean = false
) : ChatItem

@Immutable
data class ReasoningItem(
    override val id: String,
    val text: String,
    val durationSeconds: Long? = null,
    val active: Boolean = false
) : ChatItem

@Immutable
data class ToolItem(
    override val id: String,
    val callId: String,
    val display: ToolDisplay,
    val output: String?,
    val status: ToolStatus
) : ChatItem

@Immutable
data class CompactionItem(
    override val id: String,
    val originalMessageCount: Int,
    val ts: Long
) : ChatItem

@Immutable
data class UserAttachment(
    val name: String,
    val path: String? = null,
    val blobId: String? = null,
    val mimeType: String? = null,
    val isImage: Boolean = false,
    val previewUri: String? = null
)

@Immutable
data class ChatMessage(
    val id: String,
    val role: Role,
    val text: String = "",
    val attachments: List<UserAttachment> = emptyList(),
    val items: List<ChatItem> = emptyList(),
    val streaming: Boolean = false,
    val statusNote: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false
)

@Immutable
data class ActiveTurn(
    val runId: String,
    val rev: Long,
    val baseSeq: Long,
    val message: ChatMessage,
    val contextTokens: Long? = null
)

sealed interface SessionPatch {
    data class SessionReset(
        val sessionId: String,
        val messages: List<ChatMessage>,
        val hasMore: Boolean,
        val earliestSeq: Long?,
        val lastSeq: Long,
        val activeTurn: ActiveTurn?,
        val contextTokens: Long?
    ) : SessionPatch

    data class HistoryPrepended(
        val messages: List<ChatMessage>,
        val hasMore: Boolean,
        val earliestSeq: Long?
    ) : SessionPatch

    data class OptimisticUserSet(
        val message: ChatMessage?
    ) : SessionPatch

    data class ActiveTurnUpdated(
        val turn: ActiveTurn
    ) : SessionPatch

    data class ActiveTextAppended(
        val runId: String,
        val rev: Long,
        val itemId: String,
        val isReasoning: Boolean,
        val delta: String
    ) : SessionPatch

    data class TurnCommitted(
        val runId: String?,
        val messages: List<ChatMessage>,
        val lastSeq: Long,
        val contextTokens: Long?,
        val stillStreaming: Boolean
    ) : SessionPatch

    data class FileInvalidated(
        val path: String
    ) : SessionPatch

    data class SessionError(
        val message: String
    ) : SessionPatch
}
