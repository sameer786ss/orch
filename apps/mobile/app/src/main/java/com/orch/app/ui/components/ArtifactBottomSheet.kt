package com.orch.app.ui.components

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.LruCache
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactState
import com.orch.app.ui.chat.ChatMarkdown
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

@Composable
fun ArtifactModalBottomSheet(
    state: ArtifactState,
    saving: Boolean,
    onSave: (Uri) -> Unit,
    onOpenFile: (String) -> Unit = {},
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return

    OrchBottomSheet(
        onDismiss = onDismiss,
        fullScreen = true
    ) {
        ArtifactPanelContent(
            state = state,
            saving = saving,
            onSave = onSave,
            onOpenFile = onOpenFile,
            onDismiss = onDismiss
        )
    }
}

@Composable
fun ArtifactPanelContent(
    state: ArtifactState,
    saving: Boolean,
    onSave: (Uri) -> Unit,
    onOpenFile: (String) -> Unit = {},
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return

    val name: String
    val downloadName: String
    val subtitle: String
    val mime: String
    val canDownload: Boolean
    val isDownloadOnly: Boolean
    val isDiff: Boolean
    val copyableText: String?
    when (state) {
        is ArtifactState.Ready -> {
            name = state.name
            subtitle = state.sizeBytes?.let { "${state.path}  ·  ${formatByteSize(it)}" } ?: state.path
            mime = state.mime.ifBlank { DEFAULT_MIME }
            canDownload = true
            isDownloadOnly = state.content is ArtifactContent.DownloadOnly
            isDiff = state.content is ArtifactContent.Diff
            downloadName = if (isDiff) "${state.path.substringAfterLast('/')}.patch" else name
            copyableText = when (val c = state.content) {
                is ArtifactContent.Text -> c.text
                is ArtifactContent.Diff -> formatUnifiedPatch(c.document)
                else -> null
            }
        }
        is ArtifactState.Failed -> {
            name = state.name
            downloadName = state.name
            subtitle = state.path
            mime = DEFAULT_MIME
            canDownload = false
            isDownloadOnly = false
            isDiff = false
            copyableText = null
        }
        is ArtifactState.Loading -> {
            name = state.name
            downloadName = state.name
            subtitle = state.path
            mime = DEFAULT_MIME
            canDownload = false
            isDownloadOnly = false
            isDiff = false
            copyableText = null
        }
        ArtifactState.Hidden -> return
    }

    val saveContract = remember { CreateDocumentWithMime() }
    val saveLauncher = rememberLauncherForActivityResult(saveContract) { destination ->
        if (destination != null) onSave(destination)
    }
    val download = {
        if (canDownload) {
            saveLauncher.launch(downloadName to mime)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        OrchSheetHeader(
            title = name,
            subtitle = subtitle,
            leading = {
                if (isDiff) {
                    Codicon(
                        glyph = Codicons.Diff,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 20.dp
                    )
                } else {
                    FileIcon(name = name, size = 22.dp)
                }
            },
            onClose = onDismiss,
            actions = {
                if (copyableText != null) {
                    OrchCopyButton(
                        text = copyableText,
                        clipLabel = name,
                        contentDescription = if (isDiff) "Copy patch" else "Copy contents",
                        defaultTint = MaterialTheme.colorScheme.onSurface,
                        resetKey = state
                    )
                }
                if (!isDownloadOnly) {
                    if (saving) {
                        Box(modifier = Modifier.size(OrchDimens.TouchTarget), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                    } else if (canDownload) {
                        IconButton(onClick = download) {
                            Codicon(
                                glyph = Codicons.Download,
                                contentDescription = if (isDiff) "Download patch" else "Download",
                                tint = MaterialTheme.colorScheme.onSurface
                            )
                        }
                    }
                }
            }
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
        ) {
            when (state) {
                is ArtifactState.Loading -> OrchCenteredSpinner()
                is ArtifactState.Failed -> OrchEmptyMessage(
                    text = state.message,
                    isError = true
                )
                is ArtifactState.Ready -> when (val content = state.content) {
                    is ArtifactContent.Image -> ImageViewer(content.file, name)
                    is ArtifactContent.Pdf -> PdfViewer(content.file)
                    is ArtifactContent.Text -> TextViewer(content, name, state.sourceKey)
                    is ArtifactContent.Diff -> DiffArtifactView(content.document, content.summary, onOpenFile)
                    ArtifactContent.DownloadOnly -> DownloadPanel(
                        fileName = name,
                        title = name,
                        message = "This file type can't be previewed here.",
                        saving = saving,
                        onDownload = download
                    )
                }
                ArtifactState.Hidden -> Unit
            }
        }
    }
}

@Composable
private fun PreviewModeToolbar(
    showSource: Boolean,
    onToggle: (Boolean) -> Unit,
    truncated: Boolean = false
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
        ) {
            OrchActionChip(
                label = "Preview",
                selected = !showSource,
                onClick = { onToggle(false) }
            )
            OrchActionChip(
                label = "Source",
                selected = showSource,
                onClick = { onToggle(true) }
            )
        }
        OrchDivider()
        if (truncated) {
            TruncatedPreviewBanner()
        }
    }
}

@Composable
private fun TruncatedPreviewBanner() {
    OrchBanner(
        text = "Preview is truncated. Download the file to get all of it.",
        isError = true,
        modifier = Modifier.padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
    )
}

@Composable
private fun DownloadPanel(fileName: String, title: String, message: String, saving: Boolean, onDownload: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(OrchDimens.ScreenPadding * 2),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        FileIcon(name = fileName, size = 44.dp)
        Spacer(Modifier.height(14.dp))
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(20.dp))
        OrchPrimaryButton(
            text = "Download",
            onClick = onDownload,
            loading = saving,
            icon = Codicons.Download
        )
    }
}

private class CreateDocumentWithMime : ActivityResultContract<Pair<String, String>, Uri?>() {
    override fun createIntent(context: Context, input: Pair<String, String>): Intent =
        Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(input.second)
            .putExtra(Intent.EXTRA_TITLE, input.first)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
        if (resultCode == Activity.RESULT_OK) intent?.data else null
}

@Composable
private fun ImageViewer(file: File, name: String) {
    var scale by remember(file) { mutableFloatStateOf(1f) }
    var offset by remember(file) { mutableStateOf(Offset.Zero) }
    var painterState by remember(file) { mutableStateOf<AsyncImagePainter.State>(AsyncImagePainter.State.Empty) }

    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .pointerInput(file) {
                detectTapGestures(
                    onDoubleTap = {
                        if (scale > 1f) {
                            scale = 1f
                            offset = Offset.Zero
                        } else {
                            scale = 2.5f
                        }
                    }
                )
            }
            .pointerInput(file) {
                detectTransformGestures { _, pan, zoom, _ ->
                    val nextScale = (scale * zoom).coerceIn(1f, 5f)
                    scale = nextScale
                    if (nextScale <= 1f) {
                        offset = Offset.Zero
                    } else {
                        val maxX = (size.width * (nextScale - 1f)) / 2f
                        val maxY = (size.height * (nextScale - 1f)) / 2f
                        offset = Offset(
                            x = (offset.x + pan.x).coerceIn(-maxX, maxX),
                            y = (offset.y + pan.y).coerceIn(-maxY, maxY)
                        )
                    }
                }
            }
    ) {
        AsyncImage(
            model = file,
            contentDescription = name,
            contentScale = ContentScale.Fit,
            onState = { painterState = it },
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp)
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                }
        )
        when (painterState) {
            is AsyncImagePainter.State.Loading -> OrchCenteredSpinner()
            is AsyncImagePainter.State.Error -> OrchEmptyMessage("This image can't be displayed. Download it to open it elsewhere.")
            else -> Unit
        }
    }
}

private sealed interface PdfLoad {
    data object Loading : PdfLoad
    data class Ready(val session: PdfSession) : PdfLoad
    data class Failed(val message: String) : PdfLoad
}

private class PdfSession(
    private val descriptor: ParcelFileDescriptor,
    private val renderer: PdfRenderer,
    val pageSizes: List<IntSize>
) {
    private val lock = Any()
    @Volatile
    private var closed = false

    suspend fun render(index: Int, widthPx: Int): ImageBitmap? {
        currentCoroutineContext().ensureActive()
        if (closed || index !in pageSizes.indices) return null
        return synchronized(lock) {
            if (closed || index !in pageSizes.indices) return@synchronized null
            renderer.openPage(index).use { page ->
                val pageW = page.width.coerceAtLeast(1)
                val pageH = page.height.coerceAtLeast(1)
                val ratio = pageH.toFloat() / pageW.toFloat()
                var width = widthPx.coerceIn(1, MAX_PAGE_WIDTH_PX)
                var height = (width * ratio).toInt().coerceAtLeast(1)
                if (height > MAX_PAGE_HEIGHT_PX) {
                    height = MAX_PAGE_HEIGHT_PX
                    width = (height / ratio).toInt().coerceAtLeast(1)
                }
                val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(android.graphics.Color.WHITE)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                bitmap.asImageBitmap()
            }
        }
    }

    fun closeBlocking() {
        closed = true
        synchronized(lock) {
            runCatching { renderer.close() }
            runCatching { descriptor.close() }
        }
    }

    fun closeAsync() {
        closed = true
        Dispatchers.IO.asExecutor().execute {
            closeBlocking()
        }
    }
}

private class PageCache : LruCache<Int, ImageBitmap>(PAGE_CACHE_BYTES) {
    override fun sizeOf(key: Int, value: ImageBitmap): Int = value.width * value.height * 4
}

private fun openPdfSession(file: File): PdfLoad {
    var descriptor: ParcelFileDescriptor? = null
    var renderer: PdfRenderer? = null
    return try {
        val opened = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        descriptor = opened
        val pdf = PdfRenderer(opened)
        renderer = pdf
        val count = pdf.pageCount
        if (count <= 0) {
            pdf.close()
            opened.close()
            return PdfLoad.Failed("This PDF has no pages.")
        }
        val sizes = List(count) { idx ->
            pdf.openPage(idx).use { page ->
                IntSize(page.width.coerceAtLeast(1), page.height.coerceAtLeast(1))
            }
        }
        PdfLoad.Ready(PdfSession(opened, pdf, sizes))
    } catch (failure: Exception) {
        runCatching { renderer?.close() }
        runCatching { descriptor?.close() }
        PdfLoad.Failed(
            if (failure is SecurityException) "This PDF is password protected. Download it to open it elsewhere."
            else "This PDF can't be displayed. Download it to open it elsewhere."
        )
    }
}

@Composable
private fun PdfViewer(file: File) {
    val fileKey = remember(file) { "${file.absolutePath}:${file.length()}:${file.lastModified()}" }
    val sessionLock = remember(fileKey) { Any() }
    val disposed = remember(fileKey) { AtomicBoolean(false) }
    var activeSession by remember(fileKey) { mutableStateOf<PdfSession?>(null) }
    val load by produceState<PdfLoad>(PdfLoad.Loading, fileKey) {
        val opened = withContext(Dispatchers.IO) {
            val result = openPdfSession(file)
            if (result is PdfLoad.Ready) {
                val keep = synchronized(sessionLock) {
                    if (disposed.get()) {
                        false
                    } else {
                        activeSession = result.session
                        true
                    }
                }
                if (!keep) {
                    result.session.closeBlocking()
                    return@withContext PdfLoad.Loading
                }
            }
            result
        }
        value = opened
    }
    DisposableEffect(fileKey) {
        onDispose {
            val toClose = synchronized(sessionLock) {
                disposed.set(true)
                val current = activeSession
                activeSession = null
                current
            }
            toClose?.closeAsync()
        }
    }

    when (val current = load) {
        PdfLoad.Loading -> OrchCenteredSpinner()
        is PdfLoad.Failed -> OrchEmptyMessage(current.message)
        is PdfLoad.Ready -> PdfPages(current.session)
    }
}

@Composable
private fun PdfPages(session: PdfSession) {
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        val density = LocalDensity.current
        val contentWidth = (maxWidth - 16.dp).coerceAtLeast(1.dp)
        val widthPx = with(density) { contentWidth.roundToPx() }.coerceIn(1, MAX_PAGE_WIDTH_PX)
        val cache = remember(session, widthPx) { PageCache() }

        DisposableEffect(cache) {
            onDispose { cache.evictAll() }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            itemsIndexed(session.pageSizes, key = { index, _ -> index }) { index, size ->
                PdfPageItem(
                    session = session,
                    index = index,
                    size = size,
                    widthPx = widthPx,
                    cache = cache
                )
            }
        }
    }
}

@Composable
private fun PdfPageItem(
    session: PdfSession,
    index: Int,
    size: IntSize,
    widthPx: Int,
    cache: PageCache
) {
    val bitmap by produceState<ImageBitmap?>(cache.get(index), session, index, widthPx) {
        val cached = cache.get(index)
        if (cached != null) {
            value = cached
        } else {
            val rendered = withContext(Dispatchers.IO) { session.render(index, widthPx) }
            if (rendered != null) {
                cache.put(index, rendered)
                value = rendered
            }
        }
    }
    val shape = MaterialTheme.shapes.extraSmall
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(size.width.toFloat() / size.height.toFloat())
            .clip(shape)
            .background(Color.White)
            .border(OrchGlass.CardBorder, shape)
    ) {
        bitmap?.let {
            Image(
                bitmap = it,
                contentDescription = "Page ${index + 1}",
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}

@Composable
private fun TextViewer(content: ArtifactContent.Text, fileName: String, artifactKey: String) {
    var showRawMarkdown by rememberSaveable(artifactKey) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxSize()) {
        if (content.markdown) {
            PreviewModeToolbar(
                showSource = showRawMarkdown,
                onToggle = { showRawMarkdown = it },
                truncated = content.truncated
            )
        } else if (content.truncated) {
            TruncatedPreviewBanner()
        }
        if (content.markdown && !showRawMarkdown) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
            ) {
                ChatMarkdown(content.text)
            }
        } else {
            CodeView(content.text, fileName)
        }
    }
}

@Composable
private fun CodeView(text: String, fileName: String) {
    val lines by produceState<List<AnnotatedString>?>(null, text, fileName) {
        value = withContext(Dispatchers.Default) {
            val lineCount = text.count { it == '\n' } + 1
            if (text.length > MAX_HIGHLIGHT_CHARS || lineCount > MAX_HIGHLIGHT_LINES) {
                text.lineSequence()
                    .map { AnnotatedString(it.trimEnd('\r').replace("\t", "    ")) }
                    .toList()
                    .ifEmpty { listOf(AnnotatedString("")) }
            } else {
                highlightCodeLines(text, fileName)
            }
        }
    }
    val ready = lines
    if (ready == null) {
        OrchCenteredSpinner()
        return
    }
    val style = MaterialTheme.typography.bodyMedium
    val gutterStyle = remember(style) { style.copy(fontFeatureSettings = "tnum") }
    val digits = remember(ready.size) { ready.size.toString().length.coerceAtLeast(2) }
    val gutterWidth = remember(digits) { (digits * 9 + 10).dp }

    SelectionContainer {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background),
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)
        ) {
            itemsIndexed(ready, key = { index, _ -> index }) { index, line ->
                Row(modifier = Modifier.fillMaxWidth()) {
                    DisableSelection {
                        Text(
                            text = (index + 1).toString(),
                            style = gutterStyle,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f),
                            textAlign = TextAlign.End,
                            modifier = Modifier.width(gutterWidth)
                        )
                    }
                    Spacer(Modifier.width(12.dp))
                    Text(
                        text = if (line.isEmpty()) AnnotatedString(" ") else line,
                        style = style,
                        color = MaterialTheme.colorScheme.onSurface,
                        softWrap = true,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }
    }
}

private const val DEFAULT_MIME = "application/octet-stream"
private const val MAX_HIGHLIGHT_LINES = 5000
private const val MAX_HIGHLIGHT_CHARS = 250_000
private const val MAX_PAGE_WIDTH_PX = 1600
private const val MAX_PAGE_HEIGHT_PX = 4096
private const val PAGE_CACHE_BYTES = 32 * 1024 * 1024
