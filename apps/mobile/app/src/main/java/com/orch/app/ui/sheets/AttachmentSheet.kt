package com.orch.app.ui.sheets

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.animateCorner
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTheme

@Composable
fun AttachmentSheet(
    connectedConnectors: List<String>,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onMentionFile: () -> Unit,
    onOpenConnectors: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = "Add to run", onClose = onDismiss)
        Row(
            horizontalArrangement = Arrangement.SpaceAround,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 14.dp)
        ) {
            SourceTarget(glyph = Symbols.PhotoLibrary, label = "Photos", onClick = onPickImages)
            SourceTarget(glyph = Symbols.Description, label = "Files", onClick = onPickFiles)
            SourceTarget(glyph = Symbols.AlternateEmail, label = "Mention file", onClick = onMentionFile)
        }
        SettingsRow(
            glyph = Symbols.Extension,
            title = "Connectors",
            value = connectorSummary(connectedConnectors),
            onClick = onOpenConnectors
        )
    }
}

private fun connectorSummary(names: List<String>): String? = when {
    names.isEmpty() -> null
    names.size <= 3 -> names.joinToString(", ")
    else -> names.take(2).joinToString(", ") + " +${names.size - 2}"
}

@Composable
private fun SourceTarget(glyph: String, label: String, onClick: () -> Unit) {
    val colors = OrchTheme.colors
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val corner = animateCorner(if (pressed) 20.dp else 32.dp)
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.width(96.dp)
    ) {
        Surface(
            onClick = onClick,
            shape = RoundedCornerShape(corner),
            color = colors.sheetContainer,
            contentColor = colors.text,
            interactionSource = interactionSource,
            modifier = Modifier.size(64.dp)
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                Symbol(glyph = glyph, contentDescription = label, size = 26.dp)
            }
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = colors.text,
            textAlign = TextAlign.Center,
            maxLines = 1,
            modifier = Modifier.clearAndSetSemantics {}
        )
    }
}
