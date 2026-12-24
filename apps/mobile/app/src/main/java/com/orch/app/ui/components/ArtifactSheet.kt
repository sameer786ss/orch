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
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.layout.LazyLayoutCacheWindow
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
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
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import coil3.request.ImageRequest
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactState
import com.orch.app.data.OrchSentry
import com.orch.app.ui.chat.ChatMarkdown
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import me.saket.telephoto.zoomable.coil3.ZoomableAsyncImage
import java.io.File
import kotlin.math.roundToInt

private const val DefaultMime = "application/octet-stream"
private const val CodeChunkLines = 40

private enum class MarkdownMode(val label: String) { Preview("Preview"), Source("Source") }

private data class CodeChunk(
    val startLineNumber: Int,
    val gutter: String,
    val code: AnnotatedString,
)

@Composable
fun ArtifactSheet(
    state: ArtifactState,
    saving: Boolean,
    onSave: (ArtifactState.Ready, Uri) -> Unit,
    onMention: ((String) -> Unit)?,
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return
    OrchSheet(onDismiss = onDismiss, fullScreen = true) {
        ArtifactPanelContent(
            state = state,
            saving = saving,
            docked = false,
            onSave = onSave,
            onMention = onMention,
            onDismiss = onDismiss
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArtifactPanelContent(
    state: ArtifactState,
    saving: Boolean,
    docked: Boolean,
    onSave: (ArtifactState.Ready, Uri) -> Unit,
    onMention: ((String) -> Unit)?,
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return
    val context = LocalContext.current
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val ready = state as? ArtifactState.Ready
    var awaitingSave by rememberSaveable(ready?.sourceKey) { mutableStateOf(false) }
    var launchError by remember(state) { mutableStateOf<String?>(null) }
    val launcher = rememberLauncherForActivityResult(CreateDocumentWithMime()) { uri ->
        val shouldSave = awaitingSave
        awaitingSave = false
        if (uri != null && shouldSave && ready != null) onSave(ready, uri)
    }
    val download: () -> Unit = {
        if (ready != null && !saving) {
            awaitingSave = true
            launchError = null
            runCatching {
                launcher.launch(ready.name to ready.mime.ifBlank { DefaultMime })
            }.onFailure { err ->
                awaitingSave = false
                OrchSentry.captureError(err, area = "ui", action = "artifact_create_document")
                launchError = "Couldn't open the file picker."
            }
        }
    }
    val name = when (state) {
        is ArtifactState.Loading -> state.name
        is ArtifactState.Failed -> state.name
        is ArtifactState.Ready -> state.name
    }
    val path = when (state) {
        is ArtifactState.Loading -> state.path
        is ArtifactState.Failed -> state.path
        is ArtifactState.Ready -> state.path
    }
    val sourceKey = ready?.sourceKey ?: path
    val isRemote = !sourceKey.startsWith("content://")
    val sizeLabel = ready?.sizeBytes?.let { Formatter.formatShortFileSize(context, it) }
    val subtitle = remember(path, sizeLabel, isRemote) {
        val dir = if (isRemote) path.trim('/').substringBeforeLast('/', "") else ""
        listOfNotNull(dir.ifEmpty { null }, sizeLabel).joinToString(" · ")
    }
    val textContent = ready?.content as? ArtifactContent.Text
    var markdownMode by rememberSaveable(sourceKey) { mutableStateOf(MarkdownMode.Preview) }
    val mention = onMention?.takeIf { ready != null && isRemote }

    Column(modifier = Modifier.fillMaxSize()) {
        TopAppBar(
            windowInsets = WindowInsets(0),
            expandedHeight = OrchDimens.BarHeight,
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent),
            navigationIcon = {
                OrchIconButton(
                    glyph = if (docked) Symbols.Close else Symbols.ArrowBack,
                    contentDescription = "Close file",
                    onClick = onDismiss,
                    autoMirror = !docked
                )
            },
            title = {
                Column(modifier = Modifier.padding(start = 2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        FileIcon(name = name, size = 16.dp)
                        Text(
                            text = name,
                            style = MaterialTheme.typography.titleMedium,
                            color = scheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    if (subtitle.isNotEmpty()) {
                        Text(
                            text = subtitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.StartEllipsis
                        )
                    }
                }
            },
            actions = {
                if (ready != null) {
                    OrchIconGroup {
                        if (textContent != null) {
                            OrchCopyButton(
                                text = textContent.text,
                                clipLabel = name,
                                contentDescription = if (textContent.truncated) "Copy preview" else "Copy file",
                                size = 40.dp,
                                iconSize = 20.dp,
                                tint = scheme.onSurface,
                                resetKey = ready.sourceKey
                            )
                        }
                        OrchIconGroupItem(
                            contentDescription = if (saving) "Downloading" else "Download",
                            onClick = download,
                            enabled = !saving
                        ) {
                            if (saving) {
                                OrchLoader(size = 18.dp, color = scheme.onSurface)
                            } else {
                                Symbol(Symbols.Download, contentDescription = null, size = 20.dp)
                            }
                        }
                    }
                }
            },
            modifier = Modifier.padding(horizontal = 6.dp)
        )
        launchError?.let { message ->
            OrchNotice(
                text = message,
                isError = true,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
            )
        }
        if (textContent != null && textContent.markdown) {
            OrchSegmentedControl(
                options = MarkdownMode.entries,
                selected = markdownMode,
                label = { it.label },
                onSelect = { markdownMode = it },
                height = 40.dp,
                containerColor = scheme.surfaceContainer,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 8.dp)
            )
        }
        if (textContent?.truncated == true) {
            OrchNotice(
                text = "Showing the start of this file.",
                isError = false,
                actionLabel = "Download",
                onAction = download,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
            )
        }
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            when (state) {
                is ArtifactState.Loading -> OrchCenteredLoader()
                is ArtifactState.Failed -> OrchEmptyState(
                    title = "Couldn't open $name",
                    body = state.message,
                    glyph = Symbols.Warning,
                    isError = true
                )
                is ArtifactState.Ready -> when (val content = state.content) {
                    is ArtifactContent.Image -> ImageViewer(content.file, name, state.sourceKey, state.sizeBytes)
                    is ArtifactContent.Pdf -> PdfViewer(
                        file = content.file,
                        sourceKey = state.sourceKey,
                        sizeBytes = state.sizeBytes,
                        onDownload = download
                    )
                    is ArtifactContent.Text -> when {
                        content.text.isEmpty() -> OrchEmptyState(title = "This file is empty", glyph = Symbols.Description)
                        content.markdown && markdownMode == MarkdownMode.Preview -> MarkdownPreview(content.text, bottomInset = mention != null)
                        else -> CodeView(content.text, name, state.sourceKey, bottomInset = mention != null)
                    }
                    ArtifactContent.DownloadOnly -> DownloadPanel(fileName = name, saving = saving, onDownload = download)
                }
                ArtifactState.Hidden -> Unit
            }
            if (mention != null) {
                OrchButton(
                    text = "Mention in run",
                    onClick = { mention(sourceKey) },
                    style = OrchButtonStyle.Inverse,
                    glyph = Symbols.AlternateEmail,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 20.dp)
                )
            }
        }
    }
}

@Composable
private fun DownloadPanel(fileName: String, saving: Boolean, onDownload: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 40.dp)
    ) {
        OrchTile(size = 64.dp, shape = MaterialTheme.shapes.largeIncreased) {
            FileIcon(name = fileName, size = 30.dp)
        }
        Spacer(Modifier.height(16.dp))
        Text(
            text = fileName,
            style = MaterialTheme.typography.titleMedium,
            color = scheme.onSurface,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = "This file type can't be previewed here.",
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(20.dp))
        OrchButton(text = "Download", onClick = onDownload, loading = saving, glyph = Symbols.Download)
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
private fun ImageViewer(file: File, name: String, sourceKey: String, sizeBytes: Long?) {
    val context = LocalContext.current
    val versionedKey = remember(sourceKey, sizeBytes, file.path, file.lastModified()) {
        "$sourceKey:${sizeBytes ?: -1L}:${file.lastModified()}"
    }
    var loading by remember(versionedKey) { mutableStateOf(true) }
    var failed by remember(versionedKey) { mutableStateOf(false) }
    val request = remember(context, file, versionedKey) {
        ImageRequest.Builder(context)
            .data(file)
            .memoryCacheKey(versionedKey)
            .diskCacheKey(versionedKey)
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
                onCancel = { loading = false }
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
            loading -> OrchCenteredLoader()
            failed -> OrchEmptyState(title = "This image can't be displayed", glyph = Symbols.Warning, isError = true)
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

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PdfViewer(
    file: File,
    sourceKey: String,
    sizeBytes: Long?,
    onDownload: () -> Unit
) {
    val fileKey = remember(sourceKey, sizeBytes, file.path, file.lastModified()) {
        "$sourceKey:${sizeBytes ?: -1L}:${file.path}:${file.lastModified()}"
    }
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
        onDispose { handle?.close() }
    }

    when (val current = loadState) {
        PdfLoadState.Loading -> OrchCenteredLoader()
        is PdfLoadState.Failed -> OrchEmptyState(
            title = current.message,
            glyph = Symbols.Warning,
            isError = true,
            actionLabel = "Download",
            onAction = onDownload
        )
        is PdfLoadState.Ready -> BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val density = LocalDensity.current
            val targetWidthPx = remember(maxWidth, density) {
                with(density) { (maxWidth - 32.dp).toPx() * 1.5f }
                    .roundToInt()
                    .coerceIn(720, 1440)
            }
            LazyColumn(
                cacheWindow = LazyLayoutCacheWindow(aheadFraction = 0.5f, behindFraction = 0.25f),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                items(current.handle.pageCount, key = { it }) { pageIndex ->
                    PdfPage(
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
private fun PdfPage(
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
                        val height = (targetWidthPx / ratio).roundToInt().coerceAtLeast(1)
                        val bitmap = createBitmap(targetWidthPx, height)
                        bitmap.eraseColor(AndroidColor.WHITE)
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        bitmap to ratio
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
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Surface(
            shape = MaterialTheme.shapes.small,
            color = Color.White,
            modifier = Modifier.fillMaxWidth()
        ) {
            val rendered = pageState
            if (rendered != null) {
                Image(
                    bitmap = rendered.first.asImageBitmap(),
                    contentDescription = "Page ${pageIndex + 1} of $pageCount",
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
                    OrchLoader(size = 32.dp, color = MaterialTheme.colorScheme.primary)
                }
            }
        }
        OrchMeta(text = "${pageIndex + 1} / $pageCount")
    }
}

@Composable
private fun MarkdownPreview(text: String, bottomInset: Boolean) {
    SelectionContainer {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = if (bottomInset) 96.dp else 20.dp)
        ) {
            ChatMarkdown(text)
        }
    }
}

private data class CodeData(
    val lineCount: Int,
    val maxLineChars: Int,
    val chunks: List<CodeChunk>,
)

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CodeView(text: String, fileName: String, artifactKey: String, bottomInset: Boolean) {
    val palette = OrchTheme.colors.syntax
    val data by produceState<CodeData?>(null, artifactKey, text, fileName, palette) {
        value = null
        value = withContext(Dispatchers.Default) {
            val lines = highlightCodeLines(text, fileName, palette)
            val built = ArrayList<CodeChunk>((lines.size + CodeChunkLines - 1) / CodeChunkLines)
            var maxChars = 0
            var offset = 0
            while (offset < lines.size) {
                val end = minOf(offset + CodeChunkLines, lines.size)
                val gutter = buildString {
                    for (i in offset until end) {
                        if (i > offset) append('\n')
                        append(i + 1)
                    }
                }
                val code = buildAnnotatedString {
                    for (i in offset until end) {
                        if (i > offset) append('\n')
                        val line = lines[i]
                        if (line.length > maxChars) maxChars = line.length
                        if (line.isEmpty()) append(' ') else append(line)
                    }
                }
                built += CodeChunk(startLineNumber = offset + 1, gutter = gutter, code = code)
                offset = end
            }
            CodeData(lineCount = lines.size, maxLineChars = maxChars, chunks = built)
        }
    }
    val ready = data
    if (ready == null) {
        OrchCenteredLoader()
        return
    }
    val density = LocalDensity.current
    val fontScale = density.fontScale
    val digits = ready.lineCount.toString().length.coerceAtLeast(2)
    val gutterWidth = remember(digits, fontScale) { (digits * 8f * fontScale + 14f).dp }
    val textMeasurer = rememberTextMeasurer()
    val minCodeWidth = remember(ready.maxLineChars, density, fontScale) {
        val charWidthPx = textMeasurer.measure("M", style = CodeTextStyle).size.width
        with(density) { (charWidthPx * ready.maxLineChars).toDp() }
    }
    val horizontalScroll = key(artifactKey) { rememberScrollState() }
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val gutterColor = colors.textTertiary.copy(alpha = 0.7f)

    SelectionContainer {
        LazyColumn(
            cacheWindow = LazyLayoutCacheWindow(aheadFraction = 0.5f, behindFraction = 0.3f),
            contentPadding = PaddingValues(start = 6.dp, end = 16.dp, top = 4.dp, bottom = if (bottomInset) 96.dp else 16.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            itemsIndexed(ready.chunks, key = { _, chunk -> chunk.startLineNumber }) { _, chunk ->
                Row(modifier = Modifier.fillMaxWidth()) {
                    DisableSelection {
                        Text(
                            text = chunk.gutter,
                            style = OrchTextStyles.CodeTabular,
                            color = gutterColor,
                            textAlign = TextAlign.End,
                            modifier = Modifier.width(gutterWidth)
                        )
                    }
                    Spacer(Modifier.width(14.dp))
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .horizontalScroll(horizontalScroll)
                    ) {
                        Text(
                            text = chunk.code,
                            style = CodeTextStyle,
                            color = scheme.onSurface,
                            softWrap = false,
                            modifier = Modifier.widthIn(min = minCodeWidth)
                        )
                    }
                }
            }
        }
    }
}
