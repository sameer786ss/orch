package com.orch.app.data

import com.orch.app.BuildConfig
import kotlinx.coroutines.runBlocking
import uniffi.orch_client_core.DictationObserver
import uniffi.orch_client_core.OrchCore
import uniffi.orch_client_core.OrchCoreException
import uniffi.orch_client_core.SessionObserver
import uniffi.orch_client_core.TerminalObserver
import uniffi.orch_client_core.TokenProvider
import uniffi.orch_client_core.UserEventObserver
import uniffi.orch_protocol.AttachmentView
import uniffi.orch_protocol.BlobRef
import uniffi.orch_protocol.BootstrapResponse
import uniffi.orch_protocol.BudgetDto
import uniffi.orch_protocol.CloudChatStreamRequest
import uniffi.orch_protocol.CloudDirListing
import uniffi.orch_protocol.CloudFileContent
import uniffi.orch_protocol.CloudFileEntry
import uniffi.orch_protocol.CloudProjectDto
import uniffi.orch_protocol.ConnectorAccountDto
import uniffi.orch_protocol.ConnectorCatalogEntry
import uniffi.orch_protocol.DictationEvent
import uniffi.orch_protocol.SessionPageResponse
import uniffi.orch_protocol.SessionPatch
import uniffi.orch_protocol.UserEvent

class CoreBridge(
    private val authManager: AuthManager,
    baseUrl: String = BuildConfig.ORCH_API_BASE_URL
) {
    private val core = OrchCore(
        baseUrl = baseUrl,
        tokenProvider = object : TokenProvider {
            override fun getToken(): String = runBlocking {
                runCatching { authManager.getValidToken(false) }.getOrNull()
                    ?: runCatching { authManager.getValidToken(true) }.getOrNull()
                    ?: throw OrchCoreException.Api(401u.toUShort(), "unauthenticated", "Authentication required.")
            }
        }
    )

    suspend fun bootstrap(): BootstrapResponse = core.bootstrap()
    suspend fun budget(): BudgetDto = core.budget()

    suspend fun dictationStart(lang: String = "en-US", onEvent: (DictationEvent) -> Unit) =
        core.dictationStart(lang, object : DictationObserver {
            override fun onEvent(event: DictationEvent) = onEvent(event)
        })

    fun dictationPushPcm(pcm16: ByteArray) = core.dictationPushPcm(pcm16)
    fun dictationStop() = core.dictationStop()
    fun dictationCancel() = core.dictationCancel()

    suspend fun uploadBlobFile(filePath: String, mimeType: String, name: String): BlobRef =
        core.uploadBlobFile(filePath, mimeType, name)

    suspend fun downloadBlobToFile(blobId: String, destPath: String): Long =
        core.downloadBlobToFile(blobId, destPath).toLong()

    suspend fun connectorCatalog(): List<ConnectorCatalogEntry> = core.composioCatalog()
    suspend fun connectorAccounts(): List<ConnectorAccountDto> = core.composioAccounts()
    suspend fun connectConnector(toolkit: String): String = core.composioConnect(toolkit, "mobile")
    suspend fun disconnectConnector(accountId: String) = core.composioDisconnect(accountId)

    suspend fun projects(): List<CloudProjectDto> = core.cloudProjects()
    suspend fun createProject(name: String, path: String?, repoUrl: String?): CloudProjectDto =
        core.createCloudProject(name, path, repoUrl)
    suspend fun deleteProject(projectId: String) = core.deleteCloudProject(projectId)

    suspend fun sessionsPage(
        workspace: String? = null,
        limit: Int = 50,
        cursor: String? = null
    ): SessionPageResponse = core.cloudSessionsPage(workspace, limit.toUInt(), cursor)

    suspend fun deleteSession(sessionId: String) = core.deleteCloudSession(sessionId)
    suspend fun cancelChat(sessionId: String) = core.cancelCloudChat(sessionId)

    suspend fun files(workspace: String, query: String, limit: Int): List<CloudFileEntry> =
        core.cloudFilesList(workspace, query, limit.toUInt()).files

    suspend fun fileTree(workspace: String, path: String): CloudDirListing =
        core.cloudFilesTree(workspace, path)

    suspend fun fileText(workspace: String, path: String): CloudFileContent =
        core.cloudFileText(workspace, path)

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String): Long =
        core.cloudFileBinaryToFile(workspace, path, destPath).toLong()

    suspend fun startUserEvents(onEvent: (UserEvent) -> Unit) {
        core.startUserEvents(object : UserEventObserver {
            override fun onEvent(event: UserEvent) = onEvent(event)
        })
    }

    fun stopUserEvents() = core.stopUserEvents()
    fun stopSessionStream() = core.stopSessionStream()
    fun resetSession(): SessionPatch = core.resetSession()

    fun beginOptimisticTurn(
        runId: String,
        text: String,
        attachments: List<AttachmentView>
    ): List<SessionPatch> = core.beginOptimisticTurn(
        runId = runId,
        text = text,
        attachments = attachments
    )

    fun abortOptimisticTurn(): List<SessionPatch> = core.abortOptimisticTurn()

    suspend fun loadSession(sessionId: String, limit: Int): SessionPatch =
        core.loadSession(sessionId, limit.toUInt())

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionPatch =
        core.loadOlderHistory(sessionId, limit.toUInt())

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
            attachments = attachments,
            thinkingEffort = thinkingEffort,
            idempotencyKey = idempotencyKey,
            platform = "mobile"
        ),
        sessionObserver(onPatch, onError)
    )

    suspend fun terminalOpen(
        id: String,
        workspace: String,
        cols: Int,
        rows: Int,
        onOpen: () -> Unit,
        onData: (ByteArray) -> Unit,
        onExit: () -> Unit,
        onError: (String) -> Unit
    ) = core.terminalOpen(
        id = id,
        workspace = workspace,
        cols = cols.toUShort(),
        rows = rows.toUShort(),
        observer = object : TerminalObserver {
            override fun onOpen() = onOpen()
            override fun onData(bytes: ByteArray) = onData(bytes)
            override fun onExit() = onExit()
            override fun onError(message: String) = onError(message)
        }
    )

    fun terminalWrite(id: String, data: ByteArray) = core.terminalWrite(id, data)
    fun terminalResize(id: String, cols: Int, rows: Int) = core.terminalResize(id, cols.toUShort(), rows.toUShort())
    fun terminalClose(id: String) = core.terminalClose(id)

    private fun sessionObserver(
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) = object : SessionObserver {
        override fun onPatch(patch: SessionPatch) = onPatch(patch)
        override fun onError(message: String) = onError(message)
    }
}
