package com.orch.app.protocol

import com.orch.app.data.OrchJson
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

internal fun encodeJsonElement(element: JsonElement): String =
    OrchJson.encodeToString(JsonElement.serializer(), element)

@Serializable
data class ApiErrorEnvelope(
    val error: JsonElement? = null,
    val message: String? = null,
    val code: String? = null
)

@Serializable
data class AuthExchangeRequest(
    val code: String,
    val codeVerifier: String
)

@Serializable
data class AuthUserDto(
    val id: String,
    val email: String? = null,
    val displayName: String? = null,
    val photoUrl: String? = null
)

@Serializable
data class AuthExchangeResponse(
    val idToken: String,
    val refreshToken: String,
    val user: AuthUserDto
)

@Serializable
data class AuthRefreshRequest(
    val refreshToken: String
)

@Serializable
data class AuthRefreshResponse(
    val idToken: String,
    val refreshToken: String
)

@Serializable
data class ModelInfo(
    val id: String,
    val name: String,
    val contextWindow: ULong,
    val supportsImages: Boolean = true,
    val thinkingEfforts: List<String> = emptyList()
)

@Serializable
data class ClientLimits(
    val maxAttachmentTotalBytes: ULong,
    val maxAttachmentFileBytes: ULong,
    val imageExtensions: List<String> = emptyList(),
    val documentExtensions: List<String> = emptyList()
)

@Serializable
data class BudgetDto(
    val costUsd: Double,
    val limitUsd: Double,
    val remaining: Double,
    val period: String,
    val resetsOn: String,
    val allowed: Boolean
)

@Serializable
data class RedirectUrlResponse(
    val redirectUrl: String
)

@Serializable
data class TranscribeTicketResponse(
    val ticket: String
)

@Serializable
data class TerminalTicketResponse(
    val ticket: String
)

@Serializable
data class CloudProjectDto(
    val id: String,
    val name: String,
    val workspace: String,
    val repoDir: String,
    val repoUrl: String = "",
    val updatedAt: Long
)

@Serializable
data class CreateProjectRequest(
    val name: String,
    val path: String? = null,
    val repoUrl: String? = null
)

@Serializable
data class BootstrapResponse(
    val models: List<ModelInfo>,
    val limits: ClientLimits,
    val budget: BudgetDto,
    val projects: List<CloudProjectDto>
)

@Serializable
data class ConnectorCatalogEntry(
    val id: String,
    val name: String,
    val description: String,
    val category: String,
    val iconUrl: String? = null,
    val toolCount: UInt = 0u
)

@Serializable
data class ConnectorAccountDto(
    val id: String,
    val toolkit: String,
    val status: String = ""
)

@Serializable
data class ConnectorAccountsResponse(
    val accounts: List<ConnectorAccountDto> = emptyList()
)

@Serializable
data class ConnectorConnectRequest(
    val toolkit: String,
    val platform: String? = null
)

@Serializable
data class BlobRef(
    val blobId: String,
    val sha256: String,
    val mimeType: String,
    val sizeBytes: ULong,
    val name: String,
    val width: UInt? = null,
    val height: UInt? = null
)

@Serializable
data class StartTurnRequest(
    val prompt: String,
    val model: String,
    val workspace: String,
    val attachments: List<BlobRef> = emptyList(),
    val thinkingEffort: String = "",
    val platform: String? = null
)

@Serializable
data class StartTurnResponse(
    val runId: String,
    val baseSeq: Long
)

@Serializable
data class SessionSummary(
    val id: String,
    val title: String? = null,
    val workspacePath: String? = null,
    val updatedAt: Long,
    val contextTokens: Long,
    val inputTokens: Long,
    val outputTokens: Long,
    val cachedTokens: Long,
    val reasoningTokens: Long,
    val running: Boolean = false
)

@Serializable
data class SessionPageResponse(
    val items: List<SessionSummary> = emptyList(),
    val nextCursor: String? = null
)

@Serializable
data class CloudFileEntry(
    val path: String,
    val name: String
)

@Serializable
data class CloudFileListResponse(
    val files: List<CloudFileEntry> = emptyList(),
    val truncated: Boolean = false
)

@Serializable
data class CloudTreeEntry(
    val name: String,
    val path: String,
    val isDir: Boolean
)

@Serializable
data class CloudDirListing(
    val entries: List<CloudTreeEntry> = emptyList(),
    val truncated: Boolean = false
)

@Serializable
data class CloudFileContent(
    val path: String,
    val content: String,
    val truncated: Boolean = false
)

@Serializable
data class TerminalResizeMessage(
    val type: String = "resize",
    val cols: Int,
    val rows: Int
)

@Serializable
enum class ToolIcon {
    @SerialName("file") FILE,
    @SerialName("folder") FOLDER,
    @SerialName("terminal") TERMINAL,
    @SerialName("search") SEARCH,
    @SerialName("globe") GLOBE,
    @SerialName("book") BOOK,
    @SerialName("cpu") CPU,
    @SerialName("zapOff") ZAP_OFF,
}

@Serializable
enum class ToolStatus {
    @SerialName("running") RUNNING,
    @SerialName("done") DONE,
    @SerialName("error") ERROR,
}

@Serializable
enum class MessageRole {
    @SerialName("user") USER,
    @SerialName("assistant") ASSISTANT,
}

@Serializable
data class ToolDisplayInfo(
    val label: String,
    val activeLabel: String,
    val filename: String? = null,
    val fullPath: String? = null,
    val lineRange: String? = null,
    val addedLines: UInt? = null,
    val removedLines: UInt? = null,
    val targetText: String? = null,
    val icon: ToolIcon = ToolIcon.FILE,
    val opensArtifact: Boolean = false,
    val connector: String? = null
)

@Serializable
data class TurnUsage(
    val contextTokens: ULong,
    val inputTokens: ULong,
    val outputTokens: ULong,
    val cachedTokens: ULong,
    val reasoningTokens: ULong
)

@Serializable
data class SessionRecordPage(
    val messages: List<ChatMessageView>,
    val hasMore: Boolean,
    val earliestSeq: Long? = null,
    val lastSeq: Long = 0L
)

@Serializable
sealed class SessionStreamEvent {
    @Serializable
    @SerialName("committed")
    data class Committed(
        val seq: Long,
        val messages: List<ChatMessageView>,
        val usage: TurnUsage? = null
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("activeTurn")
    data class ActiveTurn(val turn: ActiveTurnView) : SessionStreamEvent()

    @Serializable
    @SerialName("append")
    data class Append(
        val runId: String,
        val rev: ULong,
        val baseSeq: Long,
        val itemId: String,
        val isReasoning: Boolean,
        val delta: String
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("fileInvalidated")
    data class FileInvalidated(val path: String) : SessionStreamEvent()

    @Serializable
    @SerialName("turnCommitted")
    data class TurnCommitted(
        val runId: String,
        val lastSeq: Long,
        val messages: List<ChatMessageView>,
        val usage: TurnUsage? = null
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("done")
    data class Done(
        val lastSeq: Long,
        val running: Boolean,
        val error: String? = null
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("heartbeat")
    data object Heartbeat : SessionStreamEvent()
}

@Serializable
sealed class UserEvent {
    @Serializable
    @SerialName("sessionChanged")
    data class SessionChanged(
        val seq: ULong,
        val sessionId: String,
        val workspace: String,
        val running: Boolean,
        val title: String? = null,
        val lastSeq: Long,
        val updatedAt: Long
    ) : UserEvent()

    @Serializable
    @SerialName("sessionDeleted")
    data class SessionDeleted(
        val seq: ULong,
        val sessionId: String,
        val workspace: String
    ) : UserEvent()

    @Serializable
    @SerialName("projectsChanged")
    data class ProjectsChanged(val seq: ULong) : UserEvent()

    @Serializable
    @SerialName("budgetChanged")
    data class BudgetChanged(val seq: ULong) : UserEvent()

    @Serializable
    @SerialName("resyncRequired")
    data class ResyncRequired(val seq: ULong, val reason: String) : UserEvent()

    @Serializable
    @SerialName("heartbeat")
    data object Heartbeat : UserEvent()
}

@Serializable
sealed class DictationEvent {
    @Serializable
    @SerialName("partial")
    data class Partial(val text: String) : DictationEvent()

    @Serializable
    @SerialName("final")
    data class Final(val text: String) : DictationEvent()

    @Serializable
    @SerialName("stopped")
    data object Stopped : DictationEvent()

    @Serializable
    @SerialName("error")
    data class Error(val message: String = "Dictation error") : DictationEvent()
}

@Serializable
data class AttachmentView(
    val name: String,
    val path: String? = null,
    val blobId: String? = null,
    val mimeType: String? = null,
    val sizeBytes: ULong? = null,
    val width: UInt? = null,
    val height: UInt? = null,
    val lineRange: String? = null,
    val isImage: Boolean
)

@Serializable
sealed class MessageItemView {
    @Serializable
    @SerialName("work")
    data class Work(
        val id: String,
        val active: Boolean,
        val durationSeconds: ULong? = null,
        val stopped: Boolean = false
    ) : MessageItemView()

    @Serializable
    @SerialName("reasoning")
    data class Reasoning(
        val id: String,
        val text: String,
        val active: Boolean,
        val durationSeconds: ULong? = null
    ) : MessageItemView()

    @Serializable
    @SerialName("toolCall")
    data class ToolCall(
        val id: String,
        val name: String,
        val display: ToolDisplayInfo,
        val output: String? = null,
        val status: ToolStatus
    ) : MessageItemView()

    @Serializable
    @SerialName("text")
    data class Text(
        val id: String,
        val text: String,
        val active: Boolean
    ) : MessageItemView()

    @Serializable
    @SerialName("compacted")
    data class Compacted(
        val id: String,
        val originalMessageCount: ULong,
        val ts: Long
    ) : MessageItemView()
}

@Serializable
data class ChatMessageView(
    val id: String,
    val role: MessageRole,
    val text: String? = null,
    val items: List<MessageItemView> = emptyList(),
    val attachments: List<AttachmentView> = emptyList(),
    val streaming: Boolean = false,
    val error: String? = null,
    val notice: String? = null
)

@Serializable
data class ActiveTurnView(
    val runId: String,
    val rev: ULong,
    val baseSeq: Long,
    val message: ChatMessageView,
    val usage: TurnUsage? = null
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

    data class ActiveTextAppended(
        val runId: String,
        val rev: ULong,
        val itemId: String,
        val isReasoning: Boolean,
        val delta: String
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
