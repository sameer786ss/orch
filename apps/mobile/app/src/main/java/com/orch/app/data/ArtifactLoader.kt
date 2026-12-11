package com.orch.app.data

import android.content.ContentResolver
import android.net.Uri
import android.util.LruCache
import android.webkit.MimeTypeMap
import androidx.core.net.toUri
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ToolDiffSummary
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
    data class Diff(val document: FileDiffDocument, val summary: ToolDiffSummary) : ArtifactContent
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
    private val blobRoot = File(cacheDir, "blobs")
    private val fsLock = Any()
    private val initialized = AtomicBoolean(false)
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inflightBlobs = ConcurrentHashMap<String, Deferred<File?>>()
    private val diffCache = LruCache<String, FileDiffDocument>(MAX_DIFF_CACHE)

    fun clear() {
        inflightBlobs.values.forEach { it.cancel() }
        inflightBlobs.clear()
        diffCache.evictAll()
        cleanupScope.launch {
            synchronized(fsLock) {
                root.deleteRecursively()
                root.mkdirs()
                initialized.set(true)
            }
        }
    }

    fun shutdown() {
        inflightBlobs.values.forEach { it.cancel() }
        inflightBlobs.clear()
        diffCache.evictAll()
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
                root.deleteRecursively()
                root.mkdirs()
                blobRoot.mkdirs()
            }
        } else if (!root.exists() || !blobRoot.exists()) {
            synchronized(fsLock) {
                root.mkdirs()
                blobRoot.mkdirs()
            }
        }
    }

    fun cacheBlobFromFile(blobId: String, source: File) {
        if (blobId.isBlank() || !source.isFile) return
        ensureRoot()
        val dest = blobFile(blobId)
        if (dest.isFile && dest.length() > 0) return
        val part = File(blobRoot, "${dest.name}.${UUID.randomUUID()}.part")
        runCatching {
            source.copyTo(part, overwrite = true)
            if (!part.renameTo(dest)) {
                part.delete()
            }
        }.onFailure {
            part.delete()
        }
    }

    suspend fun loadBlobFile(blobId: String): File? = withContext(Dispatchers.IO) {
        if (blobId.isBlank()) return@withContext null
        ensureRoot()
        val dest = blobFile(blobId)
        if (dest.isFile && dest.length() > 0) return@withContext dest

        var created: Deferred<File?>? = null
        val job = inflightBlobs.computeIfAbsent(blobId) {
            val deferred = cleanupScope.async(Dispatchers.IO) {
                val partial = File(blobRoot, "${dest.name}.${UUID.randomUUID()}.part")
                try {
                    core.downloadBlobToFile(blobId, partial.absolutePath)
                    if (dest.isFile && dest.length() > 0) {
                        partial.delete()
                        dest
                    } else if (partial.renameTo(dest)) {
                        dest
                    } else {
                        partial.delete()
                        null
                    }
                } catch (_: Throwable) {
                    partial.delete()
                    null
                }
            }
            created = deferred
            deferred
        }
        created?.invokeOnCompletion {
            inflightBlobs.remove(blobId, job)
        }
        job.await()
    }

    private fun blobFile(blobId: String): File {
        val safe = blobId.replace(UNSAFE, "_").take(128).ifEmpty { "blob" }
        return File(blobRoot, safe)
    }

    suspend fun loadDiffDocument(blobId: String): FileDiffDocument = withContext(Dispatchers.IO) {
        diffCache.get(blobId)?.let { return@withContext it }
        val file = loadBlobFile(blobId) ?: throw ApiError(404, "Diff payload is unavailable.")
        val raw = file.readText(Charsets.UTF_8)
        val decoded = OrchJson.decodeFromString<FileDiffDocument>(raw)
        diffCache.put(blobId, decoded)
        decoded
    }

    suspend fun loadDiff(summary: ToolDiffSummary): ArtifactState.Ready = withContext(Dispatchers.IO) {
        val document = loadDiffDocument(summary.blobId)
        val baseName = artifactDisplayName(summary.path)
        ArtifactState.Ready(
            name = "$baseName (diff)",
            path = summary.path,
            mime = "text/x-diff",
            sizeBytes = null,
            content = ArtifactContent.Diff(document = document, summary = summary),
            sourceKey = "diff://${summary.blobId}"
        )
    }

    suspend fun load(workspace: String, path: String): ArtifactState.Ready = withContext(Dispatchers.IO) {
        ensureRoot()
        val name = artifactDisplayName(path)
        if (path.startsWith("blob://")) {
            val blobId = path.removePrefix("blob://").substringBefore('/')
            val file = loadBlobFile(blobId) ?: throw ApiError(404, "Unable to load $name.")
            return@withContext readyFromFile(file, name, name, path)
        }
        if (path.startsWith("content://")) {
            val rawUri = path.substringBefore("#name=").toUri()
            val file = copyContentUri(rawUri, path, name)
            val contentMime = resolver?.getType(rawUri)
            return@withContext readyFromFile(file, name, name, path, contentMime)
        }

        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        when {
            extension in IMAGE_EXTENSIONS || mime.startsWith("image/") -> {
                val file = fetch(workspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = ArtifactContent.Image(file),
                    sourceKey = path
                )
            }
            extension in DOWNLOAD_ONLY -> ArtifactState.Ready(
                name = name,
                path = path,
                mime = mime,
                sizeBytes = null,
                content = ArtifactContent.DownloadOnly,
                sourceKey = path
            )
            extension == "pdf" -> {
                val file = fetch(workspace, path, name)
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = "application/pdf",
                    sizeBytes = file.length(),
                    content = ArtifactContent.Pdf(file),
                    sourceKey = path
                )
            }
            else -> {
                val text = try {
                    core.fileText(workspace, path)
                } catch (failure: Throwable) {
                    val apiError = failure.toApiError()
                    if (apiError.status == 400 && apiError.message.contains("binary", ignoreCase = true)) {
                        val file = runCatchingSuspend { fetch(workspace, path, name) }.getOrNull()
                        if (file != null && isPdfFile(file, extension, mime)) {
                            return@withContext ArtifactState.Ready(
                                name = name,
                                path = path,
                                mime = "application/pdf",
                                sizeBytes = file.length(),
                                content = ArtifactContent.Pdf(file),
                                sourceKey = path
                            )
                        }
                        return@withContext ArtifactState.Ready(
                            name = name,
                            path = path,
                            mime = mime,
                            sizeBytes = file?.length(),
                            content = ArtifactContent.DownloadOnly,
                            sourceKey = path
                        )
                    }
                    throw failure
                }
                val displayPath = text.path.ifBlank { path }
                val bytes = if (text.truncated) null else utf8ByteLength(text.content)
                ArtifactState.Ready(
                    name = name,
                    path = displayPath,
                    mime = mime,
                    sizeBytes = bytes,
                    content = ArtifactContent.Text(
                        text = text.content,
                        truncated = text.truncated,
                        markdown = extension == "md" || extension == "markdown"
                    ),
                    sourceKey = path
                )
            }
        }
    }

    private fun readyFromFile(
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
        return when {
            extension in IMAGE_EXTENSIONS || mime.startsWith("image/") -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = mime,
                sizeBytes = file.length(),
                content = ArtifactContent.Image(file),
                sourceKey = sourceKey
            )
            isPdfFile(file, extension, mime) -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = "application/pdf",
                sizeBytes = file.length(),
                content = ArtifactContent.Pdf(file),
                sourceKey = sourceKey
            )
            extension in DOWNLOAD_ONLY -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = mime,
                sizeBytes = file.length(),
                content = ArtifactContent.DownloadOnly,
                sourceKey = sourceKey
            )
            else -> {
                val maxBytes = MAX_TEXT_PREVIEW_BYTES
                val totalLen = file.length()
                val truncated = totalLen > maxBytes
                val rawBytes = file.inputStream().use { input ->
                    val limit = totalLen.coerceAtMost(maxBytes.toLong()).toInt()
                    input.readNBytesCompat(limit)
                }
                if (looksBinary(rawBytes)) {
                    ArtifactState.Ready(
                        name = name,
                        path = displayPath,
                        mime = mime,
                        sizeBytes = totalLen,
                        content = ArtifactContent.DownloadOnly,
                        sourceKey = sourceKey
                    )
                } else {
                    val str = rawBytes.toString(Charsets.UTF_8)
                    ArtifactState.Ready(
                        name = name,
                        path = displayPath,
                        mime = mime,
                        sizeBytes = totalLen,
                        content = ArtifactContent.Text(
                            text = str,
                            truncated = truncated,
                            markdown = extension == "md" || extension == "markdown"
                        ),
                        sourceKey = sourceKey
                    )
                }
            }
        }
    }

    private fun copyContentUri(uri: Uri, key: String, name: String): File {
        val cr = resolver ?: throw ApiError(-1, "Unable to read $name.")
        val file = target("local", key, name)
        if (file.isFile && file.length() > 0) return file
        val partial = File(file.parentFile, "${file.name}.${UUID.randomUUID()}.part")
        try {
            cr.openInputStream(uri)?.use { src ->
                partial.outputStream().use { dst -> src.copyTo(dst) }
            } ?: throw ApiError(-1, "Unable to read $name.")
            if (!partial.renameTo(file)) {
                partial.delete()
                if (!file.isFile || file.length() <= 0) {
                    error("Unable to store ${file.name}.")
                }
            }
            return file
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
    }

    private fun isPdfFile(file: File, extension: String, mime: String): Boolean {
        if (extension == "pdf" || mime.equals("application/pdf", ignoreCase = true)) return true
        if (!file.isFile || file.length() < 5L) return false
        return runCatching {
            file.inputStream().use { input ->
                val header = ByteArray(5)
                input.read(header) == 5 &&
                    header[0] == '%'.code.toByte() &&
                    header[1] == 'P'.code.toByte() &&
                    header[2] == 'D'.code.toByte() &&
                    header[3] == 'F'.code.toByte() &&
                    header[4] == '-'.code.toByte()
            }
        }.getOrDefault(false)
    }

    private fun looksBinary(bytes: ByteArray): Boolean {
        val sample = bytes.size.coerceAtMost(8192)
        for (i in 0 until sample) {
            if (bytes[i] == 0.toByte()) return true
        }
        return false
    }

    suspend fun download(workspace: String, path: String, name: String): File =
        withContext(Dispatchers.IO) {
            ensureRoot()
            when {
                path.startsWith("blob://") -> {
                    val blobId = path.removePrefix("blob://").substringBefore('/')
                    loadBlobFile(blobId) ?: throw ApiError(404, "Unable to download $name.")
                }
                path.startsWith("content://") -> {
                    val rawUri = path.substringBefore("#name=")
                    copyContentUri(rawUri.toUri(), path, name)
                }
                else -> target(workspace, path, name).takeIf { it.isFile && it.length() > 0 } ?: fetch(workspace, path, name)
            }
        }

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
        const val MAX_DIFF_CACHE = 64
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
        val IMAGE_EXTENSIONS = setOf(
            "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "ico", "avif", "svg"
        )
        val DOWNLOAD_ONLY = setOf(
            "doc", "docx", "docm", "dotx", "dotm",
            "xls", "xlsx", "xlsm", "xlsb", "xltx", "xltm",
            "ppt", "pptx", "pptm", "potx", "ppsx",
            "odt", "ods", "odp", "rtf",
            "pages", "numbers", "key",
            "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar",
            "jar", "apk", "aab", "dex", "class", "so", "dll", "exe", "bin", "dmg", "iso",
            "mp3", "wav", "ogg", "flac", "aac", "m4a", "mp4", "mov", "mkv", "avi", "webm"
        )

        fun utf8ByteLength(value: String): Long {
            var count = 0L
            var i = 0
            val len = value.length
            while (i < len) {
                val c = value[i].code
                when {
                    c < 0x80 -> count += 1L
                    c < 0x800 -> count += 2L
                    c in 0xD800..0xDBFF && i + 1 < len && value[i + 1].code in 0xDC00..0xDFFF -> {
                        count += 4L
                        i += 1
                    }
                    else -> count += 3L
                }
                i += 1
            }
            return count
        }

        fun InputStream.readNBytesCompat(limit: Int): ByteArray {
            val buf = ByteArray(limit)
            var read = 0
            while (read < limit) {
                val n = read(buf, read, limit - read)
                if (n <= 0) break
                read += n
            }
            return if (read == limit) buf else buf.copyOf(read)
        }
    }
}

fun normalizeFilePath(path: String): String =
    path.trim().removePrefix("./").trimStart('/')

fun artifactDisplayName(path: String): String = when {
    path.startsWith("blob://") -> Uri.decode(path.removePrefix("blob://").substringAfter('/', "file")).ifBlank { "file" }
    path.startsWith("content://") -> Uri.decode(path.substringAfter("#name=", "file")).ifBlank { "file" }
    else -> path.trimEnd('/').substringAfterLast('/').ifEmpty { "file" }
}
