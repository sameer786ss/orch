package com.orch.app.data

import android.content.ContentResolver
import android.net.Uri
import android.webkit.MimeTypeMap
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ToolDiffSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

sealed interface ArtifactContent {
    data class Pdf(val file: File) : ArtifactContent
    data class Image(val file: File) : ArtifactContent
    data class Svg(val file: File, val text: String, val truncated: Boolean) : ArtifactContent
    data class Html(val text: String, val truncated: Boolean) : ArtifactContent
    data class Table(
        val headers: List<String>,
        val rows: List<List<String>>,
        val rawText: String,
        val truncated: Boolean
    ) : ArtifactContent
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
    private val diffCache = ConcurrentHashMap<String, FileDiffDocument>()

    fun clear() {
        inflightBlobs.values.forEach { it.cancel() }
        inflightBlobs.clear()
        diffCache.clear()
        cleanupScope.launch {
            synchronized(fsLock) {
                root.deleteRecursively()
                root.mkdirs()
                initialized.set(true)
            }
        }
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
        val part = File(blobRoot, "${dest.name}.part")
        runCatching {
            source.copyTo(part, overwrite = true)
            if (!part.renameTo(dest)) {
                part.delete()
            }
        }
    }

    suspend fun loadBlobFile(blobId: String): File? = withContext(Dispatchers.IO) {
        if (blobId.isBlank()) return@withContext null
        ensureRoot()
        val dest = blobFile(blobId)
        if (dest.isFile && dest.length() > 0) return@withContext dest

        val job = inflightBlobs.computeIfAbsent(blobId) {
            cleanupScope.async(Dispatchers.IO) {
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
                } finally {
                    inflightBlobs.remove(blobId)
                }
            }
        }
        job.await()
    }

    private fun blobFile(blobId: String): File {
        val safe = blobId.replace(UNSAFE, "_").take(128).ifEmpty { "blob" }
        return File(blobRoot, safe)
    }

    suspend fun loadDiffDocument(blobId: String): FileDiffDocument = withContext(Dispatchers.IO) {
        diffCache[blobId]?.let { return@withContext it }
        val file = loadBlobFile(blobId) ?: throw ApiError(404, "Diff payload is unavailable.")
        val raw = file.readText(Charsets.UTF_8)
        val decoded = OrchJson.decodeFromString<FileDiffDocument>(raw)
        if (diffCache.size >= MAX_DIFF_CACHE) {
            diffCache.clear()
        }
        diffCache[blobId] = decoded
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
            val rawUri = path.substringBefore("#name=")
            val file = copyContentUri(Uri.parse(rawUri), path, name)
            return@withContext readyFromFile(file, name, name, path)
        }

        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        target(workspace, path, name).delete()
        when {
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
            extension in RASTER_IMAGES -> {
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
            extension == "svg" -> {
                val file = fetch(workspace, path, name)
                readySvg(file, name, path, path)
            }
            else -> {
                val text = try {
                    core.fileText(workspace, path)
                } catch (failure: Throwable) {
                    val apiError = failure.toApiError()
                    if (apiError.status == 400 && apiError.message.contains("binary", ignoreCase = true)) {
                        val file = runCatching { fetch(workspace, path, name) }.getOrNull()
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
                val bytes = if (text.truncated) null else text.content.toByteArray().size.toLong()
                val content = buildTextArtifactContent(extension, text.content, text.truncated)
                ArtifactState.Ready(
                    name = name,
                    path = displayPath,
                    mime = mime,
                    sizeBytes = bytes,
                    content = content,
                    sourceKey = path
                )
            }
        }
    }

    private fun readyFromFile(file: File, name: String, displayPath: String, sourceKey: String): ArtifactState.Ready {
        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        return when {
            isPdfFile(file, extension, mime) -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = "application/pdf",
                sizeBytes = file.length(),
                content = ArtifactContent.Pdf(file),
                sourceKey = sourceKey
            )
            extension in RASTER_IMAGES -> ArtifactState.Ready(
                name = name,
                path = displayPath,
                mime = mime,
                sizeBytes = file.length(),
                content = ArtifactContent.Image(file),
                sourceKey = sourceKey
            )
            extension == "svg" -> readySvg(file, name, displayPath, sourceKey)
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
                        content = buildTextArtifactContent(extension, str, truncated),
                        sourceKey = sourceKey
                    )
                }
            }
        }
    }

    private fun readySvg(file: File, name: String, displayPath: String, sourceKey: String): ArtifactState.Ready {
        val totalLen = file.length()
        val truncated = totalLen > MAX_TEXT_PREVIEW_BYTES
        val rawText = file.inputStream().use {
            it.readNBytesCompat(totalLen.coerceAtMost(MAX_TEXT_PREVIEW_BYTES.toLong()).toInt()).toString(Charsets.UTF_8)
        }
        return ArtifactState.Ready(
            name = name,
            path = displayPath,
            mime = "image/svg+xml",
            sizeBytes = totalLen,
            content = ArtifactContent.Svg(file, rawText, truncated),
            sourceKey = sourceKey
        )
    }

    private fun buildTextArtifactContent(extension: String, text: String, truncated: Boolean): ArtifactContent =
        when (extension) {
            "csv", "tsv" -> {
                val delimiter = if (extension == "tsv") '\t' else ','
                val parsed = parseDelimitedTable(text, delimiter)
                if (parsed.first.isNotEmpty() || parsed.second.isNotEmpty()) {
                    ArtifactContent.Table(
                        headers = parsed.first,
                        rows = parsed.second,
                        rawText = text,
                        truncated = truncated
                    )
                } else {
                    ArtifactContent.Text(text = text, truncated = truncated, markdown = false)
                }
            }
            "html", "htm" -> ArtifactContent.Html(text = text, truncated = truncated)
            else -> ArtifactContent.Text(
                text = text,
                truncated = truncated,
                markdown = extension == "md" || extension == "markdown"
            )
        }

    private fun copyContentUri(uri: Uri, key: String, name: String): File {
        val cr = resolver ?: throw ApiError(-1, "Unable to read $name.")
        val file = target("local", key, name)
        if (file.isFile && file.length() > 0) return file
        val partial = File(file.parentFile, file.name + ".part")
        cr.openInputStream(uri)?.use { src ->
            partial.outputStream().use { dst -> src.copyTo(dst) }
        } ?: throw ApiError(-1, "Unable to read $name.")
        file.delete()
        check(partial.renameTo(file)) { "Unable to store ${file.name}." }
        return file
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
            when {
                path.startsWith("blob://") -> {
                    val blobId = path.removePrefix("blob://").substringBefore('/')
                    loadBlobFile(blobId) ?: throw ApiError(404, "Unable to download $name.")
                }
                path.startsWith("content://") -> {
                    val rawUri = path.substringBefore("#name=")
                    copyContentUri(Uri.parse(rawUri), path, name)
                }
                else -> target(workspace, path, name).takeIf { it.isFile && it.length() > 0 } ?: fetch(workspace, path, name)
            }
        }

    private fun target(workspace: String, path: String, name: String): File {
        val folder = UUID.nameUUIDFromBytes("$workspace|$path".toByteArray()).toString()
        val safe = name.replace(UNSAFE, "_").trim('.').take(100).ifEmpty { "file" }
        return File(File(root, folder).apply { mkdirs() }, safe)
    }

    private suspend fun fetch(workspace: String, path: String, name: String): File {
        val file = target(workspace, path, name)
        val partial = File(file.parentFile, file.name + ".part")
        try {
            core.fileBinaryToFile(workspace, path, partial.absolutePath)
        } catch (failure: Throwable) {
            partial.delete()
            throw failure
        }
        file.delete()
        check(partial.renameTo(file)) { "Unable to store ${file.name}." }
        return file
    }

    private companion object {
        const val MAX_TEXT_PREVIEW_BYTES = 512 * 1024
        const val MAX_TABLE_ROWS = 500
        const val MAX_DIFF_CACHE = 64
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
        val RASTER_IMAGES = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "heic", "heif", "avif")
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

        fun parseDelimitedTable(text: String, delimiter: Char): Pair<List<String>, List<List<String>>> {
            val allRows = ArrayList<List<String>>()
            var currentRow = ArrayList<String>()
            val cell = StringBuilder()
            var inQuotes = false
            var i = 0
            val n = text.length
            while (i < n && allRows.size <= MAX_TABLE_ROWS) {
                val c = text[i]
                when {
                    inQuotes -> {
                        if (c == '"') {
                            if (i + 1 < n && text[i + 1] == '"') {
                                cell.append('"')
                                i += 2
                                continue
                            } else {
                                inQuotes = false
                            }
                        } else {
                            cell.append(c)
                        }
                    }
                    c == '"' && cell.isEmpty() -> inQuotes = true
                    c == delimiter -> {
                        currentRow.add(cell.toString().trim())
                        cell.setLength(0)
                    }
                    c == '\r' || c == '\n' -> {
                        if (c == '\r' && i + 1 < n && text[i + 1] == '\n') i++
                        currentRow.add(cell.toString().trim())
                        cell.setLength(0)
                        if (currentRow.any { it.isNotEmpty() }) {
                            allRows.add(currentRow)
                        }
                        currentRow = ArrayList()
                    }
                    else -> cell.append(c)
                }
                i++
            }
            if (cell.isNotEmpty() || currentRow.isNotEmpty()) {
                currentRow.add(cell.toString().trim())
                if (currentRow.any { it.isNotEmpty() }) {
                    allRows.add(currentRow)
                }
            }
            if (allRows.isEmpty()) return emptyList<String>() to emptyList()
            val cols = allRows.maxOf { it.size }
            val normalized = allRows.map { row ->
                if (row.size == cols) row else row + List(cols - row.size) { "" }
            }
            return normalized.first() to normalized.drop(1)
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
