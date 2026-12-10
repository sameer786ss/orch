package com.orch.app.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

@Serializable
data class ApiErrorEnvelope(
    val error: JsonElement? = null,
    val message: String? = null,
    val code: String? = null
)

@Serializable
data class TerminalResizeMessage(
    val type: String = "resize",
    val cols: Int,
    val rows: Int
)

sealed class SessionPatch {
    data class SessionReset(
        val sessionId: String,
        val messages: List<ChatMessageView>,
        val hasMore: Boolean,
        val earliestSeq: Long?,
        val lastSeq: Long,
        val activeTurn: ActiveTurnView?,
        val usage: TurnUsage?
    ) : SessionPatch()

    data class HistoryPrepended(
        val messages: List<ChatMessageView>,
        val hasMore: Boolean,
        val earliestSeq: Long?
    ) : SessionPatch()

    data class OptimisticUserSet(
        val message: ChatMessageView?
    ) : SessionPatch()

    data class ActiveTurnUpdated(
        val turn: ActiveTurnView
    ) : SessionPatch()

    data class TurnCommitted(
        val runId: String?,
        val messages: List<ChatMessageView>,
        val lastSeq: Long,
        val usage: TurnUsage?,
        val stillStreaming: Boolean
    ) : SessionPatch()

    data class FileInvalidated(
        val path: String
    ) : SessionPatch()

    data class SessionError(
        val message: String
    ) : SessionPatch()
}

data class ApplyOutcome(
    val patches: List<SessionPatch>,
    val needsResync: Boolean
)
