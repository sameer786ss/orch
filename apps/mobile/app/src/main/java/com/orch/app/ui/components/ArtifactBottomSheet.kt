package com.orch.app.ui.components

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.LruCache
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactState
import com.orch.app.data.DocxBlock
import com.orch.app.data.SheetTable
import com.orch.app.ui.chat.ChatMarkdown
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchMonoLabel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.File

@Composable
fun ArtifactModalBottomSheet(
    state: ArtifactState,
    saving: Boolean,
    onSave: (Uri) -> Unit,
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
    onSave: (Uri) -> Unit,
    onDismiss: () -> Unit
) {
    if (state is ArtifactState.Hidden) return

    val name: String
    val subtitle: String
    val mime: String
    val canDownload: Boolean
    val copyableText: String?
    when (state) {
        is ArtifactState.Ready -> {
            name = state.name
            subtitle = state.sizeBytes?.let { "${state.path}  ·  ${formatBytes(it)}" } ?: state.path
            mime = state.mime.ifBlank { DEFAULT_MIME }
            canDownload = true
            copyableText = when (val c = state.content) {
                is ArtifactContent.Text -> c.text
                is ArtifactContent.Html -> c.text
                is ArtifactContent.Svg -> c.text
                is ArtifactContent.Table -> c.rawText
                else -> null
            }
        }
        is ArtifactState.Failed -> {
            name = state.name
            subtitle = state.path
            mime = DEFAULT_MIME
            canDownload = false
            copyableText = null
        }
        is ArtifactState.Loading -> {
            name = state.name
            subtitle = state.path
            mime = DEFAULT_MIME
            canDownload = false
            copyableText = null
        }
        ArtifactState.Hidden -> return
    }

    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(state) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    val saveContract = remember { CreateDocumentWithMime() }
    val saveLauncher = rememberLauncherForActivityResult(saveContract) { destination ->
        if (destination != null) onSave(destination)
    }
    val download = {
        if (canDownload) {
            saveLauncher.launch(name to mime)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        OrchSheetHeader(
            title = name,
            subtitle = subtitle,
            leading = { FileIcon(name = name, size = 22.dp) },
            onClose = onDismiss,
            actions = {
                if (copyableText != null) {
                    IconButton(
                        onClick = {
                            scope.launch {
                                clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(name, copyableText)))
                                copied = true
                            }
                        }
                    ) {
                        Codicon(
                            resId = if (copied) Codicons.Check else Codicons.Copy,
                            contentDescription = if (copied) "Copied" else "Copy contents",
                            tint = if (copied) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
                if (saving) {
                    Box(modifier = Modifier.size(OrchDimens.TouchTarget), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                } else if (canDownload) {
                    IconButton(onClick = download) {
                        Codicon(
                            resId = Codicons.Download,
                            contentDescription = "Download",
                            tint = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant)
        ) {
            when (state) {
                is ArtifactState.Loading -> OrchCenteredSpinner()
                is ArtifactState.Failed -> OrchEmptyMessage(
                    text = state.message,
                    isError = true
                )
                is ArtifactState.Ready -> when (val content = state.content) {
                    is ArtifactContent.Pdf -> PdfViewer(content.file)
                    is ArtifactContent.Image -> ImageViewer(content.file, name)
                    is ArtifactContent.Svg -> SvgViewer(content, name)
                    is ArtifactContent.Html -> HtmlViewer(content, name)
                    is ArtifactContent.Table -> TableViewer(content, name)
                    is ArtifactContent.Docx -> DocxViewer(content.blocks)
                    is ArtifactContent.Spreadsheet -> SpreadsheetViewer(content.sheets)
                    is ArtifactContent.Text -> TextViewer(content, name)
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
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)
        if (truncated) {
            OrchBanner(
                text = "Preview is truncated. Download the file to get all of it.",
                isError = true,
                modifier = Modifier.padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
            )
        }
    }
}

@Composable
private fun SvgViewer(content: ArtifactContent.Svg, fileName: String) {
    var showSource by rememberSaveable(fileName) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxSize()) {
        PreviewModeToolbar(
            showSource = showSource,
            onToggle = { showSource = it },
            truncated = content.truncated
        )
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (showSource) {
                CodeView(content.text, fileName)
            } else {
                ImageViewer(content.file, fileName)
            }
        }
    }
}

@Composable
private fun HtmlViewer(content: ArtifactContent.Html, fileName: String) {
    var showSource by rememberSaveable(fileName) { mutableStateOf(false) }
    val wrappedHtml = remember(content.text) {
        val guardStyle = "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,maximum-scale=1\"><style>html,body{max-width:100%!important;overflow-x:hidden!important;overflow-wrap:anywhere;word-break:break-word;box-sizing:border-box}*,*::before,*::after{box-sizing:border-box;max-width:100%!important}pre,code{white-space:pre-wrap!important;overflow-wrap:anywhere!important;word-break:break-word!important}table{width:100%!important;table-layout:fixed!important}th,td{overflow-wrap:anywhere!important;word-break:break-word!important}</style>"
        "$guardStyle${content.text}"
    }
    Column(modifier = Modifier.fillMaxSize()) {
        PreviewModeToolbar(
            showSource = showSource,
            onToggle = { showSource = it },
            truncated = content.truncated
        )
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (showSource) {
                CodeView(content.text, fileName)
            } else {
                AndroidView(
                    factory = { ctx ->
                        WebView(ctx).apply {
                            isHorizontalScrollBarEnabled = false
                            settings.javaScriptEnabled = false
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            settings.blockNetworkLoads = true
                            settings.useWideViewPort = false
                            settings.loadWithOverviewMode = true
                            settings.cacheMode = WebSettings.LOAD_NO_CACHE
                            webViewClient = object : WebViewClient() {
                                override fun shouldInterceptRequest(
                                    view: WebView?,
                                    request: WebResourceRequest?
                                ): WebResourceResponse? {
                                    val scheme = request?.url?.scheme?.lowercase()
                                    if (scheme != "about" && scheme != "data") {
                                        return WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))
                                    }
                                    return super.shouldInterceptRequest(view, request)
                                }

                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    request: WebResourceRequest?
                                ): Boolean = true
                            }
                        }
                    },
                    update = { webView ->
                        webView.loadDataWithBaseURL(null, wrappedHtml, "text/html", "UTF-8", null)
                    },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}

@Composable
private fun TableViewer(content: ArtifactContent.Table, fileName: String) {
    var showSource by rememberSaveable(fileName) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxSize()) {
        PreviewModeToolbar(
            showSource = showSource,
            onToggle = { showSource = it },
            truncated = content.truncated
        )
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (showSource) {
                CodeView(content.rawText, fileName)
            } else {
                DataGridTable(headers = content.headers, rows = content.rows)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SpreadsheetViewer(sheets: List<SheetTable>) {
    var activeTab by rememberSaveable { mutableIntStateOf(0) }
    val safeTab = activeTab.coerceIn(0, (sheets.size - 1).coerceAtLeast(0))
    val currentSheet = sheets.getOrNull(safeTab) ?: return

    Column(modifier = Modifier.fillMaxSize()) {
        if (sheets.size > 1) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
            ) {
                sheets.forEachIndexed { idx, sheet ->
                    OrchActionChip(
                        label = sheet.name,
                        selected = idx == safeTab,
                        onClick = { activeTab = idx }
                    )
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outline)
        }
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            DataGridTable(headers = currentSheet.headers, rows = currentSheet.rows)
        }
    }
}

@Composable
private fun DataGridTable(headers: List<String>, rows: List<List<String>>) {
    val colCount = maxOf(headers.size, rows.maxOfOrNull { it.size } ?: 0)
    if (colCount == 0) {
        OrchEmptyMessage("Empty table")
        return
    }
    val colWeights = remember(headers, rows, colCount) {
        List(colCount) { col ->
            val hLen = headers.getOrNull(col)?.length ?: 0
            val rLen = rows.maxOfOrNull { it.getOrNull(col)?.length ?: 0 } ?: 0
            maxOf(hLen, rLen).coerceIn(4, 28).toFloat()
        }
    }
    val dividerColor = MaterialTheme.colorScheme.outline
    val cellDivider = dividerColor.copy(alpha = 0.6f)

    LazyColumn(
        modifier = Modifier.fillMaxSize()
    ) {
        if (headers.isNotEmpty()) {
            item(key = "header") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(IntrinsicSize.Min)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    ) {
                        colWeights.forEachIndexed { col, weight ->
                            if (col > 0) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxHeight()
                                        .width(1.dp)
                                        .background(dividerColor)
                                )
                            }
                            Text(
                                text = headers.getOrNull(col).orEmpty(),
                                style = OrchMonoLabel.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurface,
                                softWrap = true,
                                modifier = Modifier
                                    .weight(weight)
                                    .padding(horizontal = 8.dp, vertical = 8.dp)
                            )
                        }
                    }
                    HorizontalDivider(color = dividerColor, modifier = Modifier.fillMaxWidth())
                }
            }
        }
        itemsIndexed(rows, key = { idx, _ -> idx }) { rowIdx, row ->
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Min)
                        .background(
                            if (rowIdx % 2 == 1) MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.35f)
                            else Color.Transparent
                        )
                ) {
                    colWeights.forEachIndexed { col, weight ->
                        if (col > 0) {
                            Box(
                                modifier = Modifier
                                    .fillMaxHeight()
                                    .width(1.dp)
                                    .background(cellDivider)
                            )
                        }
                        Text(
                            text = row.getOrNull(col).orEmpty(),
                            style = OrchMonoBody,
                            color = MaterialTheme.colorScheme.onSurface,
                            softWrap = true,
                            modifier = Modifier
                                .weight(weight)
                                .padding(horizontal = 8.dp, vertical = 6.dp)
                        )
                    }
                }
                HorizontalDivider(color = cellDivider, modifier = Modifier.fillMaxWidth())
            }
        }
    }
}

@Composable
private fun DocxViewer(blocks: List<DocxBlock>) {
    SelectionContainer {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = OrchDimens.ScreenPadding, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            itemsIndexed(blocks, key = { idx, _ -> idx }) { _, block ->
                when (block) {
                    is DocxBlock.Heading -> {
                        val style = when (block.level) {
                            1 -> MaterialTheme.typography.headlineSmall
                            2 -> MaterialTheme.typography.titleLarge
                            3 -> MaterialTheme.typography.titleMedium
                            else -> MaterialTheme.typography.titleSmall
                        }
                        Text(
                            text = block.text,
                            style = style,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                    is DocxBlock.Paragraph -> {
                        Text(
                            text = if (block.isListItem) "•  ${block.text}" else block.text,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = if (block.isListItem) Modifier.padding(start = 12.dp) else Modifier
                        )
                    }
                    is DocxBlock.Table -> {
                        val headers = block.rows.firstOrNull().orEmpty()
                        val body = if (block.rows.size > 1) block.rows.drop(1) else emptyList()
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(220.dp)
                                .clip(MaterialTheme.shapes.small)
                                .border(1.dp, MaterialTheme.colorScheme.outline, MaterialTheme.shapes.small)
                        ) {
                            DataGridTable(headers = headers, rows = body)
                        }
                    }
                }
            }
        }
    }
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
    private val lock = Mutex()
    private var closed = false

    suspend fun render(index: Int, widthPx: Int): ImageBitmap? = lock.withLock {
        currentCoroutineContext().ensureActive()
        if (closed || index !in pageSizes.indices) return@withLock null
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

    fun close() {
        if (!closed) {
            closed = true
            runCatching { renderer.close() }
            runCatching { descriptor.close() }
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
    var activeSession by remember(fileKey) { mutableStateOf<PdfSession?>(null) }
    val load by produceState<PdfLoad>(PdfLoad.Loading, fileKey) {
        val opened = withContext(Dispatchers.IO) { openPdfSession(file) }
        if (opened is PdfLoad.Ready) activeSession = opened.session
        value = opened
    }
    DisposableEffect(fileKey) {
        onDispose { activeSession?.close() }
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
            .background(MaterialTheme.colorScheme.surfaceVariant)
    ) {
        val density = LocalDensity.current
        val contentWidth = (maxWidth - 16.dp).coerceAtLeast(1.dp)
        val widthPx = with(density) { contentWidth.roundToPx() }.coerceIn(1, MAX_PAGE_WIDTH_PX)
        val cache = remember(session, widthPx) { PageCache() }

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
            .border(1.dp, MaterialTheme.colorScheme.outline, shape)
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
private fun ImageViewer(file: File, title: String) {
    val context = LocalContext.current
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    var bounds by remember { mutableStateOf(IntSize.Zero) }

    val transform = rememberTransformableState { zoom, pan, _ ->
        val newScale = (scale * zoom).coerceIn(1f, MAX_ZOOM)
        val limitX = bounds.width * (newScale - 1f) / 2f
        val limitY = bounds.height * (newScale - 1f) / 2f
        offset = Offset(
            x = (offset.x + pan.x).coerceIn(-limitX, limitX),
            y = (offset.y + pan.y).coerceIn(-limitY, limitY)
        )
        scale = newScale
    }
    val request = remember(file) {
        ImageRequest.Builder(context)
            .data(file)
            .memoryCachePolicy(CachePolicy.DISABLED)
            .diskCachePolicy(CachePolicy.DISABLED)
            .build()
    }

    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .fillMaxSize()
            .onSizeChanged { bounds = it }
            .transformable(state = transform, canPan = { scale > 1f })
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = {
                    if (scale > 1f) {
                        scale = 1f
                        offset = Offset.Zero
                    } else {
                        scale = DOUBLE_TAP_ZOOM
                    }
                })
            }
    ) {
        AsyncImage(
            model = request,
            contentDescription = title,
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = scale
                    scaleY = scale
                    translationX = offset.x
                    translationY = offset.y
                }
        )
    }
}

@Composable
private fun TextViewer(content: ArtifactContent.Text, fileName: String) {
    var showRawMarkdown by rememberSaveable(fileName) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxSize()) {
        if (content.markdown) {
            PreviewModeToolbar(
                showSource = showRawMarkdown,
                onToggle = { showRawMarkdown = it },
                truncated = content.truncated
            )
        } else if (content.truncated) {
            OrchBanner(
                text = "Preview is truncated. Download the file to get all of it.",
                isError = true,
                modifier = Modifier.padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
            )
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
        value = withContext(Dispatchers.Default) { highlightCodeLines(text, fileName) }
    }
    val ready = lines
    if (ready == null) {
        OrchCenteredSpinner()
        return
    }
    val style = OrchMonoBody
    val digits = remember(ready.size) { ready.size.toString().length.coerceAtLeast(2) }
    val gutterWidth = remember(digits) { (digits * 9 + 10).dp }

    SelectionContainer {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.surfaceVariant),
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)
        ) {
            itemsIndexed(ready, key = { index, _ -> index }) { index, line ->
                Row(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = (index + 1).toString(),
                        style = style,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f),
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(gutterWidth)
                    )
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

private fun formatBytes(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "%.1f KB".format(bytes / 1024.0)
    else -> "%.2f MB".format(bytes / (1024.0 * 1024.0))
}

private const val DEFAULT_MIME = "application/octet-stream"
private const val MAX_PAGE_WIDTH_PX = 1600
private const val MAX_PAGE_HEIGHT_PX = 4096
private const val PAGE_CACHE_BYTES = 32 * 1024 * 1024
private const val MAX_ZOOM = 5f
private const val DOUBLE_TAP_ZOOM = 2.5f
