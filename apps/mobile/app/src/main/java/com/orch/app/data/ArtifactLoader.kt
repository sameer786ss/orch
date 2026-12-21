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
    data class Image(val file: File) : ArtifactContent
    data class Pdf(val file: File) : ArtifactContent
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
            if (path == ".") {
                root.deleteRecursively()
                root.mkdirs()
            } else {
                val key = cacheKey(workspace, path)
                val folder = UUID.nameUUIDFromBytes(key.toByteArray(Charsets.UTF_8)).toString()
                val dir = File(root, folder)
                if (dir.exists()) dir.deleteRecursively()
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
        val mime = resolveMime(extension, null)
        when (classifyKind(extension, mime)) {
            ViewerKind.IMAGE -> {
                val file = cachedOrFetch(normWorkspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = ArtifactContent.Image(file),
                    sourceKey = path,
                    workspace = normWorkspace
                )
            }
            ViewerKind.PDF -> {
                val file = cachedOrFetch(normWorkspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = "application/pdf",
                    sizeBytes = file.length(),
                    content = ArtifactContent.Pdf(file),
                    sourceKey = path,
                    workspace = normWorkspace
                )
            }
            ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> ArtifactState.Ready(
                name = name,
                path = path,
                mime = mime,
                sizeBytes = null,
                content = ArtifactContent.DownloadOnly,
                sourceKey = path,
                workspace = normWorkspace
            )
            ViewerKind.TEXT, ViewerKind.MARKDOWN -> {
                val textResp = core.api.readFileContent(normWorkspace, path)
                val displayPath = textResp.path.ifBlank { path }
                val resolvedMime = textResp.mime.ifBlank { mime }
                when (textResp.viewerKind) {
                    ViewerKind.IMAGE -> {
                        val file = cachedOrFetch(normWorkspace, path, name)
                        ArtifactState.Ready(name, displayPath, resolvedMime, file.length(), ArtifactContent.Image(file), path, normWorkspace)
                    }
                    ViewerKind.PDF -> {
                        val file = cachedOrFetch(normWorkspace, path, name)
                        ArtifactState.Ready(name, displayPath, "application/pdf", file.length(), ArtifactContent.Pdf(file), path, normWorkspace)
                    }
                    ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> {
                        ArtifactState.Ready(name, displayPath, resolvedMime, textResp.sizeBytes, ArtifactContent.DownloadOnly, path, normWorkspace)
                    }
                    ViewerKind.TEXT, ViewerKind.MARKDOWN -> {
                        if (textResp.isBinary) {
                            ArtifactState.Ready(name, displayPath, resolvedMime, textResp.sizeBytes, ArtifactContent.DownloadOnly, path, normWorkspace)
                        } else {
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
                    }
                }
            }
        }
    }

    private fun extractFileExtension(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\')
        val dot = base.lastIndexOf('.')
        return if (dot in 1 until base.lastIndex) base.substring(dot + 1).lowercase(Locale.ROOT) else ""
    }

    private fun resolveMime(extension: String, overrideMime: String?): String {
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
        val mime = resolveMime(extension, mimeOverride)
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
        var len = bytes.size
        while (len > 0 && (bytes[len - 1].toInt() and 0xC0) == 0x80) {
            len -= 1
        }
        if (len > 0 && (bytes[len - 1].toInt() and 0xC0) == 0xC0) {
            len -= 1
        }
        return len
    }

    private suspend fun copyContentUri(uri: Uri, key: String, name: String): File {
        val activeResolver = resolver ?: throw apiError(404, "Unable to open $name.")
        val (file, epoch) = cacheMutex.withLock {
            ensureRootLocked()
            targetFileLocked("local-uri", key, name) to cacheEpoch
        }
        val partial = File(file.parentFile, "${file.name}.${UUID.randomUUID()}.part")
        try {
            val input: InputStream = activeResolver.openInputStream(uri)
                ?: throw apiError(404, "Unable to read $name.")
            input.use { src ->
                partial.outputStream().use { dst -> src.copyTo(dst) }
            }
        } catch (t: Throwable) {
            partial.delete()
            throw t
        }
        cacheMutex.withLock {
            if (cacheEpoch != epoch) {
                return partial
            }
            file.parentFile?.mkdirs()
            if (!partial.renameTo(file)) {
                partial.delete()
                error("Unable to cache $name.")
            }
        }
        return file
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
            targetFileLocked(workspace, path, name).takeIf { it.isFile && it.length() > 0L }
        }
        return existing ?: fetch(workspace, path, name)
    }

    private fun cacheKey(workspace: String, path: String): String = when {
        path.startsWith("content://") -> "local-uri|$path"
        else -> "${normalizeWorkspacePath(workspace)}|${normalizeFilePath(path)}"
    }

    private fun targetFileLocked(workspace: String, path: String, name: String): File {
        val folder = UUID.nameUUIDFromBytes(cacheKey(workspace, path).toByteArray(Charsets.UTF_8)).toString()
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return File(File(root, folder).apply { mkdirs() }, safe)
    }

    private suspend fun fetch(workspace: String, path: String, name: String): File {
        val (file, epoch) = cacheMutex.withLock {
            ensureRootLocked()
            targetFileLocked(workspace, path, name) to cacheEpoch
        }
        val partial = File(file.parentFile, "${file.name}.${UUID.randomUUID()}.part")
        try {
            core.fileBinaryToFile(workspace, path, partial.absolutePath)
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
        cacheMutex.withLock {
            if (cacheEpoch != epoch) {
                return partial
            }
            file.parentFile?.mkdirs()
            if (!partial.renameTo(file)) {
                partial.delete()
                error("Unable to store ${file.name}.")
            }
        }
        return file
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
