package com.orch.app.ui.sheets

import androidx.compose.ui.res.stringResource
import android.graphics.Paint
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.res.ResourcesCompat
import com.orch.app.R
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.terminal.TerminalModifierController
import com.orch.app.terminal.TerminalStatus
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchIconGroup
import com.orch.app.ui.components.OrchIconGroupItem
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.OrchTopBar
import com.orch.app.ui.components.RequestInitialFocus
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDarkColorsOverlay
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.TerminalBackground
import com.orch.app.ui.theme.TerminalForeground
import org.connectbot.terminal.Terminal

private data class QuickKey(val label: String, val sequence: String, val description: String)

private val QuickKeys = listOf(
    QuickKey("Esc", "\u001B", "Escape"),
    QuickKey("Tab", "\t", "Tab"),
    QuickKey("↑", "\u001B[A", "Arrow up"),
    QuickKey("↓", "\u001B[B", "Arrow down"),
    QuickKey("←", "\u001B[D", "Arrow left"),
    QuickKey("→", "\u001B[C", "Arrow right"),
    QuickKey("^C", "\u0003", "Control C"),
    QuickKey("^D", "\u0004", "Control D"),
    QuickKey("^Z", "\u001A", "Control Z"),
    QuickKey("^L", "\u000C", "Control L"),
    QuickKey("⏎", "\r", "Enter")
)

private const val InitialFontSp = 12f

@Composable
fun TerminalPanelContent(
    workspaceLabel: String,
    workspaceUri: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchDarkColorsOverlay {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(TerminalBackground)
        ) {
            TerminalContent(
                workspaceLabel = workspaceLabel,
                workspaceUri = workspaceUri,
                terminal = terminal,
                onConnect = onConnect,
                onInput = onInput,
                onClear = onClear,
                onDisconnect = onDisconnect,
                onDismiss = onDismiss
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TerminalContent(
    workspaceLabel: String,
    workspaceUri: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val fontPx = with(LocalDensity.current) { InitialFontSp.sp.toPx() }
    val focusRequester = remember { FocusRequester() }
    val typeface = remember(context) {
        requireNotNull(ResourcesCompat.getFont(context, R.font.monaspace_neon_regular))
    }
    val metrics = remember(typeface, fontPx) {
        val paint = Paint().apply { textSize = fontPx }
        paint.typeface = typeface
        paint.measureText("M") to paint.fontSpacing
    }
    var viewport by remember { mutableStateOf(IntSize.Zero) }
    val cols = (viewport.width / metrics.first).toInt()
    val rows = (viewport.height / metrics.second).toInt()
    val measured = cols > 0 && rows > 0
    val sameWorkspace = normalizeWorkspacePath(terminal.workspace) == normalizeWorkspacePath(workspaceUri)
    val activeTerminal = if (sameWorkspace) terminal else remember(terminal.modifiers) {
        TerminalUi(modifiers = terminal.modifiers)
    }
    val connected = activeTerminal.status == TerminalStatus.Connected
    val live = connected || activeTerminal.status == TerminalStatus.Connecting

    LaunchedEffect(workspaceUri, measured, sameWorkspace, activeTerminal.status) {
        if (measured && activeTerminal.status == TerminalStatus.Disconnected &&
            activeTerminal.error == null && activeTerminal.emulator == null
        ) {
            onConnect(workspaceUri, cols, rows)
        }
    }

    val reconnect: () -> Unit = { if (measured) onConnect(workspaceUri, cols, rows) }

    Column(modifier = Modifier.fillMaxSize()) {
        OrchTopBar(
            windowInsets = WindowInsets(0),
            leading = {
                OrchIconButton(glyph = Symbols.Close, contentDescription = "Close terminal", onClick = onDismiss)
            },
            title = {
                Column(modifier = Modifier.padding(start = 2.dp)) {
                    Text(
                        text = stringResource(R.string.terminal),
                        style = MaterialTheme.typography.titleMedium,
                        color = scheme.onSurface,
                        maxLines = 1
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        when (activeTerminal.status) {
                            TerminalStatus.Connecting -> OrchLoader(size = 12.dp, color = scheme.onSurfaceVariant)
                            TerminalStatus.Connected -> OrchStatusDot(color = colors.success, size = 7.dp)
                            else -> OrchStatusDot(color = scheme.onSurfaceVariant, size = 7.dp)
                        }
                        Text(
                            text = "$workspaceLabel · ${statusLabel(activeTerminal.status)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = scheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            },
            actions = {
                OrchIconGroup {
                    OrchIconGroupItem(
                        contentDescription = "Clear output",
                        onClick = onClear,
                        enabled = activeTerminal.emulator != null
                    ) {
                        Symbol(Symbols.InkEraser, contentDescription = null, size = 20.dp)
                    }
                    if (live) {
                        OrchIconGroupItem(
                            contentDescription = stringResource(R.string.disconnect),
                            onClick = onDisconnect
                        ) {
                            Symbol(Symbols.PowerSettingsNew, contentDescription = null, size = 20.dp)
                        }
                    } else {
                        OrchIconGroupItem(
                            contentDescription = if (activeTerminal.emulator == null) "Connect" else "Reconnect",
                            onClick = reconnect,
                            enabled = measured
                        ) {
                            Symbol(Symbols.Refresh, contentDescription = null, size = 20.dp)
                        }
                    }
                }
            },
        )

        activeTerminal.error?.let { message ->
            OrchNotice(
                text = message,
                isError = true,
                actionLabel = stringResource(R.string.retry),
                onAction = reconnect,
                modifier = Modifier.padding(horizontal = OrchDimens.PageGutter, vertical = 4.dp)
            )
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp)
                .onSizeChanged { viewport = it }
        ) {
            val emulator = activeTerminal.emulator
            if (emulator != null) {
                key(emulator) { RequestInitialFocus(focusRequester, enabled = connected) }
                Terminal(
                    terminalEmulator = emulator,
                    modifier = Modifier.fillMaxSize(),
                    typeface = typeface,
                    initialFontSize = InitialFontSp.sp,
                    minFontSize = 8.sp,
                    maxFontSize = 24.sp,
                    backgroundColor = TerminalBackground,
                    foregroundColor = TerminalForeground,
                    keyboardEnabled = connected,
                    showSoftKeyboard = true,
                    focusRequester = focusRequester,
                    modifierManager = activeTerminal.modifiers,
                    onHyperlinkClick = { url ->
                        openExternalUri(uriHandler, url, area = "ui", action = "terminal_open_uri")
                    },
                )
            } else {
                Text(
                    text = if (activeTerminal.status == TerminalStatus.Connecting) "Starting a shell in $workspaceLabel…" else "Not connected",
                    style = MaterialTheme.typography.bodyMedium,
                    color = scheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.align(Alignment.Center)
                )
            }
        }

        QuickKeyBar(
            modifiers = activeTerminal.modifiers,
            enabled = connected,
            onInput = onInput
        )
    }
}

private fun statusLabel(status: TerminalStatus): String = when (status) {
    TerminalStatus.Connected -> "Connected"
    TerminalStatus.Connecting -> "Connecting"
    TerminalStatus.Exited -> "Exited"
    TerminalStatus.Disconnected -> "Disconnected"
}

@Composable
private fun QuickKeyBar(
    modifiers: TerminalModifierController,
    enabled: Boolean,
    onInput: (String) -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .background(scheme.surfaceContainer)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = 8.dp)
    ) {
        ModifierKey(label = "Ctrl", checked = modifiers.ctrlActive, enabled = enabled, onToggle = modifiers::toggleCtrl)
        ModifierKey(label = "Alt", checked = modifiers.altActive, enabled = enabled, onToggle = modifiers::toggleAlt)
        QuickKeys.forEach { key ->
            FilledTonalButton(
                onClick = { onInput(key.sequence) },
                enabled = enabled,
                shapes = ButtonDefaults.shapes(),
                contentPadding = PaddingValues(horizontal = 12.dp)
            ) {
                Text(
                    text = key.label,
                    style = OrchTextStyles.KeyLabel,
                    modifier = Modifier.clearAndSetSemantics { contentDescription = key.description }
                )
            }
        }
    }
}

@Composable
private fun ModifierKey(label: String, checked: Boolean, enabled: Boolean, onToggle: () -> Unit) {
    ToggleButton(
        checked = checked,
        onCheckedChange = { onToggle() },
        enabled = enabled,
        contentPadding = PaddingValues(horizontal = 12.dp)
    ) {
        Text(text = label, style = OrchTextStyles.KeyLabel)
    }
}
