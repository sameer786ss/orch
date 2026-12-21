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
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import com.orch.app.data.OrchSentry
import com.orch.app.terminal.TerminalStatus
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.CodiconLoading
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import org.connectbot.terminal.Terminal
import java.util.Locale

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

private val SAFE_TERMINAL_SCHEMES = setOf("http", "https", "mailto")

private const val INITIAL_FONT_SP = 12f
private const val MONOSPACE_WIDTH_RATIO = 0.6f
private const val MONOSPACE_LINE_RATIO = 1.35f

@Composable
fun TerminalSheet(
    repoName: String,
    workspace: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onResize: (cols: Int, rows: Int) -> Unit,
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
            onResize = onResize,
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
    onResize: (cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    val focusRequester = remember { FocusRequester() }
    val uriHandler = LocalUriHandler.current
    var measuredCols by remember { mutableIntStateOf(0) }
    var measuredRows by remember { mutableIntStateOf(0) }
    var userDisconnected by rememberSaveable(workspace) { mutableStateOf(false) }

    LaunchedEffect(workspace, measuredCols, measuredRows, userDisconnected) {
        if (measuredCols <= 0 || measuredRows <= 0) return@LaunchedEffect
        if (terminal.status == TerminalStatus.Connected) {
            onResize(measuredCols, measuredRows)
        } else if (!userDisconnected && terminal.status == TerminalStatus.Disconnected && terminal.error == null) {
            onConnect(workspace, measuredCols, measuredRows)
        }
    }

    LaunchedEffect(terminal.emulator, terminal.status) {
        if (terminal.emulator != null && terminal.status == TerminalStatus.Connected) {
            runCatching { focusRequester.requestFocus() }
        }
    }

    val reconnect: () -> Unit = {
        userDisconnected = false
        val cols = if (measuredCols > 0) measuredCols else 80
        val rows = if (measuredRows > 0) measuredRows else 24
        onConnect(workspace, cols, rows)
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
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        CodiconLoading(
                            size = 13.dp,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "$repoName · $statusLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                } else {
                    val dotColor = when (terminal.status) {
                        TerminalStatus.Connected -> OrchTheme.colors.success
                        TerminalStatus.Exited -> OrchTheme.colors.warning
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(dotColor))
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
                IconButton(
                    onClick = onClear,
                    enabled = terminal.emulator != null
                ) {
                    Codicon(
                        glyph = Codicons.ClearAll,
                        contentDescription = "Clear output",
                        tint = if (terminal.emulator != null) {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
                        }
                    )
                }
                if (terminal.status == TerminalStatus.Connected || terminal.status == TerminalStatus.Connecting) {
                    IconButton(onClick = {
                        userDisconnected = true
                        onDisconnect()
                    }) {
                        Codicon(
                            glyph = Codicons.PrimitiveSquare,
                            contentDescription = "Disconnect",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                } else {
                    IconButton(onClick = reconnect) {
                        Codicon(
                            glyph = Codicons.Refresh,
                            contentDescription = if (terminal.emulator == null) "Connect" else "Reconnect",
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
                actionLabel = "Retry",
                onAction = reconnect,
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
            LaunchedEffect(estCols, estRows) {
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
                    onHyperlinkClick = { url ->
                        val scheme = runCatching { url.toUri().scheme?.lowercase(Locale.ROOT) }.getOrNull()
                        if (scheme in SAFE_TERMINAL_SCHEMES) {
                            runCatching { uriHandler.openUri(url) }.onFailure { err ->
                                OrchSentry.captureError(err, area = "ui", action = "terminal_open_uri")
                            }
                        }
                    },
                )
            } else {
                Text(
                    text = if (terminal.status == TerminalStatus.Connecting) {
                        "Connecting to cloud terminal…"
                    } else {
                        "Tap Connect to start a shell."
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
            OrchActionChip(
                label = "Ctrl",
                selected = terminal.modifiers.ctrlActive,
                enabled = terminalConnected,
                onClick = { terminal.modifiers.toggleCtrl() },
                labelStyle = MaterialTheme.typography.labelMedium
            )
            OrchActionChip(
                label = "Alt",
                selected = terminal.modifiers.altActive,
                enabled = terminalConnected,
                onClick = { terminal.modifiers.toggleAlt() },
                labelStyle = MaterialTheme.typography.labelMedium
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
