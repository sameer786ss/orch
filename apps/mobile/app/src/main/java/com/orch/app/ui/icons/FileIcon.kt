package com.orch.app.ui.icons

import android.content.Context
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import org.json.JSONObject

private val OfficeWordBlue = Color(0xFF2F6FD1)
private val OfficeExcelGreen = Color(0xFF1D8A4F)
private val OfficePowerPointOrange = Color(0xFFD0532F)

private data class SymbolIconIndex(
    val fileNames: Map<String, String>,
    val fileExtensions: Map<String, String>,
    val folderNames: Map<String, String>,
    val defaultFile: String,
    val defaultFolder: String,
    val defaultFolderOpened: String
)

private object SymbolIconRegistry {
    @Volatile
    private var cached: SymbolIconIndex? = null

    fun get(context: Context): SymbolIconIndex {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: load(context.applicationContext).also { cached = it }
        }
    }

    private fun load(context: Context): SymbolIconIndex {
        val raw = context.assets.open("symbols/index.json").bufferedReader().use { it.readText() }
        val root = JSONObject(raw)
        return SymbolIconIndex(
            fileNames = root.optJSONObject("fileNames").toStringMap(),
            fileExtensions = root.optJSONObject("fileExtensions").toStringMap(),
            folderNames = root.optJSONObject("folderNames").toStringMap(),
            defaultFile = root.optString("defaultFile", "document"),
            defaultFolder = root.optString("defaultFolder", "folder"),
            defaultFolderOpened = root.optString("defaultFolderOpened", "folder-open")
        )
    }

    private fun JSONObject?.toStringMap(): Map<String, String> {
        if (this == null) return emptyMap()
        val map = HashMap<String, String>(length())
        val keys = keys()
        while (keys.hasNext()) {
            val key = keys.next()
            map[key] = optString(key)
        }
        return map
    }

    fun resolveSlug(index: SymbolIconIndex, rawName: String, isDir: Boolean, opened: Boolean): String {
        val base = extractBaseName(rawName)
        val lower = base.lowercase()
        if (isDir) {
            return index.folderNames[lower]
                ?: if (opened) index.defaultFolderOpened else index.defaultFolder
        }
        if (lower.isEmpty()) return index.defaultFile
        index.fileNames[lower]?.let { return it }

        val parts = lower.split('.')
        val extKey = if (parts.size <= 1) {
            ""
        } else {
            var matched: String? = null
            for (i in (parts.size - 2) downTo 0) {
                val candidate = parts.subList(i, parts.size).joinToString(".")
                if (index.fileExtensions.containsKey(candidate)) {
                    matched = candidate
                    break
                }
            }
            matched ?: parts.last()
        }
        return index.fileExtensions[extKey] ?: index.defaultFile
    }
}

private fun extractBaseName(rawName: String): String =
    rawName
        .trim()
        .trimEnd('/', '\\')
        .substringAfterLast('/')
        .substringAfterLast('\\')

private fun simpleExtension(rawName: String): String {
    val base = extractBaseName(rawName)
    val dot = base.lastIndexOf('.')
    return if (dot in 1 until base.lastIndex) base.substring(dot + 1).lowercase() else ""
}

/**
 * Renders the official VS Code Symbols file or folder icon bundled from `@react-symbols/icons`,
 * matching `apps/ui/src/components/common/FileIcon.tsx` (including colored Codicon fallbacks
 * for Word, Excel, and PowerPoint files).
 */
@Composable
fun FileIcon(
    name: String,
    modifier: Modifier = Modifier,
    isDir: Boolean = false,
    opened: Boolean = false,
    size: Dp = 16.dp,
    contentDescription: String? = null
) {
    if (!isDir) {
        when (simpleExtension(name)) {
            "doc", "docx" -> {
                Codicon(
                    resId = Codicons.FileText,
                    contentDescription = contentDescription,
                    tint = OfficeWordBlue,
                    size = size,
                    modifier = modifier
                )
                return
            }
            "xls", "xlsx", "ods" -> {
                Codicon(
                    resId = Codicons.Table,
                    contentDescription = contentDescription,
                    tint = OfficeExcelGreen,
                    size = size,
                    modifier = modifier
                )
                return
            }
            "ppt", "pptx" -> {
                Codicon(
                    resId = Codicons.Graph,
                    contentDescription = contentDescription,
                    tint = OfficePowerPointOrange,
                    size = size,
                    modifier = modifier
                )
                return
            }
        }
    }

    val context = LocalContext.current
    val slug = remember(name, isDir, opened, context) {
        val index = SymbolIconRegistry.get(context)
        SymbolIconRegistry.resolveSlug(index, name, isDir, opened)
    }
    val request = remember(slug, context) {
        ImageRequest.Builder(context)
            .data("file:///android_asset/symbols/$slug.svg")
            .build()
    }
    AsyncImage(
        model = request,
        contentDescription = contentDescription,
        contentScale = ContentScale.Fit,
        modifier = modifier.size(size)
    )
}
