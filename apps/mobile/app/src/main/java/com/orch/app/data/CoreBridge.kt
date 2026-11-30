package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.chat.ActiveTurn
import com.orch.app.chat.ChatItem
import com.orch.app.chat.ChatMessage
import com.orch.app.chat.CompactionItem
import com.orch.app.chat.ReasoningItem
import com.orch.app.chat.Role
import com.orch.app.chat.SessionPatch
import com.orch.app.chat.TextItem
import com.orch.app.chat.ToolItem
import com.orch.app.chat.ToolStatus
import com.orch.app.chat.UserAttachment
import com.orch.app.chat.WorkGroupItem
import uniffi.orch_client_core.OrchCore
import uniffi.orch_client_core.OrchCoreException
import uniffi.orch_client_core.SessionObserver
import uniffi.orch_client_core.TokenProvider
import uniffi.orch_client_core.UserEventObserver
import uniffi.orch_protocol.ActiveTurnView
import uniffi.orch_protocol.AttachmentView
import uniffi.orch_protocol.BlobRef as ProtocolBlobRef
import uniffi.orch_protocol.BootstrapResponse
import uniffi.orch_protocol.BudgetDto
import uniffi.orch_protocol.ChatMessageView
import uniffi.orch_protocol.ClientLimits as ProtocolClientLimits
import uniffi.orch_protocol.CloudChatStreamRequest
import uniffi.orch_protocol.CloudDirListing
import uniffi.orch_protocol.CloudFileContent
import uniffi.orch_protocol.CloudFileEntry
import uniffi.orch_protocol.CloudProjectDto
import uniffi.orch_protocol.ConnectorAccountDto
import uniffi.orch_protocol.ConnectorCatalogEntry
import uniffi.orch_protocol.GithubAccountDto
import uniffi.orch_protocol.GithubRepoDto
import uniffi.orch_protocol.GithubReposPageResponse
import uniffi.orch_protocol.MessageItemView
import uniffi.orch_protocol.MessageRole
import uniffi.orch_protocol.ModelInfo as ProtocolModelInfo
import uniffi.orch_protocol.SessionPageResponse
import uniffi.orch_protocol.SessionPatch as ProtocolSessionPatch
import uniffi.orch_protocol.SessionSummary as ProtocolSessionSummary
import uniffi.orch_protocol.ToolDisplayInfo
import uniffi.orch_protocol.ToolIcon as ProtocolToolIcon
import uniffi.orch_protocol.ToolStatus as ProtocolToolStatus
import uniffi.orch_protocol.UserEvent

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
    suspend fun transcribeAudioFile(filePath: String, contentType: String): String =
        core.transcribeAudioFile(filePath, contentType)

    suspend fun uploadBlobFile(filePath: String, mimeType: String, name: String): BlobRef =
        core.uploadBlobFile(filePath, mimeType, name).toModel()

    suspend fun downloadBlobToFile(blobId: String, destPath: String): Long =
        core.downloadBlobToFile(blobId, destPath).toLong()

    suspend fun connectorCatalog(): List<ConnectorDefinition> = core.composioCatalog().map { it.toModel() }
    suspend fun connectorAccounts(): List<ConnectorAccount> = core.composioAccounts().map { it.toModel() }
    suspend fun connectConnector(toolkit: String): String = core.composioConnect(toolkit, "mobile")
    suspend fun disconnectConnector(accountId: String) = core.composioDisconnect(accountId)

    suspend fun githubAccount(): GithubAccount? = core.githubAccount()?.toModel()
    suspend fun githubConnect(): String = core.githubConnect("mobile")
    suspend fun githubDisconnect() = core.githubDisconnect()
    suspend fun githubReposPage(query: String, cursor: String? = null): GithubReposPage =
        core.githubReposPage(query, cursor).toModel()

    suspend fun projects(): List<CloudProject> = core.cloudProjects().map { it.toModel() }
    suspend fun openProject(repoUrl: String): CloudProject = core.openCloudProject(repoUrl).toModel()
    suspend fun createProject(name: String, description: String?, isPrivate: Boolean): CloudProject =
        core.createCloudProject(name, description, isPrivate).toModel()
    suspend fun deleteProject(projectId: String) = core.deleteCloudProject(projectId)

    suspend fun sessionsPage(
        workspace: String? = null,
        limit: Int = 50,
        cursor: String? = null
    ): SessionPage = core.cloudSessionsPage(workspace, limit.toUInt(), cursor).toModel()

    suspend fun deleteSession(sessionId: String) = core.deleteCloudSession(sessionId)
    suspend fun cancelChat(sessionId: String) = core.cancelCloudChat(sessionId)

    suspend fun files(workspace: String, query: String, limit: Int): List<FileEntry> =
        core.cloudFilesList(workspace, query, limit.toUInt()).files.map { it.toModel() }

    suspend fun fileTree(workspace: String, path: String): DirListing =
        core.cloudFilesTree(workspace, path).toModel()

    suspend fun fileText(workspace: String, path: String): FileContent =
        core.cloudFileText(workspace, path).toModel()

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String): Long =
        core.cloudFileBinaryToFile(workspace, path, destPath).toLong()

    suspend fun startUserEvents(onEvent: (UserEvent) -> Unit) {
        core.startUserEvents(object : UserEventObserver {
            override fun onEvent(event: UserEvent) = onEvent(event)
        })
    }

    fun stopUserEvents() = core.stopUserEvents()
    fun stopSessionStream() = core.stopSessionStream()
    fun resetSession(): SessionPatch = core.resetSession().toModel()

    fun beginOptimisticTurn(
        runId: String,
        text: String,
        attachments: List<UserAttachment>
    ): List<SessionPatch> = core.beginOptimisticTurn(
        runId = runId,
        text = text,
        attachments = attachments.map { it.toProtocol() }
    ).map { it.toModel() }

    fun abortOptimisticTurn(): List<SessionPatch> =
        core.abortOptimisticTurn().map { it.toModel() }

    suspend fun loadSession(sessionId: String, limit: Int): SessionPatch =
        core.loadSession(sessionId, limit.toUInt()).toModel()

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionPatch =
        core.loadOlderHistory(sessionId, limit.toUInt()).toModel()

    suspend fun followSession(
        sessionId: String,
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) = core.followSession(sessionId, sessionObserver(onPatch, onError))

    suspend fun sendChat(
        sessionId: String,
        prompt: String,
        model: String,
        workspace: String,
        attachments: List<BlobRef>,
        activeConnectors: List<String>,
        thinkingEffort: String,
        idempotencyKey: String,
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) = core.sendChat(
        CloudChatStreamRequest(
            sessionId = sessionId,
            prompt = prompt,
            model = model,
            workspace = workspace,
            attachments = attachments.map { it.toProtocol() },
            activeConnectors = activeConnectors,
            thinkingEffort = thinkingEffort,
            idempotencyKey = idempotencyKey
        ),
        sessionObserver(onPatch, onError)
    )

    private fun sessionObserver(
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) = object : SessionObserver {
        override fun onPatch(patch: ProtocolSessionPatch) = onPatch(patch.toModel())
        override fun onError(message: String) = onError(message)
    }
}

private fun ProtocolModelInfo.toModel() = ModelInfo(
    id = id,
    name = name,
    provider = provider,
    contextWindow = contextWindow.toLong(),
    maxTokens = maxTokens.toLong(),
    capabilities = capabilities,
    badge = badge,
    thinkingEfforts = thinkingEfforts
)

private fun ProtocolClientLimits.toModel() = ClientLimits(
    maxAttachmentTotalBytes = maxAttachmentTotalBytes.toLong(),
    maxAttachmentFileBytes = maxAttachmentFileBytes.toLong(),
    imageExtensions = imageExtensions.map { it.lowercase() }.toSet(),
    documentExtensions = documentExtensions.map { it.lowercase() }.toSet()
)

private fun BudgetDto.toModel() = Budget(
    costUsd = costUsd,
    limitUsd = limitUsd,
    remaining = remaining,
    period = period,
    resetsOn = resetsOn,
    allowed = allowed
)

private fun GithubAccountDto.toModel() = GithubAccount(
    id = id,
    login = login,
    name = name,
    avatarUrl = avatarUrl,
    email = email,
    updatedAt = updatedAt
)

private fun GithubRepoDto.toModel() = GithubRepo(
    id = id,
    fullName = fullName,
    owner = owner,
    name = name,
    description = description,
    private = this.`private`,
    url = url,
    updatedAt = updatedAt,
    accountLogin = accountLogin
)

private fun GithubReposPageResponse.toModel() = GithubReposPage(
    repos = repos.map { it.toModel() },
    nextCursor = nextCursor
)

private fun CloudProjectDto.toModel() = CloudProject(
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

private fun ConnectorCatalogEntry.toModel() = ConnectorDefinition(
    id = id,
    name = name,
    description = description,
    category = category,
    iconUrl = iconUrl,
    toolCount = toolCount.toInt()
)

private fun ConnectorAccountDto.toModel() = ConnectorAccount(
    id = id,
    toolkit = toolkit,
    status = status
)

private fun BootstrapResponse.toModel() = BootstrapData(
    models = models.map { it.toModel() },
    limits = limits.toModel(),
    budget = budget.toModel(),
    githubAccount = githubAccount?.toModel(),
    projects = projects.map { it.toModel() }
)

private fun ProtocolSessionSummary.toModel() = SessionSummary(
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

private fun SessionPageResponse.toModel() = SessionPage(
    items = items.map { it.toModel() },
    nextCursor = nextCursor
)

private fun ProtocolBlobRef.toModel() = BlobRef(
    blobId = blobId,
    sha256 = sha256,
    mimeType = mimeType,
    sizeBytes = sizeBytes.toLong(),
    name = name,
    width = width?.toInt(),
    height = height?.toInt()
)

private fun BlobRef.toProtocol() = ProtocolBlobRef(
    blobId = blobId,
    sha256 = sha256,
    mimeType = mimeType,
    sizeBytes = sizeBytes.toULong(),
    name = name,
    width = width?.toUInt(),
    height = height?.toUInt()
)

private fun UserAttachment.toProtocol() = AttachmentView(
    name = name,
    path = path,
    blobId = blobId,
    mimeType = mimeType,
    sizeBytes = null,
    width = null,
    height = null,
    lineRange = null,
    isImage = isImage
)

private fun CloudFileEntry.toModel() = FileEntry(path = path, name = name)
private fun CloudDirListing.toModel() = DirListing(
    entries = entries.map { TreeEntry(it.name, it.path, it.isDir) },
    truncated = truncated
)
private fun CloudFileContent.toModel() = FileContent(path = path, content = content, truncated = truncated)

private fun ProtocolToolIcon.toModel(): ToolIcon = when (this) {
    ProtocolToolIcon.FILE -> ToolIcon.File
    ProtocolToolIcon.FOLDER -> ToolIcon.Folder
    ProtocolToolIcon.TERMINAL -> ToolIcon.Terminal
    ProtocolToolIcon.SEARCH -> ToolIcon.Search
    ProtocolToolIcon.GLOBE -> ToolIcon.Globe
    ProtocolToolIcon.BOOK -> ToolIcon.Book
    ProtocolToolIcon.CPU -> ToolIcon.Cpu
    ProtocolToolIcon.ZAP_OFF -> ToolIcon.ZapOff
}

private fun ProtocolToolStatus.toModel(): ToolStatus = when (this) {
    ProtocolToolStatus.RUNNING -> ToolStatus.Running
    ProtocolToolStatus.DONE -> ToolStatus.Done
    ProtocolToolStatus.ERROR -> ToolStatus.Error
}

private fun ToolDisplayInfo.toModel() = ToolDisplay(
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

private fun ChatMessageView.toModel(): ChatMessage {
    if (role == MessageRole.USER) {
        return ChatMessage(
            id = id,
            role = Role.User,
            text = text.orEmpty(),
            attachments = attachments.map {
                UserAttachment(
                    name = it.name,
                    path = it.path,
                    blobId = it.blobId,
                    mimeType = it.mimeType,
                    isImage = it.isImage
                )
            }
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
            is MessageItemView.Work -> {
                flushWork()
                openWork = WorkGroupItem(
                    id = item.id,
                    items = emptyList(),
                    durationSeconds = item.durationSeconds?.toLong(),
                    stopped = item.stopped,
                    active = item.active
                )
            }
            is MessageItemView.Reasoning -> {
                val r = ReasoningItem(
                    id = item.id,
                    text = item.text,
                    durationSeconds = item.durationSeconds?.toLong(),
                    active = item.active
                )
                val target = openWork ?: WorkGroupItem(id = "w-${item.id}", active = item.active)
                openWork = target.copy(items = target.items + r)
            }
            is MessageItemView.ToolCall -> {
                val t = ToolItem(
                    id = item.id,
                    callId = item.id,
                    display = item.display.toModel(),
                    output = item.output,
                    status = item.status.toModel()
                )
                val target = openWork ?: WorkGroupItem(id = "w-${item.id}", active = item.status == ProtocolToolStatus.RUNNING)
                openWork = target.copy(items = target.items + t)
            }
            is MessageItemView.Text -> {
                flushWork()
                grouped += TextItem(id = item.id, text = item.text, active = item.active)
            }
            is MessageItemView.Compacted -> {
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

private fun ActiveTurnView.toModel() = ActiveTurn(
    runId = runId,
    rev = rev.toLong(),
    baseSeq = baseSeq,
    message = message.toModel(),
    contextTokens = usage?.contextTokens?.toLong()
)

private fun ProtocolSessionPatch.toModel(): SessionPatch = when (this) {
    is ProtocolSessionPatch.SessionReset -> SessionPatch.SessionReset(
        sessionId = sessionId,
        messages = messages.map { it.toModel() },
        hasMore = hasMore,
        earliestSeq = earliestSeq,
        lastSeq = lastSeq,
        activeTurn = activeTurn?.toModel(),
        contextTokens = usage?.contextTokens?.toLong()
    )
    is ProtocolSessionPatch.HistoryPrepended -> SessionPatch.HistoryPrepended(
        messages = messages.map { it.toModel() },
        hasMore = hasMore,
        earliestSeq = earliestSeq
    )
    is ProtocolSessionPatch.OptimisticUserSet -> SessionPatch.OptimisticUserSet(
        message = message?.toModel()
    )
    is ProtocolSessionPatch.ActiveTurnUpdated -> SessionPatch.ActiveTurnUpdated(
        turn = turn.toModel()
    )
    is ProtocolSessionPatch.ActiveTextAppended -> SessionPatch.ActiveTextAppended(
        runId = runId,
        rev = rev.toLong(),
        itemId = itemId,
        isReasoning = isReasoning,
        delta = delta
    )
    is ProtocolSessionPatch.TurnCommitted -> SessionPatch.TurnCommitted(
        runId = runId,
        messages = messages.map { it.toModel() },
        lastSeq = lastSeq,
        contextTokens = usage?.contextTokens?.toLong(),
        stillStreaming = stillStreaming
    )
    is ProtocolSessionPatch.FileInvalidated -> SessionPatch.FileInvalidated(path = path)
    is ProtocolSessionPatch.SessionError -> SessionPatch.SessionError(message = message)
}
