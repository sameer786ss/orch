package com.orch.app.data

import android.content.ContentResolver
import android.net.Uri
import android.util.LruCache
import android.webkit.MimeTypeMap
import androidx.core.net.toUri
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.ToolDiffSummaryDto
import com.orch.app.protocol.ViewerKind
import com.orch.app.protocol.apiError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

sealed interface ArtifactContent {
    data class Image(val file: File) : ArtifactContent
    data class Pdf(val file: File) : ArtifactContent
    data class Text(val text: String, val truncated: Boolean, val markdown: Boolean) : ArtifactContent
    data class Diff(val document: FileDiffDocumentDto, val summary: ToolDiffSummaryDto) : ArtifactContent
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
    private val uploadRoot = File(cacheDir, "uploads")
    private val fsLock = Any()
    private val initialized = AtomicBoolean(false)
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inflightUploads = ConcurrentHashMap<String, Deferred<File?>>()
    private val diffCache = LruCache<String, FileDiffDocumentDto>(MAX_DIFF_CACHE)

    fun putDiff(toolCallId: String, doc: FileDiffDocumentDto) {
        synchronized(diffCache) {
            diffCache.put(toolCallId, doc)
        }
    }

    fun putDiffs(diffs: Map<String, FileDiffDocumentDto>) {
        if (diffs.isEmpty()) return
        synchronized(diffCache) {
            diffs.forEach { (id, doc) -> diffCache.put(id, doc) }
        }
    }

    fun clear() {
        inflightUploads.values.forEach { it.cancel() }
        inflightUploads.clear()
        synchronized(diffCache) { diffCache.evictAll() }
        cleanupScope.launch {
            synchronized(fsLock) {
                root.deleteRecursively()
                root.mkdirs()
                initialized.set(true)
            }
        }
    }

    fun shutdown() {
        inflightUploads.values.forEach { it.cancel() }
        inflightUploads.clear()
        synchronized(diffCache) { diffCache.evictAll() }
        cleanupScope.cancel()
    }

    fun invalidate(workspace: String, path: String) {
        cleanupScope.launch {
            synchronized(fsLock) {
                if (!root.exists()) return@synchronized
                if (path == ".") {
                    root.deleteRecursively()
                    root.mkdirs()
                } else {
                    val normalized = normalizeFilePath(path)
                    for (candidate in listOf(path, normalized, "/$normalized")) {
                        val folder = UUID.nameUUIDFromBytes("$workspace|$candidate".toByteArray()).toString()
                        val dir = File(root, folder)
                        if (dir.exists()) dir.deleteRecursively()
                    }
                }
            }
        }
    }

    private fun ensureRoot() {
        if (initialized.compareAndSet(false, true)) {
            synchronized(fsLock) {
                if (!root.exists()) root.mkdirs()
                if (!uploadRoot.exists()) uploadRoot.mkdirs()
            }
        }
    }

    fun cacheUploadFile(workspace: String, uploadKey: String, source: File) {
        ensureRoot()
        val dest = uploadFile(workspace, uploadKey)
        if (dest.isFile && dest.length() > 0L) return
        cleanupScope.launch {
            runCatching {
                val partial = File(dest.parentFile, "${dest.name}.${UUID.randomUUID()}.part")
                source.inputStream().use { input ->
                    partial.outputStream().use { output -> input.copyTo(output) }
                }
                if (!partial.renameTo(dest)) {
                    partial.delete()
                }
            }
        }
    }

    suspend fun loadUploadFile(workspace: String, uploadKey: String): File? = withContext(Dispatchers.IO) {
        ensureRoot()
        val dest = uploadFile(workspace, uploadKey)
        if (dest.isFile && dest.length() > 0L) return@withContext dest

        val cacheKey = "$workspace|$uploadKey"
        var created: Deferred<File?>? = null
        val job = inflightUploads.computeIfAbsent(cacheKey) {
            val deferred = cleanupScope.async {
                val partial = File(dest.parentFile, "${dest.name}.${UUID.randomUUID()}.part")
                try {
                    core.downloadUploadToFile(workspace, uploadKey, partial.absolutePath)
                    if (!partial.isFile || partial.length() == 0L) {
                        partial.delete()
                        null
                    } else if (!partial.renameTo(dest)) {
                        partial.delete()
                        if (dest.isFile && dest.length() > 0L) dest else null
                    } else {
                        dest
                    }
                } catch (t: Throwable) {
                    OrchSentry.captureError(
                        t,
                        area = "artifact",
                        action = "download_upload",
                        extras = mapOf("workspace" to workspace)
                    )
                    partial.delete()
                    null
                }
            }
            created = deferred
            deferred
        }
        created?.invokeOnCompletion {
            inflightUploads.remove(cacheKey, job)
        }
        job.await()
    }

    private fun uploadFile(workspace: String, uploadKey: String): File {
        val folder = UUID.nameUUIDFromBytes("$workspace|$uploadKey".toByteArray()).toString()
        val name = artifactDisplayName("upload://$uploadKey")
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return synchronized(fsLock) {
            File(File(uploadRoot, folder).apply { mkdirs() }, safe)
        }
    }

    suspend fun loadDiffDocument(sessionId: String, toolCallId: String): FileDiffDocumentDto =
        withContext(Dispatchers.IO) {
            synchronized(diffCache) { diffCache.get(toolCallId) }?.let { return@withContext it }
            val loaded = core.api.sessionDiff(id = sessionId, toolCallId = toolCallId)
            putDiff(toolCallId, loaded)
            loaded
        }

    suspend fun loadDiff(sessionId: String, summary: ToolDiffSummaryDto): ArtifactState.Ready =
        withContext(Dispatchers.IO) {
            val document = loadDiffDocument(sessionId, summary.id)
            val baseName = artifactDisplayName(summary.path)
            ArtifactState.Ready(
                name = "$baseName (diff)",
                path = summary.path,
                mime = "text/x-diff",
                sizeBytes = null,
                content = ArtifactContent.Diff(document = document, summary = summary),
                sourceKey = "diff://${summary.id}"
            )
        }

    suspend fun load(workspace: String, path: String): ArtifactState.Ready = withContext(Dispatchers.IO) {
        ensureRoot()
        val name = artifactDisplayName(path)
        if (path.startsWith("upload://")) {
            val uploadKey = path.removePrefix("upload://")
            val file = loadUploadFile(workspace, uploadKey) ?: throw apiError(404, "Unable to load $name.")
            return@withContext readyFromLocalFile(file, name, name, path)
        }
        if (path.startsWith("content://")) {
            val rawUri = path.substringBefore("#name=").toUri()
            val file = copyContentUri(rawUri, path, name)
            val contentMime = resolver?.getType(rawUri)
            return@withContext readyFromLocalFile(file, name, name, path, contentMime)
        }

        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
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

    private fun classifyKind(extension: String, mime: String): ViewerKind = when {
        extension in OrchConstants.IMAGE_VIEWER_EXTENSIONS || mime.startsWith("image/") -> ViewerKind.IMAGE
        extension in OrchConstants.PDF_EXTENSIONS || mime == "application/pdf" -> ViewerKind.PDF
        extension in OrchConstants.VIDEO_EXTENSIONS || mime.startsWith("video/") -> ViewerKind.VIDEO
        extension in OrchConstants.AUDIO_EXTENSIONS || mime.startsWith("audio/") -> ViewerKind.AUDIO
        extension in OrchConstants.BINARY_EXTENSIONS -> ViewerKind.BINARY
        extension in OrchConstants.MARKDOWN_EXTENSIONS -> ViewerKind.MARKDOWN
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
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
            ?: mimeOverride
            ?: "application/octet-stream"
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

    private fun copyContentUri(uri: Uri, key: String, name: String): File {
        val activeResolver = resolver ?: throw apiError(404, "Unable to open $name.")
        val file = target("local-uri", key, name)
        if (file.isFile && file.length() > 0L) return file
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
        synchronized(fsLock) {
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
            ensureRoot()
            when {
                path.startsWith("upload://") -> {
                    val uploadKey = path.removePrefix("upload://")
                    loadUploadFile(workspace, uploadKey) ?: throw apiError(404, "Unable to download $name.")
                }
                path.startsWith("content://") -> {
                    val rawUri = path.substringBefore("#name=")
                    copyContentUri(rawUri.toUri(), path, name)
                }
                else -> cachedOrFetch(workspace, path, name)
            }
        }

    private suspend fun cachedOrFetch(workspace: String, path: String, name: String): File =
        target(workspace, path, name).takeIf { it.isFile && it.length() > 0L } ?: fetch(workspace, path, name)

    private fun target(workspace: String, path: String, name: String): File {
        val folder = UUID.nameUUIDFromBytes("$workspace|$path".toByteArray()).toString()
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return synchronized(fsLock) {
            File(File(root, folder).apply { mkdirs() }, safe)
        }
    }

    private suspend fun fetch(workspace: String, path: String, name: String): File {
        val file = target(workspace, path, name)
        val partial = File(file.parentFile, "${file.name}.${UUID.randomUUID()}.part")
        try {
            core.fileBinaryToFile(workspace, path, partial.absolutePath)
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
        synchronized(fsLock) {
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
        const val MAX_DIFF_CACHE = 128
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
    }
}

private val UPLOAD_UUID_PREFIX = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}-")

fun normalizeFilePath(path: String): String =
    path.trim().removePrefix("./").trimStart('/')

fun artifactDisplayName(path: String): String = when {
    path.startsWith("upload://") -> {
        val raw = path.removePrefix("upload://").substringAfterLast('/')
        raw.replace(UPLOAD_UUID_PREFIX, "").ifBlank { "file" }
    }
    path.startsWith("content://") -> Uri.decode(path.substringAfter("#name=", "file")).ifBlank { "file" }
    else -> path.trimEnd('/').substringAfterLast('/').ifEmpty { "file" }
}
