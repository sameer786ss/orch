package com.orch.app.protocol

import com.orch.app.data.OrchJson
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

internal fun encodeJsonElement(element: JsonElement): String =
    OrchJson.encodeToString(JsonElement.serializer(), element)

@Serializable
data class ApiErrorDetail(
    val message: String? = null,
    val code: String? = null
)

@Serializable
data class ApiErrorEnvelope(
    val error: ApiErrorDetail? = null,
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
    val provider: String,
    val contextWindow: ULong,
    val maxTokens: ULong,
    val capabilities: List<String> = emptyList(),
    val badge: String? = null,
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
sealed class HistoryUserPart {
    @Serializable
    @SerialName("text")
    data class Text(val text: String) : HistoryUserPart()

    @Serializable
    @SerialName("image")
    data class Image(
        val blobId: String,
        val sha256: String,
        val mimeType: String,
        val sizeBytes: ULong,
        val width: UInt? = null,
        val height: UInt? = null,
        val name: String
    ) : HistoryUserPart()

    @Serializable
    @SerialName("document")
    data class Document(
        val blobId: String,
        val sha256: String,
        val mimeType: String,
        val sizeBytes: ULong,
        val name: String,
        val path: String? = null
    ) : HistoryUserPart()

    @Serializable
    @SerialName("workspaceFile")
    data class WorkspaceFile(
        val path: String,
        val name: String,
        val lineRange: String? = null,
        val isMention: Boolean = false
    ) : HistoryUserPart()

    @Serializable
    @SerialName("note")
    data class Note(val text: String) : HistoryUserPart()
}

@Serializable
sealed class ChatEvent {
    @Serializable
    @SerialName("user")
    data class User(val content: List<HistoryUserPart>) : ChatEvent()

    @Serializable
    @SerialName("workStart")
    data object WorkStart : ChatEvent()

    @Serializable
    @SerialName("workStop")
    data class WorkStop(
        val durationSeconds: ULong,
        val stopped: Boolean = false
    ) : ChatEvent()

    @Serializable
    @SerialName("reasoningStart")
    data object ReasoningStart : ChatEvent()

    @Serializable
    @SerialName("reasoningDelta")
    data class ReasoningDelta(val text: String) : ChatEvent()

    @Serializable
    @SerialName("reasoningStop")
    data class ReasoningStop(
        val durationSeconds: ULong,
        val text: String? = null
    ) : ChatEvent()

    @Serializable
    @SerialName("textDelta")
    data class TextDelta(val text: String) : ChatEvent()

    @Serializable
    @SerialName("textStop")
    data class TextStop(val text: String? = null) : ChatEvent()

    @Serializable
    @SerialName("toolStart")
    data class ToolStart(
        val id: String,
        val name: String,
        val arguments: JsonElement = JsonObject(emptyMap()),
        val display: ToolDisplayInfo
    ) : ChatEvent()

    @Serializable
    @SerialName("toolResult")
    data class ToolResult(
        val callId: String,
        val isError: Boolean,
        val output: String
    ) : ChatEvent()

    @Serializable
    @SerialName("toolCall")
    data class ToolCall(
        val id: String,
        val name: String,
        val arguments: JsonElement = JsonObject(emptyMap()),
        val display: ToolDisplayInfo,
        val output: String? = null,
        val isError: Boolean = false
    ) : ChatEvent()

    @Serializable
    @SerialName("fileWritten")
    data class FileWritten(val path: String) : ChatEvent()

    @Serializable
    @SerialName("usage")
    data class Usage(
        val contextTokens: ULong = 0uL,
        val inputTokens: ULong = 0uL,
        val outputTokens: ULong = 0uL,
        val cachedTokens: ULong = 0uL,
        val reasoningTokens: ULong = 0uL
    ) : ChatEvent() {
        fun toTurnUsage() = TurnUsage(
            contextTokens = contextTokens,
            inputTokens = inputTokens,
            outputTokens = outputTokens,
            cachedTokens = cachedTokens,
            reasoningTokens = reasoningTokens
        )
    }

    @Serializable
    @SerialName("notice")
    data class Notice(val message: String) : ChatEvent()

    @Serializable
    @SerialName("compacted")
    data class Compacted(
        val id: String,
        val originalMessageCount: ULong,
        val ts: Long,
        val contextTokens: ULong
    ) : ChatEvent()

    @Serializable
    @SerialName("cancelled")
    data object Cancelled : ChatEvent()

    @Serializable
    @SerialName("error")
    data class Error(
        val message: String,
        val code: String? = null
    ) : ChatEvent()

    @Serializable
    @SerialName("done")
    data object Done : ChatEvent()
}

@Serializable
data class SessionRecord(
    val seq: Long,
    val event: ChatEvent
)

@Serializable
data class SessionRecordPage(
    val records: List<SessionRecord>,
    val hasMore: Boolean,
    val earliestSeq: Long? = null
)

@Serializable
sealed class LiveTurnItem {
    @Serializable
    @SerialName("work")
    data class Work(
        val active: Boolean,
        val durationSeconds: ULong? = null,
        val stopped: Boolean = false
    ) : LiveTurnItem()

    @Serializable
    @SerialName("reasoning")
    data class Reasoning(
        val text: String,
        val active: Boolean,
        val durationSeconds: ULong? = null
    ) : LiveTurnItem()

    @Serializable
    @SerialName("toolCall")
    data class ToolCall(
        val id: String,
        val name: String,
        val arguments: JsonElement = JsonObject(emptyMap()),
        val display: ToolDisplayInfo,
        val output: String? = null,
        val status: ToolStatus
    ) : LiveTurnItem()

    @Serializable
    @SerialName("text")
    data class Text(
        val text: String,
        val active: Boolean
    ) : LiveTurnItem()

    @Serializable
    @SerialName("compacted")
    data class Compacted(
        val id: String,
        val originalMessageCount: ULong,
        val ts: Long
    ) : LiveTurnItem()
}

@Serializable
data class ActiveTurnSnapshot(
    val runId: String,
    val rev: ULong,
    val baseSeq: Long,
    val items: List<LiveTurnItem> = emptyList(),
    val notice: String? = null,
    val error: String? = null,
    val usage: TurnUsage? = null
)

@Serializable
sealed class SessionStreamEvent {
    @Serializable
    @SerialName("entry")
    data class Entry(val record: SessionRecord) : SessionStreamEvent()

    @Serializable
    @SerialName("liveSnapshot")
    data class LiveSnapshot(val snapshot: ActiveTurnSnapshot) : SessionStreamEvent()

    @Serializable
    @SerialName("delta")
    data class Delta(
        val runId: String,
        val rev: ULong,
        val baseSeq: Long,
        val event: ChatEvent
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("turnCommitted")
    data class TurnCommitted(
        val runId: String,
        val lastSeq: Long
    ) : SessionStreamEvent()

    @Serializable
    @SerialName("done")
    data class Done(
        val lastSeq: Long,
        val running: Boolean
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

sealed class MessageItemView {
    data class Work(
        val id: String,
        val active: Boolean,
        val durationSeconds: ULong?,
        val stopped: Boolean
    ) : MessageItemView()

    data class Reasoning(
        val id: String,
        val text: String,
        val active: Boolean,
        val durationSeconds: ULong?
    ) : MessageItemView()

    data class ToolCall(
        val id: String,
        val name: String,
        val argumentsJson: String,
        val display: ToolDisplayInfo,
        val output: String?,
        val status: ToolStatus
    ) : MessageItemView()

    data class Text(
        val id: String,
        val text: String,
        val active: Boolean
    ) : MessageItemView()

    data class Compacted(
        val id: String,
        val originalMessageCount: ULong,
        val ts: Long
    ) : MessageItemView()
}

data class ChatMessageView(
    val id: String,
    val role: MessageRole,
    val text: String?,
    val items: List<MessageItemView>,
    val attachments: List<AttachmentView>,
    val streaming: Boolean,
    val error: String?,
    val notice: String?
)

data class ActiveTurnView(
    val runId: String,
    val rev: ULong,
    val baseSeq: Long,
    val message: ChatMessageView,
    val usage: TurnUsage?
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
