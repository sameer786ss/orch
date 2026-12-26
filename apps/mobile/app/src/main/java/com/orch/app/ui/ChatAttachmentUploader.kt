package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Base64OutputStream
import com.orch.app.data.resolveFileMime
import io.sentry.Sentry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import uniffi.orch_client.ClientException
import uniffi.orch_client.clientClassifyAttachmentModality
import uniffi.orch_protocol.AttachmentInputDto
import uniffi.orch_protocol.AttachmentModality
import uniffi.orch_protocol.ClientLimitsDto
import java.io.ByteArrayOutputStream
import java.util.Locale

data class PendingAttachment(
    val uri: Uri,
    val name: String,
    val mime: String,
    val size: Long,
    val modality: AttachmentModality?,
) {
    val isImage: Boolean get() = modality == AttachmentModality.IMAGE
}

class ChatAttachmentUploader(
    private val resolver: ContentResolver,
) {
    fun describe(uri: Uri): PendingAttachment? = runCatching {
        var name = uri.lastPathSegment ?: "file"
        var size = -1L
        runCatching {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIndex >= 0) cursor.getString(nameIndex)?.let { name = it }
                    val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
                }
            }
        }
        if (size < 0) {
            size = runCatching { resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } }.getOrNull() ?: -1L
        }
        if (size < 0) resolver.openInputStream(uri)?.use { } ?: return null
        val mime = resolveFileMime(name, resolver.getType(uri)).lowercase(Locale.ROOT)
        val modality = clientClassifyAttachmentModality(name, mime)
        PendingAttachment(uri, name, mime, size.coerceAtLeast(0L), modality)
    }.onFailure { err ->
        Sentry.captureException(err) { scope ->
            scope.setTag("orch.area", "attachments")
            scope.setTag("orch.action", "describe")
        }
    }.getOrNull()

    suspend fun encodeAll(
        items: List<PendingAttachment>,
        activeLimits: ClientLimitsDto,
    ): List<AttachmentInputDto> {
        if (items.isEmpty()) return emptyList()
        return withContext(Dispatchers.IO) {
            var totalBytes = 0L
            val out = ArrayList<AttachmentInputDto>(items.size)
            val buffer = ByteArray(BUFFER_BYTES)
            for (item in items) {
                val maxItemBytes = if (item.modality == AttachmentModality.TEXT) {
                    activeLimits.maxTextAttachmentBytes
                } else {
                    activeLimits.maxAttachmentFileBytes
                }
                if (item.size > maxItemBytes) {
                    throw ClientException.Api(413, "PAYLOAD_TOO_LARGE", "${item.name} exceeds the file size limit.")
                }
                val input = resolver.openInputStream(item.uri)
                    ?: throw ClientException.InvalidInput("Unable to read ${item.name}.")
                val cappedSize = item.size.coerceIn(0L, maxItemBytes)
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
                            if (fileBytes > maxItemBytes) {
                                throw ClientException.Api(413, "PAYLOAD_TOO_LARGE", "${item.name} exceeds the file size limit.")
                            }
                            totalBytes += read
                            if (totalBytes > activeLimits.maxAttachmentTotalBytes) {
                                throw ClientException.Api(413, "PAYLOAD_TOO_LARGE", "Attachments exceed the total size limit.")
                            }
                            b64.write(buffer, 0, read)
                        }
                    }
                }
                val mimeType = item.mime.ifBlank { resolveFileMime(item.name, resolver.getType(item.uri)) }
                val base64 = bos.toString(Charsets.US_ASCII.name())
                out += AttachmentInputDto(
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
