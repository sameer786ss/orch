package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.chat.ChatItem
import com.orch.app.chat.ChatMessage
import com.orch.app.chat.CompactionItem
import com.orch.app.chat.ReasoningItem
import com.orch.app.chat.Role
import com.orch.app.chat.TextItem
import com.orch.app.chat.ToolItem
import com.orch.app.chat.ToolStatus
import com.orch.app.chat.UserAttachment
import com.orch.app.chat.WorkGroupItem
import uniffi.orch_client_core.FfiBootstrap
import uniffi.orch_client_core.FfiBudget
import uniffi.orch_client_core.FfiChatMessage
import uniffi.orch_client_core.FfiChatRequest
import uniffi.orch_client_core.FfiClientLimits
import uniffi.orch_client_core.FfiCloudProject
import uniffi.orch_client_core.FfiConnectorAccount
import uniffi.orch_client_core.FfiConnectorCatalogEntry
import uniffi.orch_client_core.FfiDirListing
import uniffi.orch_client_core.FfiFileContent
import uniffi.orch_client_core.FfiFileEntry
import uniffi.orch_client_core.FfiGithubAccount
import uniffi.orch_client_core.FfiGithubRepo
import uniffi.orch_client_core.FfiMessageItem
import uniffi.orch_client_core.FfiMessageRole
import uniffi.orch_client_core.FfiModelInfo
import uniffi.orch_client_core.FfiSessionState
import uniffi.orch_client_core.FfiSessionSummary
import uniffi.orch_client_core.FfiToolDisplay
import uniffi.orch_client_core.FfiToolIcon
import uniffi.orch_client_core.FfiToolStatus
import uniffi.orch_client_core.FfiUploadAttachment
import uniffi.orch_client_core.FfiUserEvent
import uniffi.orch_client_core.OrchCore
import uniffi.orch_client_core.OrchCoreException
import uniffi.orch_client_core.SessionObserver
import uniffi.orch_client_core.TokenProvider
import uniffi.orch_client_core.UserEventObserver

data class SessionViewState(
    val messages: List<ChatMessage>,
    val lastSeq: Long,
    val earliestSeq: Long?,
    val hasMore: Boolean,
    val streaming: Boolean,
    val contextTokens: Long?,
    val lastFileWritten: String?
)

class CoreBridge(baseUrl: String = BuildConfig.ORCH_API_BASE_URL) {
    private val core = OrchCore(
        baseUrl = baseUrl,
        tokenProvider = object : TokenProvider {
            override fun getToken(): String {
                val tok = runCatching { fetchFirebaseIdToken(false) }.getOrNull()
                    ?: runCatching { fetchFirebaseIdToken(true) }.getOrNull()
                if (tok.isNullOrBlank()) {
                    throw OrchCoreException.Api(401u.toUShort(), "unauthenticated", "Authentication required.")
                }
                return tok
            }
        }
    )

    suspend fun bootstrap(): BootstrapData = core.bootstrap().toModel()
    suspend fun budget(): Budget = core.budget().toModel()
    suspend fun transcribe(audio: String, format: String): String = core.transcribe(audio, format)
    suspend fun connectorCatalog(): List<ConnectorDefinition> = core.composioCatalog().map { it.toModel() }
    suspend fun connectorAccounts(): List<ConnectorAccount> = core.composioAccounts().map { it.toModel() }
    suspend fun connectConnector(toolkit: String): String = core.composioConnect(toolkit, "mobile")
    suspend fun disconnectConnector(accountId: String) = core.composioDisconnect(accountId)
    suspend fun githubAccount(): GithubAccount? = core.githubAccount()?.toModel()
    suspend fun githubConnect(): String = core.githubConnect("mobile")
    suspend fun githubDisconnect() = core.githubDisconnect()
    suspend fun githubRepos(query: String): List<GithubRepo> = core.githubRepos(query).map { it.toModel() }
    suspend fun projects(): List<CloudProject> = core.cloudProjects().map { it.toModel() }
    suspend fun openProject(repoUrl: String): CloudProject = core.openCloudProject(repoUrl).toModel()
    suspend fun createProject(name: String, description: String?, isPrivate: Boolean): CloudProject =
        core.createCloudProject(name, description, isPrivate).toModel()
    suspend fun deleteProject(projectId: String) = core.deleteCloudProject(projectId)
    suspend fun sessions(workspace: String? = null): List<SessionSummary> =
        core.cloudSessions(workspace).map { it.toModel() }
    suspend fun deleteSession(sessionId: String) = core.deleteCloudSession(sessionId)
    suspend fun cancelChat(sessionId: String) = core.cancelCloudChat(sessionId)
    suspend fun files(workspace: String, query: String, limit: Int): List<FileEntry> =
        core.cloudFilesList(workspace, query, limit.toUInt()).map { it.toModel() }
    suspend fun fileTree(workspace: String, path: String): DirListing =
        core.cloudFilesTree(workspace, path).toModel()
    suspend fun fileText(workspace: String, path: String): FileContent =
        core.cloudFileText(workspace, path).toModel()
    suspend fun fileBinary(workspace: String, path: String): ByteArray =
        core.cloudFileBinary(workspace, path)

    suspend fun startUserEvents(onEvent: (FfiUserEvent) -> Unit) {
        core.startUserEvents(object : UserEventObserver {
            override fun onEvent(event: FfiUserEvent) = onEvent(event)
        })
    }

    fun stopUserEvents() = core.stopUserEvents()
    fun stopSessionStream() = core.stopSessionStream()
    fun resetSession(): SessionViewState = core.resetSession().toModel()

    suspend fun loadSession(
        sessionId: String,
        limit: Int,
        onState: (SessionViewState) -> Unit,
        onError: (String) -> Unit
    ): SessionViewState = core.loadSession(sessionId, limit.toUInt(), sessionObserver(onState, onError)).toModel()

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionViewState =
        core.loadOlderHistory(sessionId, limit.toUInt()).toModel()

    suspend fun followSession(
        sessionId: String,
        onState: (SessionViewState) -> Unit,
        onError: (String) -> Unit
    ) = core.followSession(sessionId, sessionObserver(onState, onError))

    suspend fun sendChat(
        sessionId: String,
        prompt: String,
        model: String,
        workspace: String,
        attachments: List<Pair<String, String>>,
        activeConnectors: List<String>,
        thinkingEffort: String,
        onState: (SessionViewState) -> Unit,
        onError: (String) -> Unit
    ) = core.sendChat(
        FfiChatRequest(
            sessionId = sessionId,
            prompt = prompt,
            model = model,
            workspace = workspace,
            attachments = attachments.map { (name, b64) -> FfiUploadAttachment(name, b64) },
            activeConnectors = activeConnectors,
            thinkingEffort = thinkingEffort
        ),
        sessionObserver(onState, onError)
    )

    private fun sessionObserver(
        onState: (SessionViewState) -> Unit,
        onError: (String) -> Unit
    ) = object : SessionObserver {
        override fun onState(state: FfiSessionState) = onState(state.toModel())
        override fun onError(message: String) = onError(message)
    }
}

private fun FfiModelInfo.toModel() = ModelInfo(
    id = id,
    name = name,
    provider = provider,
    contextWindow = contextWindow.toLong(),
    maxTokens = maxTokens.toLong(),
    capabilities = capabilities,
    badge = badge,
    thinkingEfforts = thinkingEfforts
)

private fun FfiClientLimits.toModel() = ClientLimits(
    maxAttachmentTotalBytes = maxAttachmentTotalBytes.toLong(),
    maxAttachmentFileBytes = maxAttachmentFileBytes.toLong(),
    imageExtensions = imageExtensions.map { it.lowercase() }.toSet(),
    documentExtensions = documentExtensions.map { it.lowercase() }.toSet()
)

private fun FfiBudget.toModel() = Budget(
    costUsd = costUsd,
    limitUsd = limitUsd,
    remaining = remaining,
    period = period,
    resetsOn = resetsOn,
    allowed = allowed
)

private fun FfiGithubAccount.toModel() = GithubAccount(
    id = id,
    login = login,
    name = name,
    avatarUrl = avatarUrl,
    email = email,
    updatedAt = updatedAt
)

private fun FfiGithubRepo.toModel() = GithubRepo(
    id = id,
    fullName = fullName,
    owner = owner,
    name = name,
    description = description,
    private = isPrivate,
    url = url,
    updatedAt = updatedAt,
    accountLogin = accountLogin
)

private fun FfiCloudProject.toModel() = CloudProject(
    id = id,
    name = name,
    workspace = workspace,
    repoUrl = repoUrl,
    repoDir = repoDir,
    accountLogin = accountLogin,
    isPrivate = isPrivate,
    accountConnected = accountConnected,
    updatedAt = updatedAt
)

private fun FfiConnectorCatalogEntry.toModel() = ConnectorDefinition(
    id = id,
    name = name,
    description = description,
    category = category,
    iconUrl = iconUrl,
    toolCount = toolCount.toInt()
)

private fun FfiConnectorAccount.toModel() = ConnectorAccount(
    id = id,
    toolkit = toolkit,
    status = status
)

private fun FfiBootstrap.toModel() = BootstrapData(
    models = models.map { it.toModel() },
    limits = limits.toModel(),
    budget = budget.toModel(),
    githubAccount = githubAccount?.toModel(),
    projects = projects.map { it.toModel() }
)

private fun FfiSessionSummary.toModel() = SessionSummary(
    id = id,
    title = title,
    workspacePath = workspacePath,
    updatedAt = updatedAt,
    contextTokens = contextTokens,
    inputTokens = inputTokens,
    outputTokens = outputTokens,
    cachedTokens = cachedTokens,
    reasoningTokens = reasoningTokens,
    running = running
)

private fun FfiFileEntry.toModel() = FileEntry(path = path, name = name)
private fun FfiDirListing.toModel() = DirListing(
    entries = entries.map { TreeEntry(it.name, it.path, it.isDir) },
    truncated = truncated
)
private fun FfiFileContent.toModel() = FileContent(path = path, content = content, truncated = truncated)

private fun FfiToolIcon.toModel(): ToolIcon = when (this) {
    FfiToolIcon.FILE -> ToolIcon.File
    FfiToolIcon.FOLDER -> ToolIcon.Folder
    FfiToolIcon.TERMINAL -> ToolIcon.Terminal
    FfiToolIcon.SEARCH -> ToolIcon.Search
    FfiToolIcon.GLOBE -> ToolIcon.Globe
    FfiToolIcon.BOOK -> ToolIcon.Book
    FfiToolIcon.CPU -> ToolIcon.Cpu
    FfiToolIcon.ZAP_OFF -> ToolIcon.ZapOff
}

private fun FfiToolStatus.toModel(): ToolStatus = when (this) {
    FfiToolStatus.RUNNING -> ToolStatus.Running
    FfiToolStatus.DONE -> ToolStatus.Done
    FfiToolStatus.ERROR -> ToolStatus.Error
}

private fun FfiToolDisplay.toModel() = ToolDisplay(
    label = label,
    activeLabel = activeLabel,
    filename = filename,
    fullPath = fullPath,
    lineRange = lineRange,
    addedLines = addedLines?.toInt(),
    removedLines = removedLines?.toInt(),
    targetText = targetText,
    icon = icon.toModel(),
    opensArtifact = opensArtifact,
    connector = connector
)

private fun FfiChatMessage.toModel(): ChatMessage {
    if (role == FfiMessageRole.USER) {
        return ChatMessage(
            id = id,
            role = Role.User,
            text = text.orEmpty(),
            attachments = attachments.map { UserAttachment(name = it.name, path = it.path, dataUrl = it.dataUrl) }
        )
    }
    val grouped = ArrayList<ChatItem>()
    var openWork: WorkGroupItem? = null
    val flushWork = {
        openWork?.let { grouped += it }
        openWork = null
    }
    for (item in items) {
        when (item) {
            is FfiMessageItem.Work -> {
                flushWork()
                openWork = WorkGroupItem(
                    id = item.id,
                    items = emptyList(),
                    durationSeconds = item.durationSeconds?.toLong(),
                    stopped = item.stopped,
                    active = item.active
                )
            }
            is FfiMessageItem.Reasoning -> {
                val r = ReasoningItem(
                    id = item.id,
                    text = item.text,
                    durationSeconds = item.durationSeconds?.toLong(),
                    active = item.active
                )
                val target = openWork ?: WorkGroupItem(id = "w-${item.id}", active = item.active)
                openWork = target.copy(items = target.items + r)
            }
            is FfiMessageItem.ToolCall -> {
                val t = ToolItem(
                    id = item.id,
                    callId = item.id,
                    display = item.display.toModel(),
                    output = item.output,
                    status = item.status.toModel()
                )
                val target = openWork ?: WorkGroupItem(id = "w-${item.id}", active = item.status == FfiToolStatus.RUNNING)
                openWork = target.copy(items = target.items + t)
            }
            is FfiMessageItem.Text -> {
                flushWork()
                grouped += TextItem(id = item.id, text = item.text, active = item.active)
            }
            is FfiMessageItem.Compacted -> {
                flushWork()
                grouped += CompactionItem(
                    id = item.id,
                    originalMessageCount = item.originalMessageCount.toInt(),
                    ts = item.ts
                )
            }
        }
    }
    flushWork()
    return ChatMessage(
        id = id,
        role = Role.Assistant,
        items = grouped,
        streaming = streaming,
        statusNote = notice,
        error = error
    )
}

private fun FfiSessionState.toModel() = SessionViewState(
    messages = messages.map { it.toModel() },
    lastSeq = lastSeq,
    earliestSeq = earliestSeq,
    hasMore = hasMore,
    streaming = streaming,
    contextTokens = usage?.contextTokens?.toLong(),
    lastFileWritten = lastFileWritten
)
