@file:OptIn(ExperimentalSerializationApi::class)

package com.orch.app.protocol

import com.orch.app.protocol.model.AgentMode
import com.orch.app.protocol.model.BudgetStatus
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

sealed class DictationEvent {
    data class Partial(val text: String) : DictationEvent()
    data class Final(val text: String) : DictationEvent()
    data object Stopped : DictationEvent()
    data class Error(val message: String) : DictationEvent()
}

@Serializable
@JsonClassDiscriminator("type")
sealed class TerminalClientFrame {
    abstract val cols: Long
    abstract val rows: Long

    @Serializable
    @SerialName("resize")
    data class Resize(
        override val cols: Long,
        override val rows: Long,
    ) : TerminalClientFrame()
}

@Serializable
@JsonClassDiscriminator("type")
sealed class TerminalServerFrame {
    @Serializable
    @SerialName("exit")
    data class Exit(val code: Long) : TerminalServerFrame()

    @Serializable
    @SerialName("error")
    data class Error(val message: String) : TerminalServerFrame()
}

@Serializable
@JsonClassDiscriminator("type")
sealed class UserEvent {
    abstract val seq: Long

    @Serializable
    @SerialName("budget_updated")
    data class BudgetUpdated(
        override val seq: Long,
        val budget: BudgetStatus,
    ) : UserEvent()

    @Serializable
    @SerialName("workspace_files_changed")
    data class WorkspaceFilesChanged(
        override val seq: Long,
        val workspaceUri: String,
        val paths: List<String> = emptyList(),
    ) : UserEvent()

    @Serializable
    @SerialName("resync_required")
    data class ResyncRequired(override val seq: Long) : UserEvent()

    @Serializable
    @SerialName("heartbeat")
    data class Heartbeat(override val seq: Long) : UserEvent()
}

@Serializable
data class ThreadInfo(
    val id: String,
    val title: String? = null,
    val tags: Map<String, String> = emptyMap(),
    val updatedAt: String? = null,
    val state: String? = null,
) {
    val workspaceUri: String
        get() = tags["workspaceUri"] ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE

    val isActive: Boolean
        get() = state == "active"
}

@Serializable
data class MastraFilePayload(
    val data: String,
    val mediaType: String,
    val filename: String? = null,
)

@Serializable
data class MastraToolApproval(
    val id: String? = null,
    val approved: Boolean? = null,
    val reason: String? = null,
)

@Serializable
data class MastraToolInvocation(
    val toolCallId: String,
    val toolName: String,
    val state: String,
    val args: JsonObject? = null,
    val result: JsonElement? = null,
    val isError: Boolean? = null,
    val errorText: String? = null,
    val approval: MastraToolApproval? = null,
)

@Serializable
data class MastraErrorObject(
    val name: String? = null,
    val message: String? = null,
)

@Serializable
data class MastraMessagePart(
    val type: String,
    val text: String? = null,
    val reasoning: String? = null,
    val data: String? = null,
    val mediaType: String? = null,
    val mimeType: String? = null,
    val filename: String? = null,
    val toolInvocation: MastraToolInvocation? = null,
    val error: MastraErrorObject? = null,
)

@Serializable
data class MastraMessageContent(
    val format: Int = 2,
    val parts: List<MastraMessagePart> = emptyList(),
    val content: String? = null,
    val metadata: JsonObject? = null,
)

@Serializable
data class MastraDBMessage(
    val id: String,
    val role: String,
    val type: String? = null,
    val createdAt: String? = null,
    val threadId: String? = null,
    val resourceId: String? = null,
    val content: MastraMessageContent = MastraMessageContent(),
)

@Serializable
data class MastraMessagesPage(
    val messages: List<MastraDBMessage> = emptyList(),
    val total: Int = 0,
    val page: Int = 0,
    val perPage: Int = 40,
    val hasMore: Boolean = false,
)

@Serializable
data class MastraTaskItem(
    val id: String,
    val content: String,
    val status: String,
    val activeForm: String = "",
)

@Serializable
data class MastraSessionState(
    val running: Boolean? = null,
    val isRunning: Boolean? = null,
    val modeId: AgentMode? = null,
    val modelId: String? = null,
    val thinkingLevel: String? = null,
    val tasks: List<MastraTaskItem> = emptyList(),
)

@Serializable
data class MastraCommandAck(
    val ok: Boolean = false,
    val reason: String? = null,
)

@Serializable
data class MastraThreadsResponse(
    val threads: List<ThreadInfo> = emptyList(),
)

@Serializable
data class MastraThreadResponse(
    val id: String,
    val title: String? = null,
    val resourceId: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
)

@Serializable
data class MastraUpdateEventPayload(
    val type: String,
    val delta: String? = null,
    val index: Int? = null,
    val part: MastraMessagePart? = null,
)

@Serializable
data class MastraTokenUsagePayload(
    val promptTokens: Long = 0L,
    val completionTokens: Long = 0L,
    val cachedInputTokens: Long? = null,
    val input: Long = 0L,
    val output: Long = 0L,
    val cacheRead: Long? = null,
    val cacheWrite: Long? = null,
    val totalTokens: Long? = null,
    val contextTokens: Long? = null,
    val reasoningTokens: Long? = null,
)

enum class ToolIcon {
    FILE,
    FOLDER,
    TERMINAL,
    SEARCH,
    GLOBE,
    BOOK,
    CPU,
    ZAP_OFF,
}

enum class ToolCallStatus {
    RUNNING,
    COMPLETED,
    ERROR,
}

data class ToolDisplayInfo(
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

data class MessageAttachment(
    val name: String,
    val mime: String? = null,
    val isImage: Boolean = false,
    val dataUri: String? = null,
)

sealed class ChatItem {
    abstract val id: String

    data class Work(
        override val id: String,
        val active: Boolean,
        val stopped: Boolean,
        val durationMs: Long? = null,
    ) : ChatItem()

    data class Reasoning(
        override val id: String,
        val text: String,
        val active: Boolean,
        val durationMs: Long? = null,
    ) : ChatItem()

    data class ToolCall(
        override val id: String,
        val name: String,
        val status: ToolCallStatus,
        val display: ToolDisplayInfo,
        val output: String? = null,
        val durationMs: Long? = null,
    ) : ChatItem()

    data class Text(
        override val id: String,
        val text: String,
    ) : ChatItem()
}

data class ChatMessage(
    val id: String,
    val isUser: Boolean,
    val tsMillis: Long,
    val text: String? = null,
    val attachments: List<MessageAttachment> = emptyList(),
    val items: List<ChatItem> = emptyList(),
    val streaming: Boolean = false,
    val notice: String? = null,
    val error: String? = null,
)

data class PendingApprovalItem(
    val toolCallId: String,
    val toolName: String,
    val args: JsonObject? = null,
)

data class PendingSuspensionItem(
    val toolCallId: String,
    val toolName: String,
    val suspendPayload: JsonElement? = null,
)

fun inferToolDisplay(
    toolName: String,
    args: JsonObject?,
): ToolDisplayInfo {
    val rawPath = args?.get("path")?.jsonPrimitive?.contentOrNull
    val relPath = rawPath?.trim()?.replace('\\', '/')?.removePrefix("./")
    val filename = relPath?.trimEnd('/')?.substringAfterLast('/')?.ifBlank { null }
    val offset = args?.get("offset")?.jsonPrimitive?.intOrNull
    val limit = args?.get("limit")?.jsonPrimitive?.intOrNull
    val lineRange = if (offset != null) {
        if (limit != null) "L$offset-${offset + maxOf(limit - 1, 0)}" else "L$offset+"
    } else null

    return when (toolName) {
        "mastra_workspace_read_file", "view" -> ToolDisplayInfo(
            label = "Read",
            activeLabel = "Reading",
            icon = ToolIcon.FILE,
            filename = filename,
            fullPath = relPath,
            lineRange = lineRange,
            opensArtifact = relPath != null,
        )
        "mastra_workspace_edit_file", "mastra_workspace_apply_patch", "mastra_workspace_ast_edit" -> ToolDisplayInfo(
            label = "Edited",
            activeLabel = "Editing",
            icon = ToolIcon.FILE,
            filename = filename,
            fullPath = relPath,
            opensArtifact = relPath != null,
        )
        "mastra_workspace_write_file" -> ToolDisplayInfo(
            label = "Wrote",
            activeLabel = "Writing",
            icon = ToolIcon.FILE,
            filename = filename,
            fullPath = relPath,
            opensArtifact = relPath != null,
        )
        "mastra_workspace_delete" -> ToolDisplayInfo(
            label = "Deleted",
            activeLabel = "Deleting",
            icon = ToolIcon.FILE,
            filename = filename,
            fullPath = relPath,
        )
        "mastra_workspace_execute_command", "mastra_workspace_get_process_output", "mastra_workspace_kill_process" -> ToolDisplayInfo(
            label = when (toolName) {
                "mastra_workspace_kill_process" -> "Stopped process"
                "mastra_workspace_get_process_output" -> "Checked process"
                else -> "Ran command"
            },
            activeLabel = when (toolName) {
                "mastra_workspace_kill_process" -> "Stopping process"
                "mastra_workspace_get_process_output" -> "Checking process"
                else -> "Running"
            },
            icon = ToolIcon.TERMINAL,
            targetText = args?.get("description")?.jsonPrimitive?.contentOrNull
                ?: args?.get("command")?.jsonPrimitive?.contentOrNull?.lineSequence()?.firstOrNull()?.take(100),
        )
        "mastra_workspace_grep" -> ToolDisplayInfo(
            label = "Searched code",
            activeLabel = "Searching code",
            icon = ToolIcon.SEARCH,
            targetText = args?.get("pattern")?.jsonPrimitive?.contentOrNull ?: relPath,
        )
        "mastra_workspace_list_files", "mastra_workspace_file_stat", "mastra_workspace_mkdir" -> ToolDisplayInfo(
            label = if (toolName == "mastra_workspace_mkdir") "Created directory" else "Listed directory",
            activeLabel = if (toolName == "mastra_workspace_mkdir") "Creating directory" else "Listing",
            icon = ToolIcon.FOLDER,
            targetText = args?.get("pattern")?.jsonPrimitive?.contentOrNull ?: relPath,
        )
        "mastra_workspace_search", "mastra_workspace_index" -> ToolDisplayInfo(
            label = "Workspace search",
            activeLabel = "Searching workspace",
            icon = ToolIcon.SEARCH,
            targetText = args?.get("query")?.jsonPrimitive?.contentOrNull ?: relPath,
        )
        "web_search" -> ToolDisplayInfo(
            label = "Web search",
            activeLabel = "Searching web",
            icon = ToolIcon.GLOBE,
            targetText = args?.get("query")?.jsonPrimitive?.contentOrNull,
        )
        "connector_search", "connector_execute" -> {
            val slug = args?.get("slug")?.jsonPrimitive?.contentOrNull
                ?: args?.get("toolkit")?.jsonPrimitive?.contentOrNull
            ToolDisplayInfo(
                label = if (toolName == "connector_search") "Integration lookup" else "Integration action",
                activeLabel = "Calling integration",
                icon = ToolIcon.BOOK,
                connector = slug?.substringBefore('_')?.lowercase(),
                targetText = slug ?: args?.get("query")?.jsonPrimitive?.contentOrNull,
            )
        }
        "subagent" -> ToolDisplayInfo(
            label = "Subagent",
            activeLabel = "Running subagent",
            icon = ToolIcon.CPU,
            targetText = args?.get("agentType")?.jsonPrimitive?.contentOrNull,
        )
        "submit_plan" -> ToolDisplayInfo(
            label = "Submitted plan",
            activeLabel = "Submitting plan",
            icon = ToolIcon.BOOK,
            filename = filename,
            fullPath = relPath,
            opensArtifact = relPath != null,
        )
        "ask_user" -> ToolDisplayInfo(
            label = "Asked user",
            activeLabel = "Waiting for answer",
            icon = ToolIcon.CPU,
            targetText = args?.get("question")?.jsonPrimitive?.contentOrNull?.take(80),
        )
        "task_write", "task_update", "task_complete", "task_check" -> ToolDisplayInfo(
            label = "Updated tasks",
            activeLabel = "Updating tasks",
            icon = ToolIcon.BOOK,
        )
        else -> ToolDisplayInfo(
            label = toolName,
            activeLabel = "Running $toolName",
            icon = ToolIcon.CPU,
            targetText = relPath,
        )
    }
}

fun parseIsoMillis(raw: String?): Long =
    raw?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L

fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.contentOrNull

fun JsonObject.bool(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.booleanOrNull
