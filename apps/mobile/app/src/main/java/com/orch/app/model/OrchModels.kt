package com.orch.app.model

sealed class ClientException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    class Api(val status: Int, val code: String?, val detail: String) : ClientException(detail)
    class Network(val detail: String, cause: Throwable? = null) : ClientException(detail, cause)
    class Unauthorized(val detail: String) : ClientException(detail)
    class InvalidInput(val detail: String) : ClientException(detail)
    class Serialization(val detail: String, cause: Throwable? = null) : ClientException(detail, cause)
    class Cancelled : ClientException("Cancelled")
}

sealed interface ClientTerminalServerFrame {
    data class Output(val data: ByteArray) : ClientTerminalServerFrame
    data class Exited(val code: Int) : ClientTerminalServerFrame
    data class Error(val message: String) : ClientTerminalServerFrame
}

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
