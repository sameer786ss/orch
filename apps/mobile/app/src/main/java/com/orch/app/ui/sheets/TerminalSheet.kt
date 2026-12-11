package com.orch.app.ui.sheets

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.terminal.TerminalStatus
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchObsidianDeep
import com.orch.app.ui.theme.OrchShimmerText
import com.orch.app.ui.theme.OrchSuccess

private data class QuickKey(val label: String, val sequence: String)

private val QUICK_KEYS = listOf(
    QuickKey("Ctrl+C", "\u0003"),
    QuickKey("Ctrl+D", "\u0004"),
    QuickKey("Ctrl+Z", "\u001A"),
    QuickKey("Ctrl+L", "\u000C"),
    QuickKey("Tab", "\t"),
    QuickKey("Esc", "\u001B"),
    QuickKey("↑", "\u001B[A"),
    QuickKey("↓", "\u001B[B"),
    QuickKey("←", "\u001B[D"),
    QuickKey("→", "\u001B[C"),
    QuickKey("Enter", "\r")
)

@Composable
fun TerminalSheet(
    repoName: String,
    workspace: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onResize: (cols: Int, rows: Int) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchBottomSheet(
        onDismiss = onDismiss,
        fullScreen = true
    ) {
        TerminalPanelContent(
            repoName = repoName,
            workspace = workspace,
            terminal = terminal,
            onConnect = onConnect,
            onInput = onInput,
            onResize = onResize,
            onClear = onClear,
            onDisconnect = onDisconnect,
            onDismiss = onDismiss
        )
    }
}

@Composable
fun TerminalPanelContent(
    repoName: String,
    workspace: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onResize: (cols: Int, rows: Int) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    var command by rememberSaveable { mutableStateOf("") }
    var measuredCols by remember { mutableIntStateOf(80) }
    var measuredRows by remember { mutableIntStateOf(24) }
    val listState = rememberLazyListState()
    var followOutput by rememberSaveable { mutableStateOf(true) }

    val onSurfaceColor = MaterialTheme.colorScheme.onSurface
    val cursorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)
    val termStyle = remember(onSurfaceColor) {
        OrchMonoBody.copy(color = onSurfaceColor)
    }

    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to !listState.canScrollForward }
            .collect { (scrolling, atBottom) ->
                if (scrolling || atBottom) followOutput = atBottom
            }
    }

    LaunchedEffect(terminal.revision, terminal.rows.size, terminal.isAltScreen, followOutput) {
        val count = terminal.rows.size
        if (count > 0 && (terminal.isAltScreen || (followOutput && !listState.isScrollInProgress))) {
            listState.scrollToItem(count - 1)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        val statusLabel = when (terminal.status) {
            TerminalStatus.Connected -> terminal.title.ifBlank { "Connected" }
            TerminalStatus.Connecting -> "Connecting"
            TerminalStatus.Exited -> "Exited"
            TerminalStatus.Disconnected -> "Disconnected"
        }

        OrchSheetHeader(
            title = "Terminal",
            subtitleContent = {
                if (terminal.status == TerminalStatus.Connecting) {
                    OrchShimmerText(
                        text = "$repoName · $statusLabel",
                        style = MaterialTheme.typography.bodySmall
                    )
                } else {
                    val dotColor = if (terminal.status == TerminalStatus.Connected) {
                        OrchSuccess
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dotColor))
                        Text(
                            text = "$repoName · $statusLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            },
            onClose = onDismiss,
            actions = {
                IconButton(onClick = onClear) {
                    Codicon(
                        glyph = Codicons.ClearAll,
                        contentDescription = "Clear output",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                if (terminal.status == TerminalStatus.Connected || terminal.status == TerminalStatus.Connecting) {
                    IconButton(onClick = onDisconnect) {
                        Codicon(
                            glyph = Codicons.PrimitiveSquare,
                            contentDescription = "Disconnect",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                } else {
                    IconButton(onClick = { onConnect(workspace, measuredCols, measuredRows) }) {
                        Codicon(
                            glyph = Codicons.Refresh,
                            contentDescription = "Reconnect",
                            tint = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }
        )

        terminal.error?.let { err ->
            OrchBanner(
                text = err,
                isError = true,
                modifier = Modifier.padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
            )
        }

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(OrchObsidianDeep)
                .padding(horizontal = 12.dp, vertical = 10.dp)
        ) {
            val density = LocalDensity.current
            val measurer = rememberTextMeasurer()
            val cell = remember(termStyle, density) { measurer.measure("M", termStyle).size }
            val cols = remember(maxWidth, cell, density) {
                val widthPx = with(density) { maxWidth.toPx() }
                (widthPx / cell.width.coerceAtLeast(1)).toInt().coerceIn(20, 240)
            }
            val rows = remember(maxHeight, cell, density) {
                val heightPx = with(density) { maxHeight.toPx() }
                (heightPx / cell.height.coerceAtLeast(1)).toInt().coerceIn(8, 100)
            }

            LaunchedEffect(cols, rows) {
                measuredCols = cols
                measuredRows = rows
            }
            LaunchedEffect(workspace) {
                onConnect(workspace, cols, rows)
            }
            LaunchedEffect(cols, rows, terminal.status) {
                if (terminal.status == TerminalStatus.Connected) {
                    onResize(cols, rows)
                }
            }

            if (terminal.rows.isEmpty()) {
                Text(
                    text = when (terminal.status) {
                        TerminalStatus.Connecting -> "Connecting to cloud terminal…"
                        TerminalStatus.Connected -> "Shell ready."
                        TerminalStatus.Exited -> "Session exited. Tap refresh to reconnect."
                        TerminalStatus.Disconnected -> "Disconnected."
                    },
                    style = termStyle,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                SelectionContainer {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize()
                    ) {
                        itemsIndexed(
                            items = terminal.rows,
                            key = { _, row -> row.id }
                        ) { index, row ->
                            val isCursorRow = terminal.status == TerminalStatus.Connected &&
                                terminal.cursorVisible &&
                                index == terminal.cursorRowIndex
                            Text(
                                text = row.content,
                                style = termStyle,
                                softWrap = false,
                                maxLines = 1,
                                modifier = if (isCursorRow) {
                                    Modifier.drawBehind {
                                        val cx = (terminal.cursorCol * cell.width).toFloat()
                                        drawRect(
                                            color = cursorColor,
                                            topLeft = Offset(cx, 0f),
                                            size = Size(cell.width.toFloat().coerceAtLeast(2f), size.height)
                                        )
                                    }
                                } else {
                                    Modifier
                                }
                            )
                        }
                    }
                }
            }
        }

        OrchDivider()

        val terminalConnected = terminal.status == TerminalStatus.Connected
        Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 4.dp)
        ) {
            QUICK_KEYS.forEach { key ->
                Surface(
                    onClick = { onInput(key.sequence) },
                    enabled = terminalConnected,
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.85f),
                    border = OrchGlass.CardBorder,
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .heightIn(min = 38.dp)
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.padding(horizontal = 12.dp)
                    ) {
                        Text(
                            text = key.label,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (terminalConnected) {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                            }
                        )
                    }
                }
            }
        }

        Surface(
            color = OrchObsidianDeep.copy(alpha = 0.92f),
            shape = CircleShape,
            border = OrchGlass.CardBorderHighlighted,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 12.dp, bottom = 12.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp)
            ) {
                Box(modifier = Modifier.weight(1f).padding(vertical = 8.dp)) {
                    if (command.isEmpty()) {
                        Text(
                            text = "Run command…",
                            style = OrchMonoBody,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    BasicTextField(
                        value = command,
                        onValueChange = { command = it },
                        singleLine = true,
                        textStyle = termStyle,
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.None,
                            imeAction = ImeAction.Send
                        ),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (terminal.status == TerminalStatus.Connected) {
                                    onInput(command + "\r")
                                    command = ""
                                }
                            }
                        ),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                IconButton(
                    enabled = terminal.status == TerminalStatus.Connected,
                    onClick = {
                        onInput(command + "\r")
                        command = ""
                    }
                ) {
                    Codicon(
                        glyph = Codicons.Newline,
                        contentDescription = "Run command",
                        tint = if (terminal.status == TerminalStatus.Connected) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        }
                    )
                }
            }
        }
    }
}
