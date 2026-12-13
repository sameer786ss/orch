package com.orch.app.ui.sheets

import android.graphics.Typeface
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orch.app.terminal.TerminalStatus
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchShimmerText
import com.orch.app.ui.theme.OrchSuccess
import org.connectbot.terminal.Terminal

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

private const val INITIAL_FONT_SP = 12f
private const val MONOSPACE_WIDTH_RATIO = 0.6f
private const val MONOSPACE_LINE_RATIO = 1.35f

@Composable
fun TerminalSheet(
    repoName: String,
    workspace: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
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
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    val focusRequester = remember { FocusRequester() }
    val uriHandler = LocalUriHandler.current
    var measuredCols by remember { mutableIntStateOf(0) }
    var measuredRows by remember { mutableIntStateOf(0) }

    LaunchedEffect(workspace, measuredCols, measuredRows) {
        if (measuredCols > 0 && measuredRows > 0) {
            onConnect(workspace, measuredCols, measuredRows)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        val statusLabel = when (terminal.status) {
            TerminalStatus.Connected -> "Connected"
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
                    IconButton(onClick = {
                        val cols = if (measuredCols > 0) measuredCols else 80
                        val rows = if (measuredRows > 0) measuredRows else 24
                        onConnect(workspace, cols, rows)
                    }) {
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

        val terminalBg = MaterialTheme.colorScheme.surfaceContainerLowest
        val terminalFg = MaterialTheme.colorScheme.onSurface
        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(terminalBg)
                .padding(horizontal = 6.dp, vertical = 4.dp)
        ) {
            val estCols = (maxWidth.value / (INITIAL_FONT_SP * MONOSPACE_WIDTH_RATIO)).toInt().coerceIn(20, 240)
            val estRows = (maxHeight.value / (INITIAL_FONT_SP * MONOSPACE_LINE_RATIO)).toInt().coerceIn(8, 100)
            if (measuredCols == 0 || measuredRows == 0) {
                measuredCols = estCols
                measuredRows = estRows
            }

            val emulator = terminal.emulator
            if (emulator != null) {
                Terminal(
                    terminalEmulator = emulator,
                    modifier = Modifier.fillMaxSize(),
                    typeface = Typeface.MONOSPACE,
                    initialFontSize = INITIAL_FONT_SP.sp,
                    minFontSize = 8.sp,
                    maxFontSize = 24.sp,
                    backgroundColor = terminalBg,
                    foregroundColor = terminalFg,
                    keyboardEnabled = terminal.status == TerminalStatus.Connected,
                    showSoftKeyboard = true,
                    focusRequester = focusRequester,
                    modifierManager = terminal.modifiers,
                    onHyperlinkClick = { url -> runCatching { uriHandler.openUri(url) } },
                )
            } else {
                Text(
                    text = if (terminal.status == TerminalStatus.Connecting) {
                        "Connecting to cloud terminal…"
                    } else {
                        "Tap Reconnect to start a shell."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.align(Alignment.Center)
                )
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
                .padding(horizontal = 12.dp, vertical = 6.dp)
        ) {
            FilterChip(
                selected = terminal.modifiers.ctrlActive,
                enabled = terminalConnected,
                onClick = { terminal.modifiers.toggleCtrl() },
                label = { Text("Ctrl", style = MaterialTheme.typography.labelMedium) }
            )
            FilterChip(
                selected = terminal.modifiers.altActive,
                enabled = terminalConnected,
                onClick = { terminal.modifiers.toggleAlt() },
                label = { Text("Alt", style = MaterialTheme.typography.labelMedium) }
            )
            QUICK_KEYS.forEach { key ->
                OrchActionChip(
                    label = key.label,
                    enabled = terminalConnected,
                    onClick = { onInput(key.sequence) },
                    labelStyle = MaterialTheme.typography.labelMedium
                )
            }
        }
    }
}
