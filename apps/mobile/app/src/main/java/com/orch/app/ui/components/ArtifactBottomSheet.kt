package com.orch.app.ui.components

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.pdf.ExperimentalPdfApi
import androidx.pdf.PdfDocument
import androidx.pdf.SandboxedPdfLoader
import androidx.pdf.compose.PdfViewer
import androidx.pdf.compose.PdfViewerState
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactState
import com.orch.app.ui.chat.ChatMarkdown
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import me.saket.telephoto.zoomable.coil3.ZoomableAsyncImage
import java.io.File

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

    val ready = state as? ArtifactState.Ready
    val launcher = rememberLauncherForActivityResult(CreateDocumentWithMime()) { uri ->
        if (uri != null) onSave(uri)
    }
    val download = {
        val current = state as? ArtifactState.Ready
        if (current != null && !saving) {
            launcher.launch(current.name to (current.mime.ifBlank { DEFAULT_MIME }))
        }
    }
    val name = when (state) {
        is ArtifactState.Loading -> state.name
        is ArtifactState.Failed -> state.name
        is ArtifactState.Ready -> state.name
        ArtifactState.Hidden -> ""
    }
    val subtitle = when (state) {
        is ArtifactState.Loading -> state.path
        is ArtifactState.Failed -> state.path
        is ArtifactState.Ready -> state.sizeBytes?.let { "${state.path}  ·  ${formatByteSize(it)}" } ?: state.path
        ArtifactState.Hidden -> ""
    }
    val canDownload = ready != null && ready.content !is ArtifactContent.Diff
    val copyText = (ready?.content as? ArtifactContent.Text)?.text
        ?: (ready?.content as? ArtifactContent.Diff)?.let { formatUnifiedPatch(it.document) }

    ArtifactViewerContent(
        state = state,
        name = name,
        subtitle = subtitle,
        canDownload = canDownload,
        copyText = copyText,
        saving = saving,
        download = download,
        onOpenFile = onOpenFile,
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
    saving: Boolean,
    download: () -> Unit,
    onOpenFile: (String) -> Unit,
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
                        contentDescription = "Copy contents"
                    )
                }
                if (canDownload) {
                    IconButton(
                        onClick = download,
                        enabled = !saving
                    ) {
                        if (saving) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.primary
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
                    is ArtifactContent.Pdf -> AndroidXPdfViewer(content.file)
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
    ZoomableAsyncImage(
        model = file,
        contentDescription = name,
        contentScale = ContentScale.Fit,
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
    )
}

private sealed interface PdfLoadState {
    data object Loading : PdfLoadState
    data class Ready(val document: PdfDocument) : PdfLoadState
    data class Failed(val message: String) : PdfLoadState
}

@OptIn(ExperimentalPdfApi::class)
@Composable
private fun AndroidXPdfViewer(file: File) {
    val context = LocalContext.current
    val pdfLoader = remember(context) { SandboxedPdfLoader(context) }
    val pdfViewerState = remember { PdfViewerState() }
    val fileKey = remember(file) { "${file.absolutePath}:${file.length()}:${file.lastModified()}" }

    val loadState by produceState<PdfLoadState>(PdfLoadState.Loading, fileKey) {
        value = try {
            val contentUri = runCatching {
                FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            }.getOrElse { Uri.fromFile(file) }
            val doc = pdfLoader.openDocument(uri = contentUri, password = null)
            PdfLoadState.Ready(doc)
        } catch (se: SecurityException) {
            PdfLoadState.Failed("This PDF is password protected. Download it to open it elsewhere.")
        } catch (_: Throwable) {
            PdfLoadState.Failed("This PDF can't be displayed. Download it to open it elsewhere.")
        }
    }

    DisposableEffect(loadState) {
        val doc = (loadState as? PdfLoadState.Ready)?.document
        onDispose {
            runCatching { (doc as? AutoCloseable)?.close() }
        }
    }

    when (val current = loadState) {
        PdfLoadState.Loading -> OrchCenteredSpinner()
        is PdfLoadState.Failed -> OrchEmptyMessage(current.message)
        is PdfLoadState.Ready -> PdfViewer(
            pdfDocument = current.document,
            state = pdfViewerState,
            modifier = Modifier.fillMaxSize()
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
