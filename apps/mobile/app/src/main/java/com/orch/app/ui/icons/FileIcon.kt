package com.orch.app.ui.icons

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchJson
import com.orch.app.ui.theme.OrchOfficeExcel
import com.orch.app.ui.theme.OrchOfficePowerPoint
import com.orch.app.ui.theme.OrchOfficeWord
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.util.Locale

@Immutable
@Serializable
private data class SymbolIconIndex(
    val fileNames: Map<String, String> = emptyMap(),
    val fileExtensions: Map<String, String> = emptyMap(),
    val folderNames: Map<String, String> = emptyMap(),
    val defaultFile: String = "document",
    val defaultFolder: String = "folder",
    val defaultFolderOpened: String = "folder-open"
)

private object SymbolIconRegistry {
    @Volatile
    private var cached: SymbolIconIndex? = null
    private val loadMutex = Mutex()

    fun peek(): SymbolIconIndex? = cached

    suspend fun get(context: Context): SymbolIconIndex {
        cached?.let { return it }
        val appContext = context.applicationContext
        return loadMutex.withLock {
            cached?.let { return@withLock it }
            withContext(Dispatchers.IO) {
                runCatching {
                    val raw = appContext.assets.open("symbols/index.json").bufferedReader().use { it.readText() }
                    OrchJson.decodeFromString<SymbolIconIndex>(raw)
                }.onFailure { err ->
                    OrchSentry.captureError(err, area = "icons", action = "load_symbol_index")
                }.getOrDefault(SymbolIconIndex())
            }.also { cached = it }
        }
    }

    fun resolveSlug(index: SymbolIconIndex, rawName: String, isDir: Boolean, opened: Boolean): String {
        val base = extractBaseName(rawName)
        val lower = base.lowercase(Locale.ROOT)
        if (isDir) {
            return index.folderNames[lower]
                ?: if (opened) index.defaultFolderOpened else index.defaultFolder
        }
        if (lower.isEmpty()) return index.defaultFile
        index.fileNames[lower]?.let { return it }

        val parts = lower.split('.')
        val extKey = if (parts.size <= 1 || (parts.size == 2 && parts[0].isEmpty())) {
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
    return if (dot in 1 until base.lastIndex) base.substring(dot + 1).lowercase(Locale.ROOT) else ""
}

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
                    glyph = Codicons.FileText,
                    contentDescription = contentDescription,
                    tint = OrchOfficeWord,
                    size = size,
                    modifier = modifier
                )
                return
            }
            "xls", "xlsx", "xlsm", "ods" -> {
                Codicon(
                    glyph = Codicons.Table,
                    contentDescription = contentDescription,
                    tint = OrchOfficeExcel,
                    size = size,
                    modifier = modifier
                )
                return
            }
            "ppt", "pptx" -> {
                Codicon(
                    glyph = Codicons.Graph,
                    contentDescription = contentDescription,
                    tint = OrchOfficePowerPoint,
                    size = size,
                    modifier = modifier
                )
                return
            }
        }
    }

    val context = LocalContext.current
    val index by produceState(
        initialValue = SymbolIconRegistry.peek(),
        context
    ) {
        if (value == null) {
            value = SymbolIconRegistry.get(context)
        }
    }
    val resolved = index
    if (resolved == null) {
        Box(modifier = modifier.size(size))
        return
    }
    val slug = remember(resolved, name, isDir, opened) {
        SymbolIconRegistry.resolveSlug(resolved, name, isDir, opened)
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
