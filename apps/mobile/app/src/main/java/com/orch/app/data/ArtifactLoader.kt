package com.orch.app.data

import android.content.ContentResolver
import android.net.Uri
import android.util.Xml
import android.webkit.MimeTypeMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.xmlpull.v1.XmlPullParser
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipFile

data class SheetTable(
    val name: String,
    val headers: List<String>,
    val rows: List<List<String>>
)

sealed interface DocxBlock {
    data class Heading(val text: String, val level: Int) : DocxBlock
    data class Paragraph(val text: String, val isListItem: Boolean = false) : DocxBlock
    data class Table(val rows: List<List<String>>) : DocxBlock
}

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
    data class Docx(val blocks: List<DocxBlock>, val file: File) : ArtifactContent
    data class Spreadsheet(val sheets: List<SheetTable>, val file: File) : ArtifactContent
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
    private val blobRoot = File(cacheDir, "blobs")
    private val fsLock = Any()
    private val initialized = AtomicBoolean(false)
    private val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inflightBlobs = ConcurrentHashMap<String, Deferred<File?>>()

    fun clear() {
        inflightBlobs.values.forEach { it.cancel() }
        inflightBlobs.clear()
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
                    val normalized = path.trim().removePrefix("./").trimStart('/')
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

    suspend fun load(workspace: String, path: String): ArtifactState.Ready = withContext(Dispatchers.IO) {
        ensureRoot()
        if (path.startsWith("blob://")) {
            val rest = path.removePrefix("blob://")
            val blobId = rest.substringBefore('/')
            val name = Uri.decode(rest.substringAfter('/', "file")).ifBlank { "file" }
            val file = loadBlobFile(blobId) ?: throw ApiError(404, "Unable to load $name.")
            return@withContext readyFromFile(file, name, name, path)
        }
        if (path.startsWith("content://")) {
            val rawUri = path.substringBefore("#name=")
            val name = Uri.decode(path.substringAfter("#name=", "file")).ifBlank { "file" }
            val file = copyContentUri(Uri.parse(rawUri), path, name)
            return@withContext readyFromFile(file, name, name, path)
        }

        val name = path.trimEnd('/').substringAfterLast('/').ifEmpty { "file" }
        val extension = name.substringAfterLast('.', "").lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
        target(workspace, path, name).delete()
        when {
            extension == "docx" -> {
                val file = fetch(workspace, path, name)
                val blocks = runCatching { parseDocxFile(file) }.getOrDefault(emptyList())
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = if (blocks.isNotEmpty()) ArtifactContent.Docx(blocks, file) else ArtifactContent.DownloadOnly,
                    sourceKey = path
                )
            }
            extension == "xlsx" -> {
                val file = fetch(workspace, path, name)
                val sheets = runCatching { parseXlsxFile(file) }.getOrDefault(emptyList())
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = if (sheets.isNotEmpty()) ArtifactContent.Spreadsheet(sheets, file) else ArtifactContent.DownloadOnly,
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
                val maxBytes = MAX_TEXT_PREVIEW_BYTES
                val totalLen = file.length()
                val truncated = totalLen > maxBytes
                val rawText = file.inputStream().use { input ->
                    val limit = totalLen.coerceAtMost(maxBytes.toLong()).toInt()
                    input.readNBytesCompat(limit).toString(Charsets.UTF_8)
                }
                ArtifactState.Ready(
                    name = name,
                    path = path,
                    mime = "image/svg+xml",
                    sizeBytes = totalLen,
                    content = ArtifactContent.Svg(file, rawText, truncated),
                    sourceKey = path
                )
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
            extension == "svg" -> {
                val totalLen = file.length()
                val truncated = totalLen > MAX_TEXT_PREVIEW_BYTES
                val rawText = file.inputStream().use {
                    it.readNBytesCompat(totalLen.coerceAtMost(MAX_TEXT_PREVIEW_BYTES.toLong()).toInt()).toString(Charsets.UTF_8)
                }
                ArtifactState.Ready(
                    name = name,
                    path = displayPath,
                    mime = "image/svg+xml",
                    sizeBytes = totalLen,
                    content = ArtifactContent.Svg(file, rawText, truncated),
                    sourceKey = sourceKey
                )
            }
            extension == "docx" -> {
                val blocks = runCatching { parseDocxFile(file) }.getOrDefault(emptyList())
                ArtifactState.Ready(
                    name = name,
                    path = displayPath,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = if (blocks.isNotEmpty()) ArtifactContent.Docx(blocks, file) else ArtifactContent.DownloadOnly,
                    sourceKey = sourceKey
                )
            }
            extension == "xlsx" -> {
                val sheets = runCatching { parseXlsxFile(file) }.getOrDefault(emptyList())
                ArtifactState.Ready(
                    name = name,
                    path = displayPath,
                    mime = mime,
                    sizeBytes = file.length(),
                    content = if (sheets.isNotEmpty()) ArtifactContent.Spreadsheet(sheets, file) else ArtifactContent.DownloadOnly,
                    sourceKey = sourceKey
                )
            }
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
        val UNSAFE = Regex("[^A-Za-z0-9._-]")
        val RASTER_IMAGES = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "heic", "heif", "avif")
        val DOWNLOAD_ONLY = setOf(
            "doc", "xls", "xlsm", "pptx", "ppt", "odt", "ods", "odp", "rtf",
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

        fun parseDocxFile(file: File): List<DocxBlock> {
            ZipFile(file).use { zip ->
                val entry = zip.getEntry("word/document.xml") ?: return emptyList()
                zip.getInputStream(entry).use { stream ->
                    val parser = Xml.newPullParser()
                    parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                    parser.setInput(stream, "UTF-8")

                    val blocks = ArrayList<DocxBlock>()
                    var inTable = false
                    var tableRows = ArrayList<List<String>>()
                    var currentRow = ArrayList<String>()
                    var currentCell = StringBuilder()
                    var inParagraph = false
                    var paraText = StringBuilder()
                    var paraStyle: String? = null
                    var isList = false

                    var event = parser.eventType
                    while (event != XmlPullParser.END_DOCUMENT) {
                        val tag = parser.name?.substringAfterLast(':') ?: ""
                        when (event) {
                            XmlPullParser.START_TAG -> when (tag) {
                                "tbl" -> {
                                    inTable = true
                                    tableRows = ArrayList()
                                }
                                "tr" -> if (inTable) currentRow = ArrayList()
                                "tc" -> if (inTable) currentCell = StringBuilder()
                                "p" -> {
                                    inParagraph = true
                                    paraText = StringBuilder()
                                    paraStyle = null
                                    isList = false
                                }
                                "pStyle" -> if (inParagraph) {
                                    paraStyle = parser.getAttributeValue(null, "w:val")
                                        ?: parser.getAttributeValue(null, "val")
                                }
                                "numPr" -> if (inParagraph) isList = true
                                "t" -> {
                                    val txt = parser.nextText()
                                    if (inTable) {
                                        currentCell.append(txt)
                                    } else if (inParagraph) {
                                        paraText.append(txt)
                                    }
                                }
                                "tab" -> if (inParagraph) paraText.append("    ")
                                "br", "cr" -> if (inParagraph) paraText.append('\n')
                            }
                            XmlPullParser.END_TAG -> when (tag) {
                                "tc" -> if (inTable) {
                                    currentRow.add(currentCell.toString().trim())
                                }
                                "tr" -> if (inTable && currentRow.isNotEmpty()) {
                                    tableRows.add(currentRow)
                                }
                                "tbl" -> if (inTable) {
                                    inTable = false
                                    if (tableRows.isNotEmpty()) {
                                        blocks.add(DocxBlock.Table(tableRows))
                                    }
                                }
                                "p" -> if (inParagraph) {
                                    inParagraph = false
                                    if (inTable) {
                                        if (currentCell.isNotEmpty()) currentCell.append(' ')
                                    } else {
                                        val clean = paraText.toString().trim()
                                        if (clean.isNotEmpty()) {
                                            val styleLower = paraStyle?.lowercase().orEmpty()
                                            val headingLevel = when {
                                                styleLower.startsWith("heading") -> styleLower.removePrefix("heading").trim().toIntOrNull()
                                                styleLower == "title" -> 1
                                                styleLower == "subtitle" -> 2
                                                else -> null
                                            }
                                            if (headingLevel != null) {
                                                blocks.add(DocxBlock.Heading(clean, headingLevel.coerceIn(1, 6)))
                                            } else {
                                                blocks.add(DocxBlock.Paragraph(clean, isListItem = isList))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        event = parser.next()
                    }
                    return blocks
                }
            }
        }

        fun parseXlsxFile(file: File): List<SheetTable> {
            ZipFile(file).use { zip ->
                val sharedStrings = ArrayList<String>()
                zip.getEntry("xl/sharedStrings.xml")?.let { sstEntry ->
                    zip.getInputStream(sstEntry).use { stream ->
                        val parser = Xml.newPullParser()
                        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                        parser.setInput(stream, "UTF-8")
                        var inSi = false
                        val sb = StringBuilder()
                        var ev = parser.eventType
                        while (ev != XmlPullParser.END_DOCUMENT) {
                            val tag = parser.name?.substringAfterLast(':') ?: ""
                            if (ev == XmlPullParser.START_TAG && tag == "si") {
                                inSi = true
                                sb.setLength(0)
                            } else if (ev == XmlPullParser.START_TAG && tag == "t" && inSi) {
                                sb.append(parser.nextText())
                            } else if (ev == XmlPullParser.END_TAG && tag == "si" && inSi) {
                                inSi = false
                                sharedStrings.add(sb.toString())
                            }
                            ev = parser.next()
                        }
                    }
                }

                val sheetNames = ArrayList<String>()
                zip.getEntry("xl/workbook.xml")?.let { wbEntry ->
                    zip.getInputStream(wbEntry).use { stream ->
                        val parser = Xml.newPullParser()
                        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                        parser.setInput(stream, "UTF-8")
                        var ev = parser.eventType
                        while (ev != XmlPullParser.END_DOCUMENT) {
                            val tag = parser.name?.substringAfterLast(':') ?: ""
                            if (ev == XmlPullParser.START_TAG && tag == "sheet") {
                                val name = parser.getAttributeValue(null, "name") ?: "Sheet ${sheetNames.size + 1}"
                                sheetNames.add(name)
                            }
                            ev = parser.next()
                        }
                    }
                }

                val sheetEntries = zip.entries().asSequence()
                    .filter { !it.isDirectory && it.name.startsWith("xl/worksheets/sheet") && it.name.endsWith(".xml") }
                    .sortedBy { it.name.removePrefix("xl/worksheets/sheet").removeSuffix(".xml").toIntOrNull() ?: Int.MAX_VALUE }
                    .toList()

                val tables = ArrayList<SheetTable>()
                sheetEntries.forEachIndexed { idx, entry ->
                    val rows = ArrayList<List<String>>()
                    zip.getInputStream(entry).use { stream ->
                        val parser = Xml.newPullParser()
                        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                        parser.setInput(stream, "UTF-8")
                        var currentRow = ArrayList<String>()
                        var cellType: String? = null
                        var cellValue = ""
                        var cellColIndex = 0
                        var ev = parser.eventType
                        while (ev != XmlPullParser.END_DOCUMENT && rows.size <= MAX_TABLE_ROWS) {
                            val tag = parser.name?.substringAfterLast(':') ?: ""
                            when (ev) {
                                XmlPullParser.START_TAG -> when (tag) {
                                    "row" -> currentRow = ArrayList()
                                    "c" -> {
                                        cellType = parser.getAttributeValue(null, "t")
                                        val ref = parser.getAttributeValue(null, "r").orEmpty()
                                        cellColIndex = columnRefToIndex(ref, currentRow.size)
                                        cellValue = ""
                                    }
                                    "v", "t" -> cellValue += parser.nextText()
                                }
                                XmlPullParser.END_TAG -> when (tag) {
                                    "c" -> {
                                        while (currentRow.size < cellColIndex) currentRow.add("")
                                        val resolved = if (cellType == "s") {
                                            val sstIdx = cellValue.trim().toIntOrNull()
                                            if (sstIdx != null && sstIdx in sharedStrings.indices) sharedStrings[sstIdx] else cellValue
                                        } else {
                                            cellValue
                                        }
                                        currentRow.add(resolved.trim())
                                    }
                                    "row" -> if (currentRow.any { it.isNotEmpty() }) {
                                        rows.add(currentRow)
                                    }
                                }
                            }
                            ev = parser.next()
                        }
                    }
                    if (rows.isNotEmpty()) {
                        val maxCols = rows.maxOf { it.size }
                        val normalized = rows.map { r -> if (r.size == maxCols) r else r + List(maxCols - r.size) { "" } }
                        tables.add(
                            SheetTable(
                                name = sheetNames.getOrElse(idx) { "Sheet ${idx + 1}" },
                                headers = normalized.first(),
                                rows = normalized.drop(1)
                            )
                        )
                    }
                }
                return tables
            }
        }

        fun columnRefToIndex(ref: String, fallback: Int): Int {
            var col = 0
            var hasLetters = false
            for (ch in ref) {
                if (ch in 'A'..'Z') {
                    hasLetters = true
                    col = col * 26 + (ch - 'A' + 1)
                } else if (ch in 'a'..'z') {
                    hasLetters = true
                    col = col * 26 + (ch - 'a' + 1)
                } else {
                    break
                }
            }
            return if (hasLetters && col > 0) (col - 1).coerceAtMost(128) else fallback
        }
    }
}
