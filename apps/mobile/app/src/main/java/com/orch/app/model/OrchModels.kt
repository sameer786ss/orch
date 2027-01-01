@file:OptIn(ExperimentalSerializationApi::class)

package com.orch.app.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull

sealed class ClientException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    class Api(val status: Int, val code: String?, val detail: String) : ClientException(detail)
    class Network(val detail: String, cause: Throwable? = null) : ClientException(detail, cause)
    class Unauthorized(val detail: String) : ClientException(detail)
    class InvalidInput(val detail: String) : ClientException(detail)
    class Serialization(val detail: String, cause: Throwable? = null) : ClientException(detail, cause)
    class Cancelled : ClientException("Cancelled")
}

@Serializable
data class OkResponseDto(
    val ok: Boolean = true,
)

@Serializable
enum class ThinkingLevel {
    @SerialName("low") LOW,
    @SerialName("medium") MEDIUM,
    @SerialName("high") HIGH,
}

@Serializable
data class AuthUserDto(
    val id: String,
    val email: String? = null,
    val displayName: String? = null,
    val photoUrl: String? = null,
    val phoneNumber: String? = null,
)

@Serializable
data class AuthExchangeRequest(
    val code: String,
    val codeVerifier: String,
)

@Serializable
data class AuthExchangeResponseDto(
    val customToken: String,
    val user: AuthUserDto,
)

@Serializable
data class ModelModalitiesDto(
    val image: Boolean = false,
    val file: Boolean = false,
)

@Serializable
data class ModelOptionDto(
    val id: String,
    val provider: String,
    val name: String,
    val reasoning: Boolean,
    val modalities: ModelModalitiesDto,
    val structuredOutputs: Boolean,
    val contextWindow: Long,
    val maxTokens: Long,
    val thinkingLevels: List<ThinkingLevel>,
)

@Serializable
data class ClientLimitsDto(
    val maxAttachmentTotalBytes: Long,
    val maxAttachmentFileBytes: Long,
    val maxTextAttachmentBytes: Long,
    val maxAttachmentCount: Long,
    val imageExtensions: List<String>,
    val fileExtensions: List<String>,
    val textExtensions: List<String>,
)

@Serializable
data class BudgetStatusDto(
    val monthStart: String,
    val spentUsd: Double,
    val limitUsd: Double,
    val remainingUsd: Double,
    val exceeded: Boolean,
)

@Serializable
data class WorkspaceRefDto(
    val workspaceUri: String,
    val label: String,
    val repoUrl: String? = null,
    val lastUsedAt: String,
)

@Serializable
data class RegisterWorkspaceRequestDto(
    val label: String,
    val workspaceUri: String? = null,
    val repoUrl: String? = null,
    val initGit: Boolean = false,
)

@Serializable
data class WarmWorkspaceRequest(
    val workspaceUri: String,
)

@Serializable
data class AttachmentInputDto(
    val name: String,
    val mime: String,
    val dataUrl: String,
    val sizeBytes: Long? = null,
)

@Serializable
enum class AttachmentModality {
    @SerialName("text") TEXT,
    @SerialName("image") IMAGE,
    @SerialName("file") FILE,
}

@Serializable
enum class RunStatus {
    @SerialName("running") RUNNING,
    @SerialName("waiting_interaction") WAITING_INTERACTION,
    @SerialName("completed") COMPLETED,
    @SerialName("failed") FAILED,
    @SerialName("cancelled") CANCELLED,
}

@Serializable
enum class ToolIcon {
    @SerialName("file") FILE,
    @SerialName("folder") FOLDER,
    @SerialName("terminal") TERMINAL,
    @SerialName("search") SEARCH,
    @SerialName("globe") GLOBE,
    @SerialName("book") BOOK,
    @SerialName("cpu") CPU,
    @SerialName("tasks") TASKS,
}

@Serializable
data class ToolDisplayDto(
    val label: String,
    val activeLabel: String,
    val icon: ToolIcon,
    val filename: String? = null,
    val fullPath: String? = null,
    val lineRange: String? = null,
    val targetText: String? = null,
    val connector: String? = null,
    val opensArtifact: Boolean = false,
)

@Serializable
data class WorkedThoughtItemDto(
    val id: String,
    val text: String,
    val startedAt: Long,
    val finishedAt: Long? = null,
    val durationMs: Long? = null,
)

@Serializable
enum class WorkedToolCallStatus {
    @SerialName("running") RUNNING,
    @SerialName("waiting_approval") WAITING_APPROVAL,
    @SerialName("completed") COMPLETED,
    @SerialName("error") ERROR,
    @SerialName("denied") DENIED,
}

@Serializable
data class WorkedToolCallItemDto(
    val id: String,
    val toolCallId: String,
    val toolName: String,
    val display: ToolDisplayDto,
    val status: WorkedToolCallStatus,
    val result: String? = null,
)

@Serializable(with = WorkedItemDtoSerializer::class)
sealed interface WorkedItemDto {
    data class Thought(val v1: WorkedThoughtItemDto) : WorkedItemDto
    data class ToolCall(val v1: WorkedToolCallItemDto) : WorkedItemDto
}

@Serializable
enum class CompactionStatus {
    @SerialName("running") RUNNING,
    @SerialName("completed") COMPLETED,
    @SerialName("failed") FAILED,
}

@Serializable
@JsonClassDiscriminator("kind")
sealed interface TimelineBlockBody {
    @Serializable
    @SerialName("user")
    data class User(
        val text: String,
        val attachments: List<AttachmentInputDto> = emptyList(),
    ) : TimelineBlockBody

    @Serializable
    @SerialName("response")
    data class Response(
        val text: String,
    ) : TimelineBlockBody

    @Serializable
    @SerialName("worked")
    data class Worked(
        val items: List<WorkedItemDto> = emptyList(),
    ) : TimelineBlockBody

    @Serializable
    @SerialName("compaction")
    data class Compaction(
        val status: CompactionStatus,
        val tokensBefore: Long,
        val tokensAfter: Long? = null,
        val contextWindow: Long,
        val thresholdPct: Long,
        val summary: String? = null,
    ) : TimelineBlockBody
}

@Serializable(with = TimelineBlockDtoSerializer::class)
data class TimelineBlockDto(
    val id: String,
    val threadId: String,
    val runId: String,
    val seq: Long,
    val startedAt: Long,
    val finishedAt: Long? = null,
    val durationMs: Long? = null,
    val body: TimelineBlockBody,
)

@Serializable
enum class ApprovalDecision {
    @SerialName("allow_once") ALLOW_ONCE,
    @SerialName("always_allow_command") ALWAYS_ALLOW_COMMAND,
    @SerialName("always_allow_workspace") ALWAYS_ALLOW_WORKSPACE,
    @SerialName("deny") DENY,
}

@Serializable
enum class InteractionStatus {
    @SerialName("pending") PENDING,
    @SerialName("resolved") RESOLVED,
    @SerialName("expired") EXPIRED,
}

@Serializable
@JsonClassDiscriminator("kind")
sealed interface InteractionKind {
    @Serializable
    @SerialName("approval")
    data class Approval(
        val toolName: String,
        val command: String,
        val cwd: String,
        val decision: ApprovalDecision? = null,
    ) : InteractionKind

    @Serializable
    @SerialName("question")
    data class Question(
        val question: String,
        val options: List<String> = emptyList(),
        val allowFreeText: Boolean = false,
        val answer: String? = null,
    ) : InteractionKind
}

@Serializable(with = InteractionDtoSerializer::class)
data class InteractionDto(
    val id: String,
    val runId: String,
    val threadId: String,
    val toolCallId: String,
    val status: InteractionStatus,
    val createdAt: String,
    val resolvedAt: String? = null,
    val kind: InteractionKind,
)

@Serializable
data class RespondInteractionRequestDto(
    val decision: ApprovalDecision? = null,
    val answer: String? = null,
    val actionToken: String? = null,
)

@Serializable
data class ToolPolicyDto(
    val id: String,
    val workspaceUri: String,
    val pattern: String,
    val createdAt: String,
)

@Serializable
enum class TaskStepStatus {
    @SerialName("pending") PENDING,
    @SerialName("in_progress") IN_PROGRESS,
    @SerialName("completed") COMPLETED,
    @SerialName("failed") FAILED,
}

@Serializable
data class TaskStepDto(
    val id: String,
    val title: String,
    val status: TaskStepStatus,
)

@Serializable
data class ThreadStatusDto(
    val title: String? = null,
    val steps: List<TaskStepDto> = emptyList(),
)

@Serializable
data class ThreadSummaryDto(
    val id: String,
    val title: String,
    val workspaceUri: String,
    val workspaceLabel: String,
    val modelId: String,
    val thinkingLevel: ThinkingLevel,
    val activeRunId: String? = null,
    val activeRunStatus: RunStatus? = null,
    val taskStatus: ThreadStatusDto? = null,
    val lastPromptTokens: Long,
    val lastCachedTokens: Long = 0L,
    val totalInputTokens: Long = 0L,
    val totalOutputTokens: Long = 0L,
    val totalReasoningTokens: Long = 0L,
    val totalCachedTokens: Long = 0L,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
data class RunInfoDto(
    val id: String,
    val threadId: String,
    val status: RunStatus,
    val startedAt: String,
    val finishedAt: String? = null,
    val errorMessage: String? = null,
)

@Serializable
data class ThreadSnapshotResponseDto(
    val thread: ThreadSummaryDto,
    val activeRun: RunInfoDto? = null,
    val blocks: List<TimelineBlockDto> = emptyList(),
    val pendingInteractions: List<InteractionDto> = emptyList(),
    val snapshotSeq: Long,
)

@Serializable
data class CreateThreadRequestDto(
    val workspaceUri: String? = null,
    val modelId: String? = null,
    val thinkingLevel: ThinkingLevel? = null,
    val title: String? = null,
)

@Serializable
data class UpdateThreadRequestDto(
    val title: String? = null,
    val modelId: String? = null,
    val thinkingLevel: ThinkingLevel? = null,
)

@Serializable
data class SendPromptRequestDto(
    val text: String = "",
    val attachments: List<AttachmentInputDto> = emptyList(),
    val modelId: String? = null,
    val thinkingLevel: ThinkingLevel? = null,
)

@Serializable
data class SteerRunRequestDto(
    val text: String,
    val attachments: List<AttachmentInputDto> = emptyList(),
)

@Serializable
data class StartRunResponseDto(
    val run: RunInfoDto,
    val userBlock: TimelineBlockDto,
)

@Serializable
data class BootstrapResponseDto(
    val user: AuthUserDto,
    val models: List<ModelOptionDto>,
    val limits: ClientLimitsDto,
    val threads: List<ThreadSummaryDto>,
    val workspaces: List<WorkspaceRefDto>,
    val vapidPublicKey: String? = null,
)

@Serializable
enum class PushPlatform {
    @SerialName("android_fcm") ANDROID_FCM,
    @SerialName("web_push") WEB_PUSH,
}

@Serializable
data class PushRegisterRequestDto(
    val platform: PushPlatform,
    val fcmToken: String? = null,
    val deviceLabel: String? = null,
)

@Serializable
enum class ViewerKind {
    @SerialName("text") TEXT,
    @SerialName("markdown") MARKDOWN,
    @SerialName("image") IMAGE,
    @SerialName("pdf") PDF,
    @SerialName("video") VIDEO,
    @SerialName("audio") AUDIO,
    @SerialName("binary") BINARY,
}

@Serializable
@JsonClassDiscriminator("type")
sealed interface TerminalClientFrameDto {
    @Serializable
    @SerialName("resize")
    data class Resize(val cols: Int, val rows: Int) : TerminalClientFrameDto
}

@Serializable
@JsonClassDiscriminator("type")
sealed interface TerminalServerFrameDto {
    @Serializable
    @SerialName("exit")
    data class Exit(val code: Int) : TerminalServerFrameDto

    @Serializable
    @SerialName("error")
    data class Error(val message: String) : TerminalServerFrameDto
}

sealed interface ClientTerminalServerFrame {
    data class Output(val data: ByteArray) : ClientTerminalServerFrame
    data class Exited(val code: Int) : ClientTerminalServerFrame
    data class Error(val message: String) : ClientTerminalServerFrame
}

@Serializable
data class TranscribeTokenResponseDto(
    val token: String,
    val expiresInSecs: Long,
    val maxSessionSecs: Long,
)

@Serializable
data class DirEntryDto(
    val name: String,
    val path: String,
    val isDir: Boolean,
    val sizeBytes: Long? = null,
    val modifiedAt: String? = null,
)

@Serializable
data class FileListResponseDto(
    val workspaceUri: String,
    val entries: List<DirEntryDto> = emptyList(),
    val truncated: Boolean,
)

@Serializable
data class FileContentResponseDto(
    val path: String,
    val mime: String,
    val isBinary: Boolean,
    val viewerKind: ViewerKind,
    val content: String? = null,
    val truncated: Boolean,
    val sizeBytes: Long,
)

@Serializable
data class FileSearchMatchDto(
    val path: String,
    val line: Long? = null,
    val text: String? = null,
)

@Serializable
data class FileSearchResponseDto(
    val matches: List<FileSearchMatchDto> = emptyList(),
    val truncated: Boolean,
)

@Serializable
data class ComposioToolkitDto(
    val slug: String,
    val name: String,
    val description: String,
    val logo: String? = null,
    val categories: List<String> = emptyList(),
    val connected: Boolean,
    val connectionId: String? = null,
)

@Serializable
data class ComposioToolkitsResponseDto(
    val toolkits: List<ComposioToolkitDto> = emptyList(),
)

@Serializable
data class ComposioConnectRequestDto(
    val toolkit: String,
    val callbackUrl: String? = null,
)

@Serializable
data class ComposioConnectResponseDto(
    val redirectUrl: String? = null,
    val connectionId: String,
    val status: String,
)

@Serializable
@JsonClassDiscriminator("type")
sealed interface UserEventPayload {
    @Serializable
    @SerialName("thread_created")
    data class ThreadCreated(val thread: ThreadSummaryDto) : UserEventPayload

    @Serializable
    @SerialName("thread_updated")
    data class ThreadUpdated(val thread: ThreadSummaryDto) : UserEventPayload

    @Serializable
    @SerialName("thread_deleted")
    data class ThreadDeleted(val threadId: String) : UserEventPayload

    @Serializable
    @SerialName("run_started")
    data class RunStarted(val threadId: String, val run: RunInfoDto) : UserEventPayload

    @Serializable
    @SerialName("run_finished")
    data class RunFinished(val threadId: String, val run: RunInfoDto) : UserEventPayload

    @Serializable
    @SerialName("block_started")
    data class BlockStarted(val threadId: String, val block: TimelineBlockDto) : UserEventPayload

    @Serializable
    @SerialName("block_delta")
    data class BlockDelta(
        val threadId: String,
        val runId: String,
        val blockId: String,
        val delta: String,
    ) : UserEventPayload

    @Serializable
    @SerialName("block_finished")
    data class BlockFinished(val threadId: String, val block: TimelineBlockDto) : UserEventPayload

    @Serializable
    @SerialName("worked_item_started")
    data class WorkedItemStarted(
        val threadId: String,
        val runId: String,
        val blockId: String,
        val item: WorkedItemDto,
    ) : UserEventPayload

    @Serializable
    @SerialName("worked_item_delta")
    data class WorkedItemDelta(
        val threadId: String,
        val runId: String,
        val blockId: String,
        val itemId: String,
        val delta: String,
    ) : UserEventPayload

    @Serializable
    @SerialName("worked_item_finished")
    data class WorkedItemFinished(
        val threadId: String,
        val runId: String,
        val blockId: String,
        val item: WorkedItemDto,
    ) : UserEventPayload

    @Serializable
    @SerialName("interaction_required")
    data class InteractionRequired(
        val threadId: String,
        val interaction: InteractionDto,
    ) : UserEventPayload

    @Serializable
    @SerialName("interaction_resolved")
    data class InteractionResolved(
        val threadId: String,
        val interaction: InteractionDto,
    ) : UserEventPayload

    @Serializable
    @SerialName("usage_updated")
    data class UsageUpdated(
        val threadId: String,
        val promptTokens: Long,
        val cachedTokens: Long = 0L,
        val totalInputTokens: Long = 0L,
        val totalOutputTokens: Long = 0L,
        val totalReasoningTokens: Long = 0L,
        val totalCachedTokens: Long = 0L,
        val contextWindow: Long,
    ) : UserEventPayload

    @Serializable
    @SerialName("compaction_started")
    data class CompactionStarted(val threadId: String, val block: TimelineBlockDto) : UserEventPayload

    @Serializable
    @SerialName("compaction_finished")
    data class CompactionFinished(val threadId: String, val block: TimelineBlockDto) : UserEventPayload

    @Serializable
    @SerialName("status_updated")
    data class StatusUpdated(
        val threadId: String,
        val status: ThreadStatusDto? = null,
    ) : UserEventPayload

    @Serializable
    @SerialName("budget_updated")
    data class BudgetUpdated(val budget: BudgetStatusDto) : UserEventPayload

    @Serializable
    @SerialName("workspace_files_changed")
    data class WorkspaceFilesChanged(
        val workspaceUri: String,
        val paths: List<String> = emptyList(),
        val fullRescan: Boolean = false,
    ) : UserEventPayload

    @Serializable
    @SerialName("workspace_deleted")
    data class WorkspaceDeleted(val workspaceUri: String) : UserEventPayload

    @Serializable
    @SerialName("resync_required")
    data object ResyncRequired : UserEventPayload

    @Serializable
    @SerialName("heartbeat")
    data object Heartbeat : UserEventPayload
}

@Serializable(with = UserEventDtoSerializer::class)
data class UserEventDto(
    val seq: Long,
    val payload: UserEventPayload,
)

data class ClientApprovalOption(
    val decision: ApprovalDecision,
    val label: String,
    val icon: String,
)

data class ClientAttachmentCandidate(
    val id: String,
    val name: String,
    val path: String,
    val mime: String,
    val sizeBytes: Long,
)

data class ClientAttachmentValidation(
    val acceptedIds: List<String>,
    val rejectedIds: List<String>,
    val errorMessage: String?,
)

data class ClientPkcePair(
    val verifier: String,
    val challenge: String,
    val state: String,
)

data class AuthCallbackParams(
    val code: String,
    val state: String,
)

data class ClientConstants(
    val orchVersion: String,
    val compactionThresholdPct: Long,
    val attachmentLimits: ClientLimitsDto,
    val terminalMinCols: Int,
    val terminalMaxCols: Int,
    val terminalMinRows: Int,
    val terminalMaxRows: Int,
    val cloudWorkspaceRoot: String,
    val cloudDefaultWorkspace: String,
    val localDefaultWorkspace: String,
    val cloudWorkspacePrefix: String,
    val defaultWorkspaceLabel: String,
    val defaultThreadTitle: String,
    val defaultCloudApiUrl: String,
    val defaultWebAppUrl: String,
    val defaultAppUrl: String,
    val defaultModelId: String,
    val defaultThinkingLevel: ThinkingLevel,
    val imageViewerExtensions: List<String>,
    val videoExtensions: List<String>,
    val audioExtensions: List<String>,
    val markdownExtensions: List<String>,
    val pdfExtensions: List<String>,
    val binaryExtensions: List<String>,
    val textExtensions: List<String>,
    val codeMimeTypes: Map<String, String>,
    val modelCatalog: List<ModelOptionDto>,
)

object WorkedItemDtoSerializer : KSerializer<WorkedItemDto> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("WorkedItemDto")

    override fun deserialize(decoder: Decoder): WorkedItemDto {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("WorkedItemDto requires JSON")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        return when (val type = obj["type"]?.jsonPrimitive?.content) {
            "thought" -> WorkedItemDto.Thought(
                jsonDecoder.json.decodeFromJsonElement(WorkedThoughtItemDto.serializer(), obj)
            )
            "tool_call" -> WorkedItemDto.ToolCall(
                jsonDecoder.json.decodeFromJsonElement(WorkedToolCallItemDto.serializer(), obj)
            )
            else -> throw SerializationException("Unknown WorkedItem type: $type")
        }
    }

    override fun serialize(encoder: Encoder, value: WorkedItemDto) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("WorkedItemDto requires JSON")
        val (type, body) = when (value) {
            is WorkedItemDto.Thought -> "thought" to jsonEncoder.json.encodeToJsonElement(
                WorkedThoughtItemDto.serializer(),
                value.v1,
            ).jsonObject
            is WorkedItemDto.ToolCall -> "tool_call" to jsonEncoder.json.encodeToJsonElement(
                WorkedToolCallItemDto.serializer(),
                value.v1,
            ).jsonObject
        }
        val merged = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>(body.size + 1)
        merged["type"] = JsonPrimitive(type)
        merged.putAll(body)
        jsonEncoder.encodeJsonElement(JsonObject(merged))
    }
}

object TimelineBlockDtoSerializer : KSerializer<TimelineBlockDto> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("TimelineBlockDto")

    override fun deserialize(decoder: Decoder): TimelineBlockDto {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("TimelineBlockDto requires JSON")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val body = jsonDecoder.json.decodeFromJsonElement(TimelineBlockBody.serializer(), obj)
        return TimelineBlockDto(
            id = obj.requireString("id"),
            threadId = obj.requireString("threadId"),
            runId = obj.requireString("runId"),
            seq = obj["seq"]?.jsonPrimitive?.long ?: 0L,
            startedAt = obj["startedAt"]?.jsonPrimitive?.long ?: 0L,
            finishedAt = obj["finishedAt"]?.jsonPrimitive?.longOrNull,
            durationMs = obj["durationMs"]?.jsonPrimitive?.longOrNull,
            body = body,
        )
    }

    override fun serialize(encoder: Encoder, value: TimelineBlockDto) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("TimelineBlockDto requires JSON")
        val bodyObj = jsonEncoder.json.encodeToJsonElement(TimelineBlockBody.serializer(), value.body).jsonObject
        val merged = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>(bodyObj.size + 7)
        merged["id"] = JsonPrimitive(value.id)
        merged["threadId"] = JsonPrimitive(value.threadId)
        merged["runId"] = JsonPrimitive(value.runId)
        merged["seq"] = JsonPrimitive(value.seq)
        merged["startedAt"] = JsonPrimitive(value.startedAt)
        value.finishedAt?.let { merged["finishedAt"] = JsonPrimitive(it) }
        value.durationMs?.let { merged["durationMs"] = JsonPrimitive(it) }
        merged.putAll(bodyObj)
        jsonEncoder.encodeJsonElement(JsonObject(merged))
    }
}

object InteractionDtoSerializer : KSerializer<InteractionDto> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("InteractionDto")

    override fun deserialize(decoder: Decoder): InteractionDto {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("InteractionDto requires JSON")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val kind = jsonDecoder.json.decodeFromJsonElement(InteractionKind.serializer(), obj)
        return InteractionDto(
            id = obj.requireString("id"),
            runId = obj.requireString("runId"),
            threadId = obj.requireString("threadId"),
            toolCallId = obj.requireString("toolCallId"),
            status = jsonDecoder.json.decodeFromJsonElement(
                InteractionStatus.serializer(),
                obj["status"] ?: throw SerializationException("Missing status"),
            ),
            createdAt = obj.requireString("createdAt"),
            resolvedAt = obj.optionalString("resolvedAt"),
            kind = kind,
        )
    }

    override fun serialize(encoder: Encoder, value: InteractionDto) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("InteractionDto requires JSON")
        val kindObj = jsonEncoder.json.encodeToJsonElement(InteractionKind.serializer(), value.kind).jsonObject
        val merged = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>(kindObj.size + 7)
        merged["id"] = JsonPrimitive(value.id)
        merged["runId"] = JsonPrimitive(value.runId)
        merged["threadId"] = JsonPrimitive(value.threadId)
        merged["toolCallId"] = JsonPrimitive(value.toolCallId)
        merged["status"] = jsonEncoder.json.encodeToJsonElement(InteractionStatus.serializer(), value.status)
        merged["createdAt"] = JsonPrimitive(value.createdAt)
        value.resolvedAt?.let { merged["resolvedAt"] = JsonPrimitive(it) }
        merged.putAll(kindObj)
        jsonEncoder.encodeJsonElement(JsonObject(merged))
    }
}

object UserEventDtoSerializer : KSerializer<UserEventDto> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("UserEventDto")

    override fun deserialize(decoder: Decoder): UserEventDto {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("UserEventDto requires JSON")
        val obj = jsonDecoder.decodeJsonElement().jsonObject
        val payload = jsonDecoder.json.decodeFromJsonElement(UserEventPayload.serializer(), obj)
        return UserEventDto(
            seq = obj["seq"]?.jsonPrimitive?.long ?: 0L,
            payload = payload,
        )
    }

    override fun serialize(encoder: Encoder, value: UserEventDto) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("UserEventDto requires JSON")
        val payloadObj = jsonEncoder.json.encodeToJsonElement(UserEventPayload.serializer(), value.payload).jsonObject
        val merged = LinkedHashMap<String, kotlinx.serialization.json.JsonElement>(payloadObj.size + 1)
        merged["seq"] = JsonPrimitive(value.seq)
        merged.putAll(payloadObj)
        jsonEncoder.encodeJsonElement(JsonObject(merged))
    }
}

private fun JsonObject.requireString(key: String): String =
    this[key]?.jsonPrimitive?.content ?: throw SerializationException("Missing $key")

private fun JsonObject.optionalString(key: String): String? {
    val prim = this[key]?.jsonPrimitive ?: return null
    return if (prim.isString) prim.content else null
}
