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
        val sourceKey: String = path
    ) : ArtifactState
}

class ArtifactLoader(
    private val core: CoreBridge,
    cacheDir: File,
    private val resolver: ContentResolver? = null
) {
    private val root = File(cacheDir, "artifacts")
    private val cacheMutex = Mutex()
    @Volatile
    private var initialized = false
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun clear() {
        cleanupScope.launch {
            cacheMutex.withLock {
                root.deleteRecursively()
                root.mkdirs()
                initialized = true
            }
        }
    }

    fun shutdown() {
        cleanupScope.cancel()
    }

    suspend fun invalidate(workspace: String, path: String) = withContext(Dispatchers.IO) {
        cacheMutex.withLock {
            if (!root.exists()) return@withLock
            if (path == ".") {
                root.deleteRecursively()
                root.mkdirs()
            } else {
                val normalized = normalizeFilePath(path)
                val folder = UUID.nameUUIDFromBytes("$workspace|$normalized".toByteArray()).toString()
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
            val file = copyContentUri(rawUri, path, name)
            val contentMime = resolver?.getType(rawUri)
            return@withContext readyFromLocalFile(file, name, name, path, contentMime)
        }

        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = resolveMime(extension, MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension))
        when (classifyKind(extension, mime)) {
            ViewerKind.IMAGE -> {
                val file = cachedOrFetch(workspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = ArtifactContent.Image(file),
                    sourceKey = path
                )
            }
            ViewerKind.PDF -> {
                val file = cachedOrFetch(workspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = "application/pdf",
                    sizeBytes = file.length(),
                    content = ArtifactContent.Pdf(file),
                    sourceKey = path
                )
            }
            ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> ArtifactState.Ready(
                name = name,
                path = path,
                mime = mime,
                sizeBytes = null,
                content = ArtifactContent.DownloadOnly,
                sourceKey = path
            )
            ViewerKind.TEXT, ViewerKind.MARKDOWN -> {
                val textResp = core.api.readFileContent(workspace, path)
                val displayPath = textResp.path.ifBlank { path }
                val resolvedMime = textResp.mime.ifBlank { mime }
                when (textResp.viewerKind) {
                    ViewerKind.IMAGE -> {
                        val file = cachedOrFetch(workspace, path, name)
                        ArtifactState.Ready(name, displayPath, resolvedMime, file.length(), ArtifactContent.Image(file), path)
                    }
                    ViewerKind.PDF -> {
                        val file = cachedOrFetch(workspace, path, name)
                        ArtifactState.Ready(name, displayPath, "application/pdf", file.length(), ArtifactContent.Pdf(file), path)
                    }
                    ViewerKind.BINARY, ViewerKind.VIDEO, ViewerKind.AUDIO -> {
                        ArtifactState.Ready(name, displayPath, resolvedMime, textResp.sizeBytes, ArtifactContent.DownloadOnly, path)
                    }
                    ViewerKind.TEXT, ViewerKind.MARKDOWN -> {
                        if (textResp.isBinary) {
                            ArtifactState.Ready(name, displayPath, resolvedMime, textResp.sizeBytes, ArtifactContent.DownloadOnly, path)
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
                                sourceKey = path
                            )
                        }
                    }
                }
            }
        }
    }

    private fun resolveMime(extension: String, fallbackMime: String?): String = when {
        fallbackMime != null && fallbackMime.isNotBlank() -> fallbackMime
        extension in OrchConstants.MARKDOWN_EXTENSIONS -> "text/markdown"
        extension in OrchConstants.TEXT_EXTENSIONS -> "text/plain"
        else -> "application/octet-stream"
    }

    private fun classifyKind(extension: String, mime: String): ViewerKind = when {
        extension in OrchConstants.MARKDOWN_EXTENSIONS -> ViewerKind.MARKDOWN
        extension in OrchConstants.TEXT_EXTENSIONS -> ViewerKind.TEXT
        extension in OrchConstants.IMAGE_VIEWER_EXTENSIONS || mime.startsWith("image/") -> ViewerKind.IMAGE
        extension in OrchConstants.PDF_EXTENSIONS || mime == "application/pdf" -> ViewerKind.PDF
        extension in OrchConstants.VIDEO_EXTENSIONS || mime.startsWith("video/") -> ViewerKind.VIDEO
        extension in OrchConstants.AUDIO_EXTENSIONS || mime.startsWith("audio/") -> ViewerKind.AUDIO
        extension in OrchConstants.BINARY_EXTENSIONS -> ViewerKind.BINARY
        else -> ViewerKind.TEXT
    }

    private fun readyFromLocalFile(
        file: File,
        name: String,
        displayPath: String,
        sourceKey: String,
        mimeOverride: String? = null
    ): ArtifactState.Ready {
        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = resolveMime(
            extension,
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: mimeOverride
        )
        return when (classifyKind(extension, mime)) {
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
                val maxBytes = MAX_TEXT_PREVIEW_BYTES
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
                val isBin = rawBytes.take(8192).any { it == 0.toByte() }
                if (isBin) {
                    ArtifactState.Ready(name, displayPath, mime, totalLen, ArtifactContent.DownloadOnly, sourceKey)
                } else {
                    ArtifactState.Ready(
                        name = name,
                        path = displayPath,
                        mime = mime,
                        sizeBytes = totalLen,
                        content = ArtifactContent.Text(
                            text = rawBytes.toString(Charsets.UTF_8),
                            truncated = truncated,
                            markdown = extension in OrchConstants.MARKDOWN_EXTENSIONS
                        ),
                        sourceKey = sourceKey
                    )
                }
            }
        }
    }

    private suspend fun copyContentUri(uri: Uri, key: String, name: String): File {
        val activeResolver = resolver ?: throw apiError(404, "Unable to open $name.")
        val file = cacheMutex.withLock {
            ensureRootLocked()
            val targetFile = targetFileLocked("local-uri", key, name)
            if (targetFile.isFile && targetFile.length() > 0L) return targetFile
            targetFile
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
                else -> cachedOrFetch(workspace, path, name)
            }
        }

    private suspend fun cachedOrFetch(workspace: String, path: String, name: String): File {
        val existing = cacheMutex.withLock {
            ensureRootLocked()
            targetFileLocked(workspace, path, name).takeIf { it.isFile && it.length() > 0L }
        }
        return existing ?: fetch(workspace, path, name)
    }

    private fun targetFileLocked(workspace: String, path: String, name: String): File {
        val keyPath = if (path.startsWith("content://")) path else normalizeFilePath(path)
        val folder = UUID.nameUUIDFromBytes("$workspace|$keyPath".toByteArray()).toString()
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return File(File(root, folder).apply { mkdirs() }, safe)
    }

    private suspend fun fetch(workspace: String, path: String, name: String): File {
        val file = cacheMutex.withLock {
            ensureRootLocked()
            targetFileLocked(workspace, path, name)
        }
        val partial = File(file.parentFile, "${file.name}.${UUID.randomUUID()}.part")
        try {
            core.fileBinaryToFile(workspace, path, partial.absolutePath)
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
        cacheMutex.withLock {
            file.parentFile?.mkdirs()
            if (!partial.renameTo(file)) {
                partial.delete()
                error("Unable to store ${file.name}.")
            }
        }
        return file
    }

    private companion object {
        const val MAX_TEXT_PREVIEW_BYTES = 512 * 1024
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
    }
}

fun normalizeFilePath(path: String): String =
    path.trim().removePrefix("./").trimStart('/')

fun artifactDisplayName(path: String): String = when {
    path.startsWith("content://") -> Uri.decode(path.substringAfter("#name=", "file")).ifBlank { "file" }
    else -> path.trimEnd('/').substringAfterLast('/').ifEmpty { "file" }
}
