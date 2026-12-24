package com.orch.app.ui.sheets

import android.graphics.Typeface
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonShapes
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.ToggleButtonShapes
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.res.ResourcesCompat
import com.orch.app.R
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.terminal.SandboxTerminal
import com.orch.app.terminal.TerminalModifierController
import com.orch.app.terminal.TerminalStatus
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchIconGroup
import com.orch.app.ui.components.OrchIconGroupItem
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDarkColorsOverlay
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.TerminalBackground
import com.orch.app.ui.theme.TerminalForeground
import kotlinx.coroutines.delay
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
private const val CellWidthRatio = 0.62f
private const val CellHeightRatio = 1.25f
private val KeyHeight = 38.dp

@Composable
fun TerminalSheet(
    workspaceLabel: String,
    workspaceUri: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onResize: (cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchDarkColorsOverlay {
        OrchSheet(onDismiss = onDismiss, fullScreen = true, containerColor = TerminalBackground) {
            TerminalContent(
                workspaceLabel = workspaceLabel,
                workspaceUri = workspaceUri,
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
}

@Composable
fun TerminalPanelContent(
    workspaceLabel: String,
    workspaceUri: String,
    terminal: TerminalUi,
    onConnect: (workspace: String, cols: Int, rows: Int) -> Unit,
    onResize: (cols: Int, rows: Int) -> Unit,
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
                onResize = onResize,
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
    onResize: (cols: Int, rows: Int) -> Unit,
    onInput: (String) -> Unit,
    onClear: () -> Unit,
    onDisconnect: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val fontScale = LocalDensity.current.fontScale
    val focusRequester = remember { FocusRequester() }
    val typeface = remember(context) {
        ResourcesCompat.getFont(context, R.font.monaspace_neon_regular) ?: Typeface.MONOSPACE
    }
    var measuredCols by remember { mutableIntStateOf(0) }
    var measuredRows by remember { mutableIntStateOf(0) }
    var userDisconnected by rememberSaveable(workspaceUri) { mutableStateOf(false) }
    val sameWorkspace = normalizeWorkspacePath(terminal.workspace) == normalizeWorkspacePath(workspaceUri)
    val activeTerminal = if (sameWorkspace) terminal else remember(terminal.modifiers) {
        TerminalUi(modifiers = terminal.modifiers)
    }
    val connected = activeTerminal.status == TerminalStatus.Connected
    val live = connected || activeTerminal.status == TerminalStatus.Connecting

    LaunchedEffect(workspaceUri, measuredCols, measuredRows, userDisconnected, sameWorkspace) {
        if (measuredCols <= 0 || measuredRows <= 0) return@LaunchedEffect
        if (connected) {
            delay(100)
            onResize(measuredCols, measuredRows)
        } else if (!userDisconnected && activeTerminal.status == TerminalStatus.Disconnected && activeTerminal.error == null) {
            onConnect(workspaceUri, measuredCols, measuredRows)
        }
    }

    LaunchedEffect(activeTerminal.emulator, activeTerminal.status) {
        if (activeTerminal.emulator != null && connected) {
            withFrameNanos {}
            runCatching { focusRequester.requestFocus() }
        }
    }

    val reconnect: () -> Unit = {
        userDisconnected = false
        onConnect(
            workspaceUri,
            if (measuredCols > 0) measuredCols else 80,
            if (measuredRows > 0) measuredRows else 24
        )
    }

    Column(modifier = Modifier.fillMaxSize()) {
        TopAppBar(
            windowInsets = WindowInsets(0),
            expandedHeight = OrchDimens.BarHeight,
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent),
            navigationIcon = {
                OrchIconButton(glyph = Symbols.Close, contentDescription = "Close terminal", onClick = onDismiss)
            },
            title = {
                Column(modifier = Modifier.padding(start = 2.dp)) {
                    Text(
                        text = "Terminal",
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
                            else -> OrchStatusDot(color = colors.textTertiary, size = 7.dp)
                        }
                        Text(
                            text = "$workspaceLabel · ${statusLabel(activeTerminal.status)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textTertiary,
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
                            contentDescription = "Disconnect",
                            onClick = {
                                userDisconnected = true
                                onDisconnect()
                            }
                        ) {
                            Symbol(Symbols.PowerSettingsNew, contentDescription = null, size = 20.dp)
                        }
                    } else {
                        OrchIconGroupItem(
                            contentDescription = if (activeTerminal.emulator == null) "Connect" else "Reconnect",
                            onClick = reconnect
                        ) {
                            Symbol(Symbols.Refresh, contentDescription = null, size = 20.dp)
                        }
                    }
                }
            },
            modifier = Modifier.padding(horizontal = 6.dp)
        )

        activeTerminal.error?.let { message ->
            OrchNotice(
                text = message,
                isError = true,
                actionLabel = "Retry",
                onAction = reconnect,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
            )
        }

        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp)
        ) {
            val scaledFontDp = (InitialFontSp * fontScale).coerceAtLeast(8f)
            val estCols = (maxWidth.value / (scaledFontDp * CellWidthRatio)).toInt()
                .coerceIn(SandboxTerminal.MIN_COLS, SandboxTerminal.MAX_COLS)
            val estRows = (maxHeight.value / (scaledFontDp * CellHeightRatio)).toInt()
                .coerceIn(SandboxTerminal.MIN_ROWS, SandboxTerminal.MAX_ROWS)
            LaunchedEffect(estCols, estRows) {
                measuredCols = estCols
                measuredRows = estRows
            }
            val emulator = activeTerminal.emulator
            if (emulator != null) {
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
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val keyShapes = ButtonShapes(shape = CircleShape, pressedShape = MaterialTheme.shapes.small)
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
            Button(
                onClick = { onInput(key.sequence) },
                enabled = enabled,
                shapes = keyShapes,
                colors = ButtonDefaults.buttonColors(
                    containerColor = scheme.surfaceContainerHighest,
                    contentColor = scheme.onSurface,
                    disabledContainerColor = scheme.surfaceContainerHigh,
                    disabledContentColor = colors.textTertiary
                ),
                elevation = null,
                contentPadding = PaddingValues(horizontal = 12.dp),
                modifier = Modifier
                    .heightIn(min = KeyHeight)
                    .widthIn(min = 44.dp)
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
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    ToggleButton(
        checked = checked,
        onCheckedChange = { onToggle() },
        enabled = enabled,
        shapes = ToggleButtonShapes(
            shape = CircleShape,
            pressedShape = MaterialTheme.shapes.small,
            checkedShape = MaterialTheme.shapes.medium
        ),
        colors = ToggleButtonDefaults.colors(
            containerColor = scheme.surfaceContainerHighest,
            contentColor = scheme.onSurface,
            disabledContainerColor = scheme.surfaceContainerHigh,
            disabledContentColor = colors.textTertiary,
            checkedContainerColor = scheme.primary,
            checkedContentColor = scheme.onPrimary
        ),
        elevation = null,
        contentPadding = PaddingValues(horizontal = 12.dp),
        modifier = Modifier
            .heightIn(min = KeyHeight)
            .widthIn(min = 44.dp)
    ) {
        Text(text = label, style = OrchTextStyles.KeyLabel)
    }
}
