package com.orch.app.data

import com.orch.app.model.AuthCallbackParams
import com.orch.app.model.AttachmentModality
import com.orch.app.model.ClientApprovalOption
import com.orch.app.model.ClientAttachmentCandidate
import com.orch.app.model.ClientAttachmentValidation
import com.orch.app.model.ClientException
import com.orch.app.model.ClientLimitsDto
import com.orch.app.model.ClientPkcePair
import com.orch.app.model.DirEntryDto
import com.orch.app.model.FileSearchMatchDto
import com.orch.app.model.FileSearchResponseDto
import com.orch.app.model.InteractionDto
import com.orch.app.model.InteractionStatus
import com.orch.app.model.ModelModalitiesDto
import com.orch.app.model.RunInfoDto
import com.orch.app.model.RunStatus
import com.orch.app.model.ThreadSnapshotResponseDto
import com.orch.app.model.ThreadStatusDto
import com.orch.app.model.TimelineBlockBody
import com.orch.app.model.TimelineBlockDto
import com.orch.app.model.UserEventDto
import com.orch.app.model.UserEventPayload
import com.orch.app.model.ViewerKind
import com.orch.app.model.WorkedItemDto
import com.orch.app.model.clientConstants
import kotlinx.coroutines.CancellationException
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import kotlin.math.roundToLong

private const val MAX_SEARCH_RESULTS = 200
private val IMAGE_VIEWER_EXT_SET = clientConstants.imageViewerExtensions.toHashSet()
private val VIDEO_EXT_SET = clientConstants.videoExtensions.toHashSet()
private val AUDIO_EXT_SET = clientConstants.audioExtensions.toHashSet()
private val MARKDOWN_EXT_SET = clientConstants.markdownExtensions.toHashSet()
private val PDF_EXT_SET = clientConstants.pdfExtensions.toHashSet()
private val BINARY_EXT_SET = clientConstants.binaryExtensions.toHashSet()

private val VISION_MIME_TYPES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
private val TEXT_APPLICATION_MIMES = setOf(
    "application/json",
    "application/yaml",
    "application/toml",
    "application/xml",
    "application/sql",
    "application/graphql",
    "application/x-ndjson",
    "image/svg+xml",
)

private val STATIC_EXT_MIMES = mapOf(
    "png" to "image/png",
    "jpg" to "image/jpeg",
    "jpeg" to "image/jpeg",
    "webp" to "image/webp",
    "gif" to "image/gif",
    "bmp" to "image/bmp",
    "ico" to "image/x-icon",
    "svg" to "image/svg+xml",
    "avif" to "image/avif",
    "pdf" to "application/pdf",
    "mp4" to "video/mp4",
    "m4v" to "video/mp4",
    "mpeg" to "video/mpeg",
    "mpg" to "video/mpeg",
    "webm" to "video/webm",
    "mov" to "video/quicktime",
    "mkv" to "video/x-matroska",
    "mp3" to "audio/mpeg",
    "wav" to "audio/wav",
    "flac" to "audio/flac",
    "aac" to "audio/aac",
    "m4a" to "audio/mp4",
    "opus" to "audio/opus",
    "doc" to "application/msword",
    "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls" to "application/vnd.ms-excel",
    "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt" to "application/vnd.ms-powerpoint",
    "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "zip" to "application/zip",
    "wasm" to "application/wasm",
)

private val WRITE_TOOL_NAMES = setOf(
    "write_file",
    "replace_file_content",
    "multi_replace_file_content",
)

private val BUDGET_MONTH_FORMATTER = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val SECURE_RANDOM = SecureRandom()
private val B64_URL = Base64.getUrlEncoder().withoutPadding()

fun isWriteToolName(name: String): Boolean = name in WRITE_TOOL_NAMES

fun pathBasename(filePath: String): String {
    val clean = filePath.replace('\\', '/').trimEnd('/')
    val idx = clean.lastIndexOf('/')
    return if (idx >= 0) clean.substring(idx + 1) else clean
}

fun pathExt(filePath: String): String {
    val name = pathBasename(filePath)
    val dot = name.lastIndexOf('.')
    return if (dot > 0 && dot < name.length - 1) {
        name.substring(dot + 1).lowercase(Locale.ROOT)
    } else {
        ""
    }
}

fun clientNormalizeWorkspacePath(workspaceRoot: String?, raw: String): String {
    val normalized = raw.replace('\\', '/')
    if (workspaceRoot != null) {
        val cleanRoot = "${workspaceRoot.replace('\\', '/').trimEnd('/')}/"
        if (normalized.startsWith(cleanRoot)) {
            return normalized.removePrefix(cleanRoot)
        }
    }
    var out = normalized
    while (out.startsWith("./")) {
        out = out.removePrefix("./")
    }
    return out
}

fun resolveFileMime(filePath: String, overrideMime: String? = null): String {
    val normalizedInput = if ('.' in filePath || '/' in filePath || '\\' in filePath || filePath.isEmpty()) {
        filePath
    } else {
        "file.$filePath"
    }
    val ext = pathExt(normalizedInput)
    clientConstants.codeMimeTypes[ext]?.let { return it }

    val ov = overrideMime?.substringBefore(';')?.trim()?.takeIf { it.isNotEmpty() }
    if (ov != null) {
        val normalized = ov.lowercase(Locale.ROOT)
        if (normalized != "application/octet-stream" && normalized != "binary/octet-stream") {
            return if (normalized == "image/jpg") "image/jpeg" else normalized
        }
    }

    STATIC_EXT_MIMES[ext]?.let { return it }
    if (ext in MARKDOWN_EXT_SET) return "text/markdown"
    return "application/octet-stream"
}

fun clientClassifyViewerKind(filePath: String, mime: String? = null, isBinary: Boolean = false): ViewerKind {
    val ext = pathExt(filePath)
    val lowerMime = mime.orEmpty().lowercase(Locale.ROOT)

    if (!isBinary) {
        if (ext in MARKDOWN_EXT_SET || lowerMime.startsWith("text/markdown")) return ViewerKind.MARKDOWN
        if (ext in clientConstants.codeMimeTypes) return ViewerKind.TEXT
    }

    return when {
        ext in PDF_EXT_SET || lowerMime == "application/pdf" -> ViewerKind.PDF
        ext in IMAGE_VIEWER_EXT_SET || lowerMime.startsWith("image/") -> ViewerKind.IMAGE
        ext in VIDEO_EXT_SET || lowerMime.startsWith("video/") -> ViewerKind.VIDEO
        ext in AUDIO_EXT_SET || lowerMime.startsWith("audio/") -> ViewerKind.AUDIO
        isBinary || ext in BINARY_EXT_SET -> ViewerKind.BINARY
        else -> ViewerKind.TEXT
    }
}

fun formatRelativeTimeMs(epochMs: Long, nowMs: Long): String {
    if (epochMs <= 0L) return ""
    val ms = if (epochMs < 1_000_000_000_000L) epochMs * 1000L else epochMs
    val diffSec = (nowMs - ms).coerceAtLeast(0L) / 1000L
    return when {
        diffSec < 60L -> "now"
        diffSec < 3600L -> "${diffSec / 60L}m"
        diffSec < 86_400L -> "${diffSec / 3600L}h"
        else -> "${diffSec / 86_400L}d"
    }
}

private fun trimTrailingZero(value: String): String =
    if (value.endsWith(".0")) value.dropLast(2) else value

fun formatTokens(tokens: Long): String {
    if (tokens <= 0L) return "0"
    if (tokens < 1_000L) return tokens.toString()
    if (tokens < 1_000_000L) {
        val thousands = tokens / 1_000.0
        return if (thousands < 100.0) {
            "${trimTrailingZero(String.format(Locale.US, "%.1f", thousands))}k"
        } else {
            "${thousands.roundToLong()}k"
        }
    }
    val millions = tokens / 1_000_000.0
    return "${trimTrailingZero(String.format(Locale.US, "%.1f", millions))}M"
}

fun formatDurationSeconds(ms: Long?, live: Boolean): String? {
    if (ms == null || ms < 0L) return null
    if (ms < 1000L) return if (!live) "<1s" else null
    val totalSec = (ms / 1000.0).roundToLong()
    val hours = totalSec / 3600L
    val mins = (totalSec % 3600L) / 60L
    val secs = totalSec % 60L
    return when {
        hours > 0L -> if (mins > 0L) "${hours}h ${mins}m" else "${hours}h"
        mins > 0L -> if (secs > 0L) "${mins}m ${secs}s" else "${mins}m"
        else -> "${secs}s"
    }
}

fun formatUsd(amount: Double): String {
    if (!amount.isFinite()) return "$0.00"
    return if (amount < 0.0) {
        String.format(Locale.US, "-$%.2f", -amount)
    } else {
        String.format(Locale.US, "$%.2f", amount)
    }
}

fun formatBudgetResetDate(monthStart: String): String {
    val parts = monthStart.split('-')
    val year = parts.getOrNull(0)?.toIntOrNull() ?: return monthStart
    val month = parts.getOrNull(1)?.toIntOrNull() ?: return monthStart
    if (month !in 1..12) return monthStart
    val ym = if (month == 12) YearMonth.of(year + 1, 1) else YearMonth.of(year, month + 1)
    return ym.atDay(1).format(BUDGET_MONTH_FORMATTER)
}

fun approvalOptionsForCommand(workspaceName: String): List<ClientApprovalOption> {
    val clean = workspaceName.trim()
    val wsLabel = if (clean.isEmpty()) "Always allow in this workspace" else "Always allow in $clean"
    return listOf(
        ClientApprovalOption(com.orch.app.model.ApprovalDecision.ALLOW_ONCE, "Allow once", "check"),
        ClientApprovalOption(com.orch.app.model.ApprovalDecision.ALWAYS_ALLOW_COMMAND, "Always allow this command", "terminal"),
        ClientApprovalOption(com.orch.app.model.ApprovalDecision.ALWAYS_ALLOW_WORKSPACE, wsLabel, "folder"),
        ClientApprovalOption(com.orch.app.model.ApprovalDecision.DENY, "Deny", "x"),
    )
}

private fun canonicalMimeEssence(mimeType: String): String {
    val raw = mimeType.substringBefore(';').trim().lowercase(Locale.ROOT)
    return if (raw == "image/jpg") "image/jpeg" else raw
}

fun clientClassifyAttachmentModality(name: String, mime: String? = null): AttachmentModality? {
    val resolved = resolveFileMime(name, mime?.takeIf { it.isNotBlank() })
    val essence = canonicalMimeEssence(resolved)
    if (essence in VISION_MIME_TYPES) return AttachmentModality.IMAGE
    if (essence == "application/pdf") return AttachmentModality.FILE
    if (essence.startsWith("text/") || essence in TEXT_APPLICATION_MIMES) return AttachmentModality.TEXT
    return null
}

private fun formatByteLimit(bytes: Long): String = when {
    bytes >= 1024L * 1024L && bytes % (1024L * 1024L) == 0L -> "${bytes / (1024L * 1024L)}MB"
    bytes >= 1024L * 1024L -> String.format(Locale.US, "%.1fMB", bytes / (1024.0 * 1024.0))
    else -> "${(bytes / 1024L).coerceAtLeast(1L)}KB"
}

fun validateAttachments(
    existingPaths: List<String>,
    existingTotalBytes: Long,
    candidates: List<ClientAttachmentCandidate>,
    limits: ClientLimitsDto,
    modalities: ModelModalitiesDto,
): ClientAttachmentValidation {
    val fallback = clientConstants.attachmentLimits
    val maxCount = (if (limits.maxAttachmentCount > 0) limits.maxAttachmentCount else fallback.maxAttachmentCount).toInt()
    val maxFile = if (limits.maxAttachmentFileBytes > 0) limits.maxAttachmentFileBytes else fallback.maxAttachmentFileBytes
    val maxText = if (limits.maxTextAttachmentBytes > 0) limits.maxTextAttachmentBytes else fallback.maxTextAttachmentBytes
    val maxTotal = if (limits.maxAttachmentTotalBytes > 0) limits.maxAttachmentTotalBytes else fallback.maxAttachmentTotalBytes

    val seen = existingPaths.toHashSet()
    var currentCount = seen.size
    val acceptedIds = ArrayList<String>()
    val rejectedIds = ArrayList<String>()
    val errors = ArrayList<String>()
    var totalBytes = existingTotalBytes.coerceAtLeast(0L)
    var totalRejected = false
    var countRejected = false

    fun pushError(msg: String) {
        if (msg !in errors) errors.add(msg)
    }

    for (item in candidates) {
        val key = item.path.ifEmpty { item.name }
        if (key in seen) {
            rejectedIds.add(item.id)
            continue
        }
        val modality = clientClassifyAttachmentModality(item.name, item.mime.takeIf { it.isNotBlank() })
        if (modality == null) {
            pushError("Unsupported attachment type.")
            rejectedIds.add(item.id)
            continue
        }
        if (modality == AttachmentModality.IMAGE && !modalities.image) {
            pushError("The selected model does not support image attachments.")
            rejectedIds.add(item.id)
            continue
        }
        if (modality == AttachmentModality.FILE && !modalities.file) {
            pushError("The selected model does not support PDF attachments.")
            rejectedIds.add(item.id)
            continue
        }
        val maxItemBytes = if (modality == AttachmentModality.TEXT) maxText else maxFile
        if (item.sizeBytes > maxItemBytes) {
            val label = if (modality == AttachmentModality.TEXT) "Text files" else "Files"
            pushError("$label must be smaller than ${formatByteLimit(maxItemBytes)}.")
            rejectedIds.add(item.id)
            continue
        }
        if (currentCount >= maxCount) {
            countRejected = true
            rejectedIds.add(item.id)
            continue
        }
        val size = item.sizeBytes.coerceAtLeast(0L)
        if (totalBytes + size > maxTotal) {
            totalRejected = true
            rejectedIds.add(item.id)
            continue
        }
        seen.add(key)
        currentCount += 1
        totalBytes += size
        acceptedIds.add(item.id)
    }

    if (countRejected) pushError("Maximum $maxCount attachments allowed.")
    if (totalRejected) pushError("Total attachment size must stay under ${formatByteLimit(maxTotal)}.")

    return ClientAttachmentValidation(
        acceptedIds = acceptedIds,
        rejectedIds = rejectedIds,
        errorMessage = if (errors.isEmpty()) null else errors.joinToString(" "),
    )
}

fun createPkcePair(): ClientPkcePair {
    val verifierBytes = ByteArray(32).also { SECURE_RANDOM.nextBytes(it) }
    val stateBytes = ByteArray(24).also { SECURE_RANDOM.nextBytes(it) }
    val verifier = B64_URL.encodeToString(verifierBytes)
    val state = B64_URL.encodeToString(stateBytes)
    val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
    val challenge = B64_URL.encodeToString(digest)
    return ClientPkcePair(verifier = verifier, challenge = challenge, state = state)
}

fun buildAuthAuthorizeUrl(
    webAppUrl: String,
    redirectUri: String,
    challenge: String,
    state: String,
    platform: String,
): String {
    val base = webAppUrl.trim().trimEnd('/')
    val url = "$base/signin".toHttpUrlOrNull()
        ?: throw ClientException.InvalidInput("Invalid auth URL")
    return url.newBuilder()
        .addQueryParameter("platform", platform)
        .addQueryParameter("redirect_uri", redirectUri)
        .addQueryParameter("state", state)
        .addQueryParameter("code_challenge", challenge)
        .addQueryParameter("code_challenge_method", "S256")
        .build()
        .toString()
}

fun parseAuthCallbackUrl(callbackUrl: String): AuthCallbackParams {
    val parsed = callbackUrl.toHttpUrlOrNull()
        ?: throw ClientException.InvalidInput("Invalid callback URL")
    val code = parsed.queryParameter("code")?.takeIf { it.isNotEmpty() }
    val state = parsed.queryParameter("state")?.takeIf { it.isNotEmpty() }
    if (code == null || state == null) {
        throw ClientException.InvalidInput("Missing code or state in auth callback")
    }
    return AuthCallbackParams(code = code, state = state)
}

fun searchFileNames(paths: List<String>, query: String, limit: Int): List<String> {
    val needle = query.trim().lowercase(Locale.ROOT)
    val cap = limit.coerceAtLeast(0)
    if (needle.isEmpty()) return paths.take(cap)

    val prefixOrBasename = ArrayList<String>()
    val substring = ArrayList<String>()
    for (path in paths) {
        val lower = path.lowercase(Locale.ROOT)
        val base = pathBasename(lower)
        if (base.startsWith(needle) || lower.startsWith(needle)) {
            prefixOrBasename.add(path)
        } else if (needle in lower) {
            substring.add(path)
        }
    }
    prefixOrBasename.addAll(substring)
    return if (prefixOrBasename.size > cap) prefixOrBasename.subList(0, cap) else prefixOrBasename
}

fun mergeFilesAndContent(
    needle: String,
    filePaths: List<String>,
    contentMatches: List<FileSearchMatchDto>,
    contentTruncated: Boolean,
): FileSearchResponseDto {
    val lowerNeedle = needle.trim().lowercase(Locale.ROOT)
    val matches = ArrayList<FileSearchMatchDto>()
    if (lowerNeedle.isNotEmpty()) {
        for (path in searchFileNames(filePaths, lowerNeedle, MAX_SEARCH_RESULTS)) {
            matches.add(FileSearchMatchDto(path = path, line = null, text = null))
        }
    }
    matches.addAll(contentMatches)
    val truncated = contentTruncated || matches.size > MAX_SEARCH_RESULTS
    val capped = if (matches.size > MAX_SEARCH_RESULTS) matches.subList(0, MAX_SEARCH_RESULTS) else matches
    return FileSearchResponseDto(matches = capped, truncated = truncated)
}

class WorkspaceFileIndex {
    private val lock = Any()
    private var filePaths: List<String> = emptyList()

    fun replaceEntries(nextEntries: List<DirEntryDto>) {
        val seen = HashSet<String>()
        val paths = ArrayList<String>()
        for (entry in nextEntries) {
            if (!entry.isDir && seen.add(entry.path)) {
                paths.add(entry.path)
            }
        }
        paths.sortBy { it.lowercase(Locale.ROOT) }
        synchronized(lock) {
            filePaths = paths
        }
    }

    fun searchNames(query: String, limit: Int): List<String> {
        val snapshot = synchronized(lock) { filePaths }
        return searchFileNames(snapshot, query, limit)
    }

    fun mergeSearch(
        needle: String,
        contentMatches: List<FileSearchMatchDto>,
        contentTruncated: Boolean,
    ): FileSearchResponseDto {
        val snapshot = synchronized(lock) { filePaths }
        return mergeFilesAndContent(needle, snapshot, contentMatches, contentTruncated)
    }
}

class TimelineEngine {
    private val lock = Any()
    private var threadId: String = ""
    private var blockList: MutableList<TimelineBlockDto> = ArrayList()
    private var activeRun: RunInfoDto? = null
    private var pendingInteractions: MutableList<InteractionDto> = ArrayList()
    private var taskStatus: ThreadStatusDto? = null

    fun loadSnapshot(snapshot: ThreadSnapshotResponseDto) {
        synchronized(lock) {
            threadId = snapshot.thread.id
            blockList = snapshot.blocks.toMutableList()
            activeRun = snapshot.activeRun
            pendingInteractions = snapshot.pendingInteractions.toMutableList()
            taskStatus = snapshot.thread.taskStatus
        }
    }

    fun clear() {
        synchronized(lock) {
            threadId = ""
            blockList = ArrayList()
            activeRun = null
            pendingInteractions = ArrayList()
            taskStatus = null
        }
    }

    fun appendOptimisticRun(run: RunInfoDto, userBlock: TimelineBlockDto) {
        synchronized(lock) {
            threadId = run.threadId
            activeRun = run
            upsertBlockLocked(userBlock)
        }
    }

    fun applyEvent(event: UserEventDto): Boolean = synchronized(lock) {
        val activeId = threadId
        when (val payload = event.payload) {
            is UserEventPayload.RunStarted -> {
                if (payload.threadId != activeId) return@synchronized false
                activeRun = payload.run
                true
            }
            is UserEventPayload.RunFinished -> {
                if (payload.threadId != activeId) return@synchronized false
                finalizeRunLocked(payload.run)
                true
            }
            is UserEventPayload.BlockStarted -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertBlockLocked(payload.block)
                true
            }
            is UserEventPayload.BlockFinished -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertBlockLocked(payload.block)
                true
            }
            is UserEventPayload.CompactionStarted -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertBlockLocked(payload.block)
                true
            }
            is UserEventPayload.CompactionFinished -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertBlockLocked(payload.block)
                true
            }
            is UserEventPayload.BlockDelta -> {
                if (payload.threadId != activeId) return@synchronized false
                appendBlockDeltaLocked(payload.blockId, payload.delta)
                true
            }
            is UserEventPayload.WorkedItemStarted -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertWorkedItemLocked(payload.blockId, payload.item)
                true
            }
            is UserEventPayload.WorkedItemFinished -> {
                if (payload.threadId != activeId) return@synchronized false
                upsertWorkedItemLocked(payload.blockId, payload.item)
                true
            }
            is UserEventPayload.WorkedItemDelta -> {
                if (payload.threadId != activeId) return@synchronized false
                appendWorkedItemDeltaLocked(payload.blockId, payload.itemId, payload.delta)
                true
            }
            is UserEventPayload.InteractionRequired -> {
                if (payload.threadId != activeId) return@synchronized false
                val idx = pendingInteractions.indexOfFirst { it.id == payload.interaction.id }
                if (idx >= 0) {
                    pendingInteractions[idx] = payload.interaction
                } else if (payload.interaction.status == InteractionStatus.PENDING) {
                    pendingInteractions.add(payload.interaction)
                }
                true
            }
            is UserEventPayload.InteractionResolved -> {
                if (payload.threadId != activeId) return@synchronized false
                pendingInteractions.removeAll { it.id == payload.interaction.id }
                true
            }
            is UserEventPayload.StatusUpdated -> {
                if (payload.threadId != activeId) return@synchronized false
                taskStatus = payload.status
                true
            }
            else -> false
        }
    }

    fun blocks(): List<TimelineBlockDto> = synchronized(lock) { blockList.toList() }

    private fun upsertBlockLocked(block: TimelineBlockDto) {
        val idx = blockList.indexOfFirst { it.id == block.id }
        if (idx >= 0) {
            blockList[idx] = block
        } else {
            blockList.add(block)
        }
    }

    private fun upsertWorkedItemLocked(blockId: String, item: WorkedItemDto) {
        val idx = blockList.indexOfFirst { it.id == blockId }
        if (idx < 0) return
        val block = blockList[idx]
        val body = block.body as? TimelineBlockBody.Worked ?: return
        val targetId = item.itemId()
        val updatedItems = body.items.toMutableList()
        val pos = updatedItems.indexOfFirst { it.itemId() == targetId }
        if (pos >= 0) {
            updatedItems[pos] = item
        } else {
            updatedItems.add(item)
        }
        blockList[idx] = block.copy(body = TimelineBlockBody.Worked(updatedItems))
    }

    private fun appendBlockDeltaLocked(blockId: String, delta: String) {
        val idx = blockList.indexOfFirst { it.id == blockId }
        if (idx < 0) return
        val block = blockList[idx]
        val body = block.body as? TimelineBlockBody.Response ?: return
        blockList[idx] = block.copy(body = TimelineBlockBody.Response(body.text + delta))
    }

    private fun appendWorkedItemDeltaLocked(blockId: String, itemId: String, delta: String) {
        val idx = blockList.indexOfFirst { it.id == blockId }
        if (idx < 0) return
        val block = blockList[idx]
        val body = block.body as? TimelineBlockBody.Worked ?: return
        val pos = body.items.indexOfFirst { it.itemId() == itemId }
        if (pos < 0) return
        val thought = body.items[pos] as? WorkedItemDto.Thought ?: return
        val updatedItems = body.items.toMutableList()
        updatedItems[pos] = WorkedItemDto.Thought(thought.v1.copy(text = thought.v1.text + delta))
        blockList[idx] = block.copy(body = TimelineBlockBody.Worked(updatedItems))
    }

    private fun finalizeRunLocked(run: RunInfoDto) {
        if (activeRun?.id == run.id) {
            activeRun = when (run.status) {
                RunStatus.COMPLETED, RunStatus.FAILED, RunStatus.CANCELLED -> null
                else -> run
            }
        }
        if (run.status in setOf(RunStatus.COMPLETED, RunStatus.FAILED, RunStatus.CANCELLED)) {
            pendingInteractions.removeAll { it.runId == run.id }
        }
    }

    private fun WorkedItemDto.itemId(): String = when (this) {
        is WorkedItemDto.Thought -> v1.id
        is WorkedItemDto.ToolCall -> v1.id
    }
}

fun Throwable.isCancellation(): Boolean =
    this is CancellationException || this is ClientException.Cancelled

fun Throwable.httpStatus(): Int? = when (val root = generateSequence(this) { it.cause }.firstOrNull { it is ClientException }) {
    is ClientException.Api -> root.status
    is ClientException.Unauthorized -> 401
    else -> null
}

fun Throwable.errorCode(): String? = when (val root = generateSequence(this) { it.cause }.firstOrNull { it is ClientException }) {
    is ClientException.Api -> root.code ?: "HTTP_${root.status}"
    is ClientException.Unauthorized -> "UNAUTHENTICATED"
    is ClientException.Network -> "NETWORK"
    is ClientException.InvalidInput -> "INVALID_INPUT"
    is ClientException.Serialization -> "SERIALIZATION"
    else -> null
}

fun Throwable.isAuthFailure(): Boolean {
    val status = httpStatus()
    return status == 401 || status == 403
}

fun Throwable.toUiMessage(): String {
    if (isCancellation()) throw this as? CancellationException ?: CancellationException(message)
    for (cause in generateSequence(this) { it.cause }) {
        when (cause) {
            is ClientException.Api -> return cause.detail
            is ClientException.Unauthorized -> return cause.detail
            is ClientException.Network -> return cause.detail
            is ClientException.InvalidInput -> return cause.detail
            is ClientException.Serialization -> return cause.detail
            is UnknownHostException -> return "No internet connection."
            is SocketTimeoutException -> return "Request timed out."
            is ConnectException,
            is SocketException,
            is EOFException -> return "Connection lost. Please check your network."
        }
    }
    return when (this) {
        is IOException -> message ?: "Connection lost."
        else -> message ?: "Something went wrong."
    }
}

suspend inline fun <T> runCoreCatching(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (ce: CancellationException) {
    throw ce
} catch (ce: ClientException.Cancelled) {
    throw CancellationException(ce.message)
} catch (t: Throwable) {
    Result.failure(t)
}

fun normalizeWorkspaceUri(raw: String?): String {
    val trimmed = raw?.trim().orEmpty().trimEnd('/')
    if (trimmed.isEmpty()) return ""
    if (trimmed == clientConstants.localDefaultWorkspace) {
        return clientConstants.cloudDefaultWorkspace
    }
    return trimmed
}

fun artifactDisplayName(path: String): String {
    if (path.startsWith("content://")) {
        val fragment = path.substringAfter("#name=", "")
        if (fragment.isNotEmpty()) return fragment
    }
    val base = pathBasename(path)
    return base.ifEmpty { "File" }
}

fun UserEventDto.threadIdOrNull(): String? = when (val p = payload) {
    is UserEventPayload.ThreadCreated -> p.thread.id
    is UserEventPayload.ThreadUpdated -> p.thread.id
    is UserEventPayload.ThreadDeleted -> p.threadId
    is UserEventPayload.RunStarted -> p.threadId
    is UserEventPayload.RunFinished -> p.threadId
    is UserEventPayload.BlockStarted -> p.threadId
    is UserEventPayload.BlockDelta -> p.threadId
    is UserEventPayload.BlockFinished -> p.threadId
    is UserEventPayload.WorkedItemStarted -> p.threadId
    is UserEventPayload.WorkedItemDelta -> p.threadId
    is UserEventPayload.WorkedItemFinished -> p.threadId
    is UserEventPayload.InteractionRequired -> p.threadId
    is UserEventPayload.InteractionResolved -> p.threadId
    is UserEventPayload.UsageUpdated -> p.threadId
    is UserEventPayload.CompactionStarted -> p.threadId
    is UserEventPayload.CompactionFinished -> p.threadId
    is UserEventPayload.StatusUpdated -> p.threadId
    is UserEventPayload.BudgetUpdated,
    is UserEventPayload.WorkspaceFilesChanged,
    is UserEventPayload.WorkspaceDeleted,
    UserEventPayload.ResyncRequired,
    UserEventPayload.Heartbeat -> null
}
