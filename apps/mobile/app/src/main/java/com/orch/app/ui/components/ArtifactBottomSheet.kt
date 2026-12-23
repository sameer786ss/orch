package com.orch.app.ui.components

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import coil3.request.ImageRequest
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactState
import com.orch.app.data.OrchSentry
import com.orch.app.ui.chat.ChatMarkdown
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import me.saket.telephoto.zoomable.coil3.ZoomableAsyncImage
import java.io.File
import kotlin.math.roundToInt

@Composable
fun ArtifactModalBottomSheet(
    state: ArtifactState,
    saving: Boolean,
    onSave: (ArtifactState.Ready, Uri) -> Unit,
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
            onDismiss = onDismiss
        )
    }
}

@Composable
fun ArtifactPanelContent(
    state: ArtifactState,
    saving: Boolean,
    onSave: (ArtifactState.Ready, Uri) -> Unit,
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return

    val context = LocalContext.current
    val ready = state as? ArtifactState.Ready
    var pendingSave by remember { mutableStateOf<ArtifactState.Ready?>(null) }
    var launchError by remember(state) { mutableStateOf<String?>(null) }
    val launcher = rememberLauncherForActivityResult(CreateDocumentWithMime()) { uri ->
        val target = pendingSave
        pendingSave = null
        if (uri != null && target != null) onSave(target, uri)
    }
    val download = {
        val current = state as? ArtifactState.Ready
        if (current != null && !saving) {
            pendingSave = current
            launchError = null
            runCatching {
                launcher.launch(current.name to (current.mime.ifBlank { DEFAULT_MIME }))
            }.onFailure { err ->
                pendingSave = null
                OrchSentry.captureError(err, area = "ui", action = "artifact_create_document")
                launchError = "Could not open file picker."
            }
        }
    }
    val name = when (state) {
        is ArtifactState.Loading -> state.name
        is ArtifactState.Failed -> state.name
        is ArtifactState.Ready -> state.name
    }
    val subtitle = when (state) {
        is ArtifactState.Loading -> state.path
        is ArtifactState.Failed -> state.path
        is ArtifactState.Ready -> state.sizeBytes?.let { "${state.path} · ${Formatter.formatShortFileSize(context, it)}" } ?: state.path
    }
    val canDownload = ready != null
    val textContent = ready?.content as? ArtifactContent.Text

    ArtifactViewerContent(
        state = state,
        name = name,
        subtitle = subtitle,
        canDownload = canDownload,
        copyText = textContent?.text,
        copyTruncated = textContent?.truncated == true,
        copyResetKey = ready?.sourceKey,
        launchError = launchError,
        saving = saving,
        download = download,
        onDismiss = onDismiss
    )
}

@Composable
private fun ArtifactViewerContent(
    state: ArtifactState,
    name: String,
    subtitle: String,
    canDownload: Boolean,
    copyText: String?,
    copyTruncated: Boolean,
    copyResetKey: String?,
    launchError: String?,
    saving: Boolean,
    download: () -> Unit,
    onDismiss: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        OrchSheetHeader(
            title = name,
            subtitle = subtitle,
            leading = { FileIcon(name = name, size = 22.dp) },
            onClose = onDismiss,
            actions = {
                if (copyText != null) {
                    OrchCopyButton(
                        text = copyText,
                        clipLabel = name,
                        contentDescription = if (copyTruncated) "Copy preview contents" else "Copy contents",
                        resetKey = copyResetKey
                    )
                }
                if (canDownload) {
                    IconButton(
                        onClick = download,
                        enabled = !saving
                    ) {
                        if (saving) {
                            CircularProgressIndicator(
                                modifier = Modifier
                                    .size(18.dp)
                                    .semantics { contentDescription = "Downloading" },
                                strokeWidth = 2.dp
                            )
                        } else {
                            Codicon(
                                glyph = Codicons.Download,
                                contentDescription = "Download",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        )
        if (launchError != null) {
            OrchBanner(
                text = launchError,
                isError = true,
                modifier = Modifier.padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
            )
        }
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
        ) {
            when (state) {
                is ArtifactState.Loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                is ArtifactState.Failed -> OrchEmptyMessage(
                    text = state.message,
                    isError = true
                )
                is ArtifactState.Ready -> when (val content = state.content) {
                    is ArtifactContent.Image -> ImageViewer(content.file, name, state.sourceKey)
                    is ArtifactContent.Pdf -> NativePdfViewer(
                        file = content.file,
                        sourceKey = state.sourceKey,
                        sizeBytes = state.sizeBytes,
                        onDownload = download
                    )
                    is ArtifactContent.Text -> TextViewer(content, name, state.sourceKey)
                    ArtifactContent.DownloadOnly -> DownloadPanel(
                        fileName = name,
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
    onToggle: (Boolean) -> Unit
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
            FilterChip(
                selected = !showSource,
                onClick = { onToggle(false) },
                label = { Text("Preview") }
            )
            FilterChip(
                selected = showSource,
                onClick = { onToggle(true) },
                label = { Text("Source") }
            )
        }
        HorizontalDivider()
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
private fun DownloadPanel(fileName: String, message: String, saving: Boolean, onDownload: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(OrchDimens.ScreenPadding * 2),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        FileIcon(name = fileName, size = 44.dp)
        Spacer(Modifier.height(14.dp))
        Text(
            text = fileName,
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
private fun ImageViewer(file: File, name: String, sourceKey: String) {
    val context = LocalContext.current
    var loading by remember(sourceKey, file.path) { mutableStateOf(true) }
    var failed by remember(sourceKey, file.path) { mutableStateOf(false) }
    val request = remember(context, file, sourceKey) {
        ImageRequest.Builder(context)
            .data(file)
            .memoryCacheKey(sourceKey)
            .diskCacheKey(sourceKey)
            .listener(
                onStart = {
                    loading = true
                    failed = false
                },
                onSuccess = { _, _ ->
                    loading = false
                    failed = false
                },
                onError = { _, _ ->
                    loading = false
                    failed = true
                },
                onCancel = {
                    loading = false
                }
            )
            .build()
    }
    Box(modifier = Modifier.fillMaxSize()) {
        ZoomableAsyncImage(
            model = request,
            contentDescription = name,
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp)
        )
        when {
            loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            failed -> OrchEmptyMessage(
                text = "This image can't be displayed.",
                isError = true
            )
        }
    }
}

private class PdfHandle(
    private val pfd: ParcelFileDescriptor,
    val renderer: PdfRenderer,
    val pageCount: Int,
    val mutex: Mutex = Mutex(),
) : AutoCloseable {
    override fun close() {
        runCatching { renderer.close() }
        runCatching { pfd.close() }
    }
}

private sealed interface PdfLoadState {
    data object Loading : PdfLoadState
    data class Ready(val handle: PdfHandle) : PdfLoadState
    data class Failed(val message: String) : PdfLoadState
}

@Composable
private fun NativePdfViewer(
    file: File,
    sourceKey: String,
    sizeBytes: Long?,
    onDownload: () -> Unit
) {
    val fileKey = remember(sourceKey, sizeBytes, file.path) { "$sourceKey:${sizeBytes ?: -1L}:${file.path}" }

    val loadState by produceState<PdfLoadState>(PdfLoadState.Loading, fileKey) {
        value = PdfLoadState.Loading
        var handle: PdfHandle? = null
        value = try {
            withContext(Dispatchers.IO) {
                val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                val renderer = try {
                    PdfRenderer(pfd)
                } catch (t: Throwable) {
                    runCatching { pfd.close() }
                    throw t
                }
                val count = renderer.pageCount
                val opened = PdfHandle(pfd = pfd, renderer = renderer, pageCount = count)
                handle = opened
                if (count <= 0) {
                    opened.close()
                    PdfLoadState.Failed("This PDF has no pages.")
                } else {
                    PdfLoadState.Ready(opened)
                }
            }
        } catch (ce: CancellationException) {
            handle?.close()
            throw ce
        } catch (se: SecurityException) {
            handle?.close()
            OrchSentry.captureError(se, area = "ui", action = "open_pdf_security")
            PdfLoadState.Failed("This PDF is password protected. Download it to open it elsewhere.")
        } catch (err: Throwable) {
            handle?.close()
            OrchSentry.captureError(err, area = "ui", action = "open_pdf")
            PdfLoadState.Failed("This PDF can't be displayed. Download it to open it elsewhere.")
        }
    }

    DisposableEffect(loadState) {
        val handle = (loadState as? PdfLoadState.Ready)?.handle
        onDispose {
            handle?.close()
        }
    }

    when (val current = loadState) {
        PdfLoadState.Loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        is PdfLoadState.Failed -> OrchEmptyMessage(
            text = current.message,
            isError = true,
            actionLabel = "Download",
            onAction = onDownload
        )
        is PdfLoadState.Ready -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val density = LocalDensity.current
            val targetWidthPx = remember(maxWidth, density) {
                with(density) { (maxWidth - 24.dp).toPx() * 1.5f }
                    .roundToInt()
                    .coerceIn(720, 2048)
            }
            LazyColumn(
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                items(current.handle.pageCount, key = { it }) { pageIndex ->
                    PdfPageCard(
                        handle = current.handle,
                        pageIndex = pageIndex,
                        pageCount = current.handle.pageCount,
                        targetWidthPx = targetWidthPx
                    )
                }
            }
        }
    }
}

@Composable
private fun PdfPageCard(
    handle: PdfHandle,
    pageIndex: Int,
    pageCount: Int,
    targetWidthPx: Int
) {
    val pageState by produceState<Pair<Bitmap, Float>?>(null, handle, pageIndex, targetWidthPx) {
        value = try {
            withContext(Dispatchers.IO) {
                handle.mutex.withLock {
                    handle.renderer.openPage(pageIndex).use { page ->
                        val ratio = (page.width.coerceAtLeast(1).toFloat() / page.height.coerceAtLeast(1).toFloat())
                            .coerceIn(0.25f, 4f)
                        val w = targetWidthPx
                        val h = (w / ratio).roundToInt().coerceAtLeast(1)
                        val bmp = createBitmap(w, h)
                        bmp.eraseColor(AndroidColor.WHITE)
                        page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        bmp to ratio
                    }
                }
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            null
        }
    }

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth()
    ) {
        Surface(
            shape = RoundedCornerShape(8.dp),
            color = Color.White,
            modifier = Modifier.fillMaxWidth()
        ) {
            val rendered = pageState
            if (rendered != null) {
                Image(
                    bitmap = rendered.first.asImageBitmap(),
                    contentDescription = "PDF page ${pageIndex + 1} of $pageCount",
                    contentScale = ContentScale.FillWidth,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(rendered.second)
                )
            } else {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(360.dp)
                ) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                }
            }
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "${pageIndex + 1} / $pageCount",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun TextViewer(content: ArtifactContent.Text, fileName: String, artifactKey: String) {
    var showRawMarkdown by rememberSaveable(artifactKey) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxSize()) {
        if (content.markdown) {
            PreviewModeToolbar(
                showSource = showRawMarkdown,
                onToggle = { showRawMarkdown = it }
            )
        }
        if (content.truncated) {
            TruncatedPreviewBanner()
        }
        if (content.text.isEmpty()) {
            OrchEmptyMessage(text = "This file is empty.")
        } else if (content.markdown && !showRawMarkdown) {
            val scrollState = rememberScrollState()
            SelectionContainer {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(scrollState)
                        .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
                ) {
                    ChatMarkdown(content.text)
                }
            }
        } else {
            CodeView(content.text, fileName, artifactKey)
        }
    }
}

@Composable
private fun CodeView(text: String, fileName: String, artifactKey: String) {
    val lines by produceState<List<AnnotatedString>?>(null, artifactKey, text, fileName) {
        value = null
        value = withContext(Dispatchers.Default) {
            val lineCount = countLines(text)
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
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val style = MaterialTheme.typography.bodyMedium
    val gutterStyle = remember(style) { style.copy(fontFeatureSettings = "tnum") }
    val digits = remember(ready.size) { ready.size.toString().length.coerceAtLeast(2) }
    val fontScale = LocalDensity.current.fontScale
    val gutterWidth = remember(digits, fontScale) { (digits * 9f * fontScale + 10f).dp }

    androidx.compose.runtime.key(artifactKey) {
        if (ready.size <= MAX_SELECTABLE_LINES) {
            val scrollState = rememberScrollState()
            SelectionContainer {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.background)
                        .verticalScroll(scrollState)
                        .padding(horizontal = 8.dp, vertical = 8.dp)
                ) {
                    ready.forEachIndexed { index, line ->
                        CodeLineRow(index, line, style, gutterStyle, gutterWidth, wrapSelection = false)
                    }
                }
            }
        } else {
            val listState = rememberLazyListState()
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.background),
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)
            ) {
                itemsIndexed(ready, key = { index, _ -> index }) { index, line ->
                    CodeLineRow(index, line, style, gutterStyle, gutterWidth, wrapSelection = true)
                }
            }
        }
    }
}

@Composable
private fun CodeLineRow(
    index: Int,
    line: AnnotatedString,
    style: androidx.compose.ui.text.TextStyle,
    gutterStyle: androidx.compose.ui.text.TextStyle,
    gutterWidth: androidx.compose.ui.unit.Dp,
    wrapSelection: Boolean
) {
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
        if (wrapSelection) {
            SelectionContainer(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (line.isEmpty()) AnnotatedString(" ") else line,
                    style = style,
                    color = MaterialTheme.colorScheme.onSurface,
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        } else {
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

private fun countLines(text: String): Int {
    if (text.isEmpty()) return 0
    var count = 1
    var i = 0
    while (i < text.length) {
        val c = text[i]
        if (c == '\r') {
            count++
            if (i + 1 < text.length && text[i + 1] == '\n') i++
        } else if (c == '\n') {
            count++
        }
        i++
    }
    return count
}

private const val DEFAULT_MIME = "application/octet-stream"
private const val MAX_HIGHLIGHT_LINES = 5000
private const val MAX_HIGHLIGHT_CHARS = 250_000
private const val MAX_SELECTABLE_LINES = 400
