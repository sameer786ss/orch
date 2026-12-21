package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Base64OutputStream
import android.webkit.MimeTypeMap
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.AttachmentInput
import com.orch.app.protocol.model.ClientLimits
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.Locale

data class PendingAttachment(
    val uri: Uri,
    val name: String,
    val size: Long,
    val isImage: Boolean
)

class ChatAttachmentUploader(
    private val resolver: ContentResolver,
) {
    fun describe(uri: Uri, activeLimits: ClientLimits): PendingAttachment? = runCatching {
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
        val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
        val mime = (resolver.getType(uri)?.takeIf { it.isNotBlank() }
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: "").lowercase(Locale.ROOT)
        val isImage = activeLimits.imageExtensions.any { it.equals(ext, ignoreCase = true) } || mime.startsWith("image/")
        PendingAttachment(uri, name, size.coerceAtLeast(0L), isImage)
    }.onFailure { err ->
        OrchSentry.captureError(err, area = "attachments", action = "describe")
    }.getOrNull()

    suspend fun encodeAll(
        items: List<PendingAttachment>,
        activeLimits: ClientLimits,
    ): List<AttachmentInput> {
        if (items.isEmpty()) return emptyList()
        return withContext(Dispatchers.IO) {
            var totalBytes = 0L
            val out = ArrayList<AttachmentInput>(items.size)
            val buffer = ByteArray(BUFFER_BYTES)
            for (item in items) {
                if (item.size > activeLimits.maxAttachmentFileBytes) {
                    throw apiError(413, "${item.name} exceeds the file size limit.")
                }
                val input = resolver.openInputStream(item.uri)
                    ?: throw apiError(-1, "Unable to read ${item.name}.")
                val cappedSize = item.size.coerceIn(0L, activeLimits.maxAttachmentFileBytes)
                val estimatedOut = if (cappedSize > 0L) {
                    ((cappedSize + 2L) / 3L * 4L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                } else {
                    4096
                }
                val bos = ByteArrayOutputStream(estimatedOut.coerceAtLeast(64))
                var fileBytes = 0L
                input.use { src ->
                    Base64OutputStream(bos, Base64.NO_WRAP).use { b64 ->
                        while (true) {
                            coroutineContext.ensureActive()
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
                            b64.write(buffer, 0, read)
                        }
                    }
                }
                val ext = item.name.substringAfterLast('.', "").lowercase(Locale.ROOT)
                val mimeType = resolver.getType(item.uri)?.takeIf { it.isNotBlank() }
                    ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                    ?: "application/octet-stream"
                val base64 = bos.toString(Charsets.US_ASCII.name())
                out += AttachmentInput(
                    name = item.name,
                    mime = mimeType,
                    dataUrl = "data:$mimeType;base64,$base64",
                    sizeBytes = fileBytes,
                )
            }
            out
        }
    }

    private companion object {
        const val BUFFER_BYTES = 64 * 1024
    }
}
