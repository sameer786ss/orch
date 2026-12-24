package com.orch.app.data

import android.content.ContentResolver
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.core.net.toUri
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.ViewerKind
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.util.Locale
import java.util.UUID

sealed interface ArtifactContent {
    data class Image(val file: File, val modifiedAt: Long = file.lastModified()) : ArtifactContent
    data class Pdf(val file: File, val modifiedAt: Long = file.lastModified()) : ArtifactContent
    data class Text(val text: String, val truncated: Boolean, val markdown: Boolean) : ArtifactContent
    data object DownloadOnly : ArtifactContent
}

sealed interface ArtifactState {
    data object Hidden : ArtifactState
    data class Loading(val name: String, val path: String) : ArtifactState
    data class Failed(val name: String, val path: String, val message: String) : ArtifactState
    data class Ready(
        val name: String,
        val path: String,
        val mime: String,
        val sizeBytes: Long?,
        val content: ArtifactContent,
        val sourceKey: String = path,
        val workspace: String = ""
    ) : ArtifactState
}

class ArtifactLoader(
    private val core: CoreBridge,
    cacheDir: File,
    private val resolver: ContentResolver? = null
) {
    private val root = File(cacheDir, "artifacts")
    private val tempDir = File(cacheDir, "artifacts_tmp")
    private val cacheMutex = Mutex()
    private var cacheEpoch = 0L
    @Volatile
    private var initialized = false
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun clear() {
        cleanupScope.launch {
            cacheMutex.withLock {
                cacheEpoch += 1
                root.deleteRecursively()
                root.mkdirs()
                initialized = true
            }
        }
    }

    fun clearNow() {
        root.deleteRecursively()
        tempDir.deleteRecursively()
        initialized = false
    }

    fun shutdown() {
        cleanupScope.cancel()
        clearNow()
    }

    suspend fun invalidate(workspace: String, path: String) = withContext(Dispatchers.IO) {
        cacheMutex.withLock {
            cacheEpoch += 1
            if (!root.exists()) return@withLock
            val normWorkspace = normalizeWorkspacePath(workspace)
            val wsDir = File(root, workspaceDirName(normWorkspace))
            if (path == ".") {
                if (wsDir.exists()) wsDir.deleteRecursively()
            } else {
                val fileDir = File(wsDir, fileDirName(path))
                if (fileDir.exists()) fileDir.deleteRecursively()
            }
        }
    }

    private fun ensureRootLocked() {
        if (!initialized) {
            if (!root.exists()) root.mkdirs()
            initialized = true
        }
    }

    suspend fun load(workspace: String, path: String): ArtifactState.Ready = withContext(Dispatchers.IO) {
        val name = artifactDisplayName(path)
        if (path.startsWith("content://")) {
            val rawUri = path.substringBefore("#name=").toUri()
            val contentMime = resolver?.getType(rawUri)
            val file = copyContentUri(rawUri, path, name)
            return@withContext readyFromLocalFile(file, name, name, path, contentMime)
        }

        val normWorkspace = normalizeWorkspacePath(workspace)
        val extension = extractFileExtension(name)
        val mime = resolveFileMime(extension)
        val guessedKind = classifyKind(extension, mime)
        if (guessedKind != ViewerKind.TEXT && guessedKind != ViewerKind.MARKDOWN) {
            return@withContext buildRemoteBinaryOrMediaReady(
                kind = guessedKind,
                workspace = normWorkspace,
                path = path,
                displayPath = path,
                name = name,
                mime = mime,
                sizeBytes = null
            )
        }

        val textResp = core.api.readFileContent(normWorkspace, path)
        val displayPath = textResp.path.ifBlank { path }
        val resolvedMime = textResp.mime.ifBlank { mime }
        if (textResp.viewerKind != ViewerKind.TEXT && textResp.viewerKind != ViewerKind.MARKDOWN) {
            return@withContext buildRemoteBinaryOrMediaReady(
                kind = textResp.viewerKind,
                workspace = normWorkspace,
                path = path,
                displayPath = displayPath,
                name = name,
                mime = resolvedMime,
                sizeBytes = textResp.sizeBytes
            )
        }
        if (textResp.isBinary) {
            return@withContext ArtifactState.Ready(name, displayPath, resolvedMime, textResp.sizeBytes, ArtifactContent.DownloadOnly, path, normWorkspace)
        }
        val contentText = textResp.content.orEmpty()
        val bytes = if (textResp.truncated) textResp.sizeBytes else contentText.encodeToByteArray().size.toLong()
        ArtifactState.Ready(
            name = name,
            path = displayPath,
            mime = resolvedMime,
            sizeBytes = bytes,
            content = ArtifactContent.Text(
                text = contentText,
                truncated = textResp.truncated,
                markdown = textResp.viewerKind == ViewerKind.MARKDOWN
            ),
            sourceKey = path,
            workspace = normWorkspace
        )
    }

    private suspend fun buildRemoteBinaryOrMediaReady(
        kind: ViewerKind,
        workspace: String,
        path: String,
        displayPath: String,
        name: String,
        mime: String,
        sizeBytes: Long?
    ): ArtifactState.Ready = when (kind) {
        ViewerKind.IMAGE -> {
            val file = cachedOrFetch(workspace, path, name)
            ArtifactState.Ready(name, displayPath, mime, file.length(), ArtifactContent.Image(file), path, workspace)
        }
        ViewerKind.PDF -> {
            val file = cachedOrFetch(workspace, path, name)
            ArtifactState.Ready(name, displayPath, "application/pdf", file.length(), ArtifactContent.Pdf(file), path, workspace)
        }
        ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> ArtifactState.Ready(
            name = name,
            path = displayPath,
            mime = mime,
            sizeBytes = sizeBytes,
            content = ArtifactContent.DownloadOnly,
            sourceKey = path,
            workspace = workspace
        )
        ViewerKind.TEXT, ViewerKind.MARKDOWN -> error("Unexpected text kind")
    }

    private fun classifyKind(extension: String, mime: String): ViewerKind {
        val lowerMime = mime.lowercase(Locale.ROOT)
        return when {
            extension in OrchConstants.MARKDOWN_EXTENSIONS || lowerMime.startsWith("text/markdown") -> ViewerKind.MARKDOWN
            extension in OrchConstants.TEXT_EXTENSIONS -> ViewerKind.TEXT
            extension in OrchConstants.PDF_EXTENSIONS || lowerMime == "application/pdf" -> ViewerKind.PDF
            extension in OrchConstants.IMAGE_VIEWER_EXTENSIONS || lowerMime.startsWith("image/") -> ViewerKind.IMAGE
            extension in OrchConstants.VIDEO_EXTENSIONS || lowerMime.startsWith("video/") -> ViewerKind.VIDEO
            extension in OrchConstants.AUDIO_EXTENSIONS || lowerMime.startsWith("audio/") -> ViewerKind.AUDIO
            extension in OrchConstants.BINARY_EXTENSIONS -> ViewerKind.BINARY
            else -> ViewerKind.TEXT
        }
    }

    private fun readyFromLocalFile(
        file: File,
        name: String,
        displayPath: String,
        sourceKey: String,
        mimeOverride: String? = null
    ): ArtifactState.Ready {
        val extension = extractFileExtension(name)
        val mime = resolveFileMime(extension, mimeOverride)
        val kind = classifyKind(extension, mime)
        return when (kind) {
            ViewerKind.IMAGE -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = mime,
                sizeBytes = file.length(),
                content = ArtifactContent.Image(file),
                sourceKey = sourceKey
            )
            ViewerKind.PDF -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = "application/pdf",
                sizeBytes = file.length(),
                content = ArtifactContent.Pdf(file),
                sourceKey = sourceKey
            )
            ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = mime,
                sizeBytes = file.length(),
                content = ArtifactContent.DownloadOnly,
                sourceKey = sourceKey
            )
            ViewerKind.TEXT, ViewerKind.MARKDOWN -> {
                val maxBytes = OrchConstants.MAX_TEXT_FILE_BYTES.toInt()
                val totalLen = file.length()
                val truncated = totalLen > maxBytes
                val rawBytes = file.inputStream().use { input ->
                    val limit = totalLen.coerceAtMost(maxBytes.toLong()).toInt()
                    val buf = ByteArray(limit)
                    var read = 0
                    while (read < limit) {
                        val n = input.read(buf, read, limit - read)
                        if (n <= 0) break
                        read += n
                    }
                    if (read == limit) buf else buf.copyOf(read)
                }
                val scanLimit = minOf(rawBytes.size, 8192)
                var isBin = false
                for (i in 0 until scanLimit) {
                    if (rawBytes[i] == 0.toByte()) {
                        isBin = true
                        break
                    }
                }
                if (isBin) {
                    ArtifactState.Ready(name, displayPath, mime, totalLen, ArtifactContent.DownloadOnly, sourceKey)
                } else {
                    val safeLen = if (truncated) utf8SafeLength(rawBytes) else rawBytes.size
                    ArtifactState.Ready(
                        name = name,
                        path = displayPath,
                        mime = mime,
                        sizeBytes = totalLen,
                        content = ArtifactContent.Text(
                            text = String(rawBytes, 0, safeLen, Charsets.UTF_8),
                            truncated = truncated,
                            markdown = kind == ViewerKind.MARKDOWN
                        ),
                        sourceKey = sourceKey
                    )
                }
            }
        }
    }

    private fun utf8SafeLength(bytes: ByteArray): Int {
        if (bytes.isEmpty()) return 0
        var idx = bytes.size - 1
        var continuations = 0
        while (idx >= 0 && (bytes[idx].toInt() and 0xC0) == 0x80 && continuations < 3) {
            idx -= 1
            continuations += 1
        }
        if (idx < 0) return bytes.size
        val lead = bytes[idx].toInt() and 0xFF
        val expectedLen = when {
            lead < 0x80 -> 1
            (lead and 0xE0) == 0xC0 -> 2
            (lead and 0xF0) == 0xE0 -> 3
            (lead and 0xF8) == 0xF0 -> 4
            else -> return bytes.size
        }
        val actualLen = bytes.size - idx
        return if (actualLen < expectedLen) idx else bytes.size
    }

    private suspend fun copyContentUri(uri: Uri, key: String, name: String): File =
        writeAndCommit("local-uri", key, name) { partial ->
            val activeResolver = resolver ?: throw apiError(404, "Unable to open $name.")
            val input: InputStream = activeResolver.openInputStream(uri)
                ?: throw apiError(404, "Unable to read $name.")
            input.use { src ->
                partial.outputStream().use { dst -> src.copyTo(dst) }
            }
        }

    suspend fun download(workspace: String, path: String, name: String): File =
        withContext(Dispatchers.IO) {
            when {
                path.startsWith("content://") -> {
                    val rawUri = path.substringBefore("#name=")
                    copyContentUri(rawUri.toUri(), path, name)
                }
                else -> cachedOrFetch(normalizeWorkspacePath(workspace), path, name)
            }
        }

    private suspend fun cachedOrFetch(workspace: String, path: String, name: String): File {
        val existing = cacheMutex.withLock {
            ensureRootLocked()
            targetFileLocked(workspace, path, name).takeIf { it.isFile }
        }
        return existing ?: writeAndCommit(workspace, path, name) { partial ->
            core.fileBinaryToFile(workspace, path, partial.absolutePath)
        }
    }

    private fun workspaceDirName(workspace: String): String =
        UUID.nameUUIDFromBytes(workspace.toByteArray(Charsets.UTF_8)).toString()

    private fun fileDirName(path: String): String {
        val key = if (path.startsWith("content://")) "local-uri|$path" else normalizeFilePath(path)
        return UUID.nameUUIDFromBytes(key.toByteArray(Charsets.UTF_8)).toString()
    }

    private fun targetFileLocked(workspace: String, path: String, name: String): File {
        val wsFolder = if (path.startsWith("content://")) "local-uri" else workspaceDirName(normalizeWorkspacePath(workspace))
        val dir = File(File(root, wsFolder), fileDirName(path)).apply { mkdirs() }
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return File(dir, safe)
    }

    private suspend fun writeAndCommit(
        workspace: String,
        path: String,
        name: String,
        writer: suspend (File) -> Unit
    ): File {
        val epoch = cacheMutex.withLock {
            ensureRootLocked()
            tempDir.mkdirs()
            cacheEpoch
        }
        val safeName = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        val partial = File(tempDir, "$safeName.${UUID.randomUUID()}.part")
        try {
            writer(partial)
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
        return cacheMutex.withLock {
            if (cacheEpoch != epoch) {
                partial
            } else {
                ensureRootLocked()
                val file = targetFileLocked(workspace, path, name)
                if (file.exists()) file.delete()
                if (!partial.renameTo(file)) {
                    partial.copyTo(file, overwrite = true)
                    partial.delete()
                }
                file
            }
        }
    }

    private companion object {
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
    }
}

fun normalizeWorkspacePath(workspacePath: String?): String {
    val trimmed = workspacePath?.trim().orEmpty()
    return if (trimmed.length > 1) trimmed.trimEnd('/') else trimmed
}

fun normalizeFilePath(path: String): String =
    path.trim().removePrefix("./").trimStart('/')

fun artifactDisplayName(path: String): String = when {
    path.startsWith("content://") -> Uri.decode(path.substringAfter("#name=", "file")).ifBlank { "file" }
    else -> path.trimEnd('/').substringAfterLast('/').ifEmpty { "file" }
}

fun extractFileExtension(name: String): String {
    val base = name.substringAfterLast('/').substringAfterLast('\\')
    val dot = base.lastIndexOf('.')
    return if (dot in 1 until base.lastIndex) base.substring(dot + 1).lowercase(Locale.ROOT) else ""
}

fun resolveFileMime(extension: String, overrideMime: String? = null): String {
    val codeMime = OrchConstants.CODE_MIME_TYPES[extension]
    if (codeMime != null) return codeMime
    if (!overrideMime.isNullOrBlank()) return overrideMime
    val osMime = if (extension.isNotEmpty()) {
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
    } else {
        null
    }
    return when {
        !osMime.isNullOrBlank() -> osMime
        extension in OrchConstants.MARKDOWN_EXTENSIONS -> "text/markdown"
        extension in OrchConstants.TEXT_EXTENSIONS -> "text/plain"
        else -> "application/octet-stream"
    }
}
