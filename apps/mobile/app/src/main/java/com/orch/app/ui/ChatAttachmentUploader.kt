package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.CoreBridge
import com.orch.app.protocol.AttachmentRefDto
import com.orch.app.protocol.ClientLimitsDto
import com.orch.app.protocol.apiError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

data class PendingAttachment(
    val uri: Uri,
    val name: String,
    val size: Long,
    val isImage: Boolean
)

class ChatAttachmentUploader(
    private val core: CoreBridge,
    private val artifactLoader: ArtifactLoader,
    private val resolver: ContentResolver,
    private val uploadDir: File
) {
    fun describe(uri: Uri, activeLimits: ClientLimitsDto): PendingAttachment? = runCatching {
        var name = uri.lastPathSegment ?: "file"
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0) cursor.getString(nameIndex)?.let { name = it }
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
            }
        }
        if (size < 0) size = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        if (size < 0) resolver.openInputStream(uri)?.use { } ?: return null
        val mime = resolver.getType(uri)?.lowercase() ?: ""
        val ext = name.substringAfterLast('.', "").lowercase()
        val isImage = activeLimits.imageExtensions.any { it.equals(ext, ignoreCase = true) } || mime.startsWith("image/")
        PendingAttachment(uri, name, size.coerceAtLeast(0), isImage)
    }.getOrNull()

    suspend fun upload(
        workspaceUri: String,
        sessionId: String,
        items: List<PendingAttachment>,
        activeLimits: ClientLimitsDto,
    ): List<AttachmentRefDto> {
        if (items.isEmpty()) return emptyList()
        return withContext(Dispatchers.IO) {
            uploadDir.mkdirs()
            var totalBytes = 0L
            val out = ArrayList<AttachmentRefDto>(items.size)
            val buffer = ByteArray(UPLOAD_BUFFER_BYTES)
            for (item in items) {
                val tempFile = File(uploadDir, "up-${UUID.randomUUID()}.bin")
                try {
                    val input = resolver.openInputStream(item.uri)
                        ?: throw apiError(-1, "Unable to read ${item.name}.")
                    var fileBytes = 0L
                    input.use { src ->
                        tempFile.outputStream().use { dst ->
                            while (true) {
                                val read = src.read(buffer)
                                if (read <= 0) break
                                fileBytes += read
                                if (fileBytes > activeLimits.maxAttachmentFileBytes) {
                                    throw apiError(413, "${item.name} exceeds the file size limit.")
                                }
                                totalBytes += read
                                if (totalBytes > activeLimits.maxAttachmentTotalBytes) {
                                    throw apiError(413, "Attachments exceed the total size limit.")
                                }
                                dst.write(buffer, 0, read)
                            }
                        }
                    }
                    val ext = item.name.substringAfterLast('.', "").lowercase()
                    val mimeType = resolver.getType(item.uri)?.takeIf { it.isNotBlank() }
                        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                        ?: "application/octet-stream"
                    val ref = core.uploadFile(workspaceUri, sessionId, tempFile.absolutePath, mimeType, item.name)
                    artifactLoader.cacheUploadFile(workspaceUri, ref.uploadKey, tempFile)
                    out += ref
                } finally {
                    runCatching { tempFile.delete() }
                }
            }
            out
        }
    }

    private companion object {
        const val UPLOAD_BUFFER_BYTES = 64 * 1024
    }
}
