package com.orch.app.ui.components

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.orch.app.ui.LocalDestinationActive
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchShapes
import kotlinx.coroutines.launch

class SheetActions internal constructor(
    val close: () -> Unit,
    val finish: (() -> Unit) -> Unit
)

@Composable
fun OrchFullWindow(onDismiss: () -> Unit, content: @Composable () -> Unit) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)
    ) {
        Surface(modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) { content() }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrchSheet(
    onDismiss: () -> Unit,
    dismissible: Boolean = true,
    content: @Composable ColumnScope.(SheetActions) -> Unit
) {
    if (!LocalDestinationActive.current) return
    val latestDismissible by rememberUpdatedState(dismissible)
    val latestDismiss by rememberUpdatedState(onDismiss)
    val scope = rememberCoroutineScope()
    var closing by remember { mutableStateOf(false) }
    val sheetState = rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        confirmValueChange = { target -> latestDismissible || target != SheetValue.Hidden }
    )
    val actions = remember(sheetState) {
        val finish: (() -> Unit) -> Unit = { action ->
            if (latestDismissible && !closing) {
                closing = true
                scope.launch {
                    try {
                        sheetState.hide()
                        if (!sheetState.isVisible && latestDismissible) action()
                    } finally {
                        closing = false
                    }
                }
            }
        }
        SheetActions(close = { finish { latestDismiss() } }, finish = finish)
    }
    ModalBottomSheet(
        onDismissRequest = { if (latestDismissible && !closing) latestDismiss() },
        sheetState = sheetState,
        sheetGesturesEnabled = dismissible && !closing,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = dismissible && !closing,
            shouldDismissOnClickOutside = dismissible && !closing
        ),
        shape = OrchShapes.Sheet,
        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        contentWindowInsets = { WindowInsets.safeDrawing }
    ) {
        Column(Modifier.fillMaxWidth().padding(bottom = OrchDimens.ListBottom)) { content(actions) }
    }
}

@Composable
fun OrchSheetHeader(
    title: String,
    onClose: (() -> Unit)?,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    subtitleContent: (@Composable () -> Unit)? = null,
    leading: (@Composable () -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {}
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 24.dp, end = 14.dp, top = 6.dp, bottom = 12.dp)
    ) {
        leading?.invoke()
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (subtitleContent != null) {
                subtitleContent()
            } else if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        actions()
        if (onClose != null) {
            OrchIconButton(
                glyph = Symbols.Close,
                contentDescription = stringResource(R.string.close),
                onClick = onClose,
            )
        }
    }
}

@Composable
fun OrchConfirmSheet(
    title: String,
    body: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    glyph: String = Symbols.Delete,
    destructive: Boolean = true
) {
    OrchSheet(onDismiss = onDismiss) { actions ->
        ConfirmContent(title, body, confirmLabel, { actions.finish(onConfirm) }, actions.close, glyph, destructive)
    }
}

@Composable
fun ConfirmContent(
    title: String,
    body: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    glyph: String,
    destructive: Boolean = true
) {
    val scheme = MaterialTheme.colorScheme
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 28.dp, vertical = 14.dp)
        ) {
            OrchTile(
                size = 56.dp,
                shape = CircleShape,
                color = if (destructive) scheme.errorContainer else MaterialTheme.colorScheme.surfaceContainer,
                contentColor = if (destructive) scheme.error else scheme.onSurface
            ) {
                Symbol(glyph = glyph, contentDescription = null, size = 24.dp)
            }
            Spacer(Modifier.height(14.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = scheme.onSurface,
                textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(6.dp))
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
        }
        Column(
            verticalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = OrchDimens.PageGutter, vertical = 8.dp)
        ) {
            OrchButton(
                text = confirmLabel,
                onClick = onConfirm,
                style = if (destructive) OrchButtonStyle.Danger else OrchButtonStyle.Primary,
                modifier = Modifier.fillMaxWidth()
            )
            OrchButton(
                text = stringResource(R.string.cancel),
                onClick = onDismiss,
                style = OrchButtonStyle.Text,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
