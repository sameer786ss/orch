package com.orch.app.ui.components

import androidx.compose.material3.LocalContentColor
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ToggleButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.ui.icons.Symbol

enum class IconTone { Standard, Tonal, Primary, Inverse }

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchIconButton(
    glyph: String,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tone: IconTone = IconTone.Tonal,
    loading: Boolean = false,
    filled: Boolean = false,
    autoMirror: Boolean = false
) {
    val active = enabled && !loading
    val shapes = IconButtonDefaults.shapes()
    val icon: @Composable () -> Unit = {
        if (loading) {
            OrchLoader(
                modifier = Modifier.semantics { this.contentDescription = contentDescription },
                size = 20.dp,
                color = MaterialTheme.colorScheme.primary
            )
        } else {
            Symbol(glyph, contentDescription, size = 22.dp, filled = filled, autoMirror = autoMirror)
        }
    }
    when (tone) {
        IconTone.Standard -> IconButton(onClick, modifier = modifier, enabled = active, shapes = shapes, content = icon)
        IconTone.Tonal -> FilledTonalIconButton(onClick, modifier = modifier, enabled = active, shapes = shapes, content = icon)
        IconTone.Primary -> FilledIconButton(onClick, modifier = modifier, enabled = active, shapes = shapes, content = icon)
        IconTone.Inverse -> FilledIconButton(
            onClick = onClick,
            modifier = modifier,
            enabled = active,
            shapes = shapes,
            colors = IconButtonDefaults.filledIconButtonColors(
                containerColor = MaterialTheme.colorScheme.inverseSurface,
                contentColor = MaterialTheme.colorScheme.inverseOnSurface
            ),
            content = icon
        )
    }
}

@Composable
fun OrchIconGroup(
    modifier: Modifier = Modifier,
    content: @Composable RowScope.() -> Unit
) {
    Surface(
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = modifier
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = 3.dp),
            content = content
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchIconGroupItem(
    contentDescription: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    content: @Composable () -> Unit
) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        shapes = IconButtonDefaults.shapes(),
        modifier = Modifier.semantics { this.contentDescription = contentDescription }
    ) {
        content()
    }
}

enum class OrchButtonStyle { Primary, Tonal, Inverse, Text, Danger }

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: OrchButtonStyle = OrchButtonStyle.Primary,
    enabled: Boolean = true,
    loading: Boolean = false,
    glyph: String? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    val scheme = MaterialTheme.colorScheme
    val shapes = ButtonDefaults.shapes()
    val active = enabled && !loading
    val label: @Composable RowScope.() -> Unit = {
        Box(contentAlignment = Alignment.Center) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(ButtonDefaults.IconSpacing),
                modifier = Modifier.alpha(if (loading) 0f else 1f)
            ) {
                if (leadingIcon != null) leadingIcon()
                else if (glyph != null) Symbol(glyph, contentDescription = null, size = ButtonDefaults.IconSize)
                Text(text = text, style = MaterialTheme.typography.labelLarge)
            }
            if (loading) OrchLoader(size = 20.dp, color = scheme.primary)
        }
    }
    when (style) {
        OrchButtonStyle.Tonal -> FilledTonalButton(onClick, modifier = modifier, enabled = active, shapes = shapes, content = label)
        OrchButtonStyle.Text -> TextButton(onClick, modifier = modifier, enabled = active, shapes = shapes, content = label)
        else -> Button(
            onClick = onClick,
            modifier = modifier,
            enabled = active,
            shapes = shapes,
            colors = when (style) {
                OrchButtonStyle.Inverse -> ButtonDefaults.buttonColors(scheme.inverseSurface, scheme.inverseOnSurface)
                OrchButtonStyle.Danger -> ButtonDefaults.buttonColors(scheme.error, scheme.onError)
                else -> ButtonDefaults.buttonColors()
            },
            content = label
        )
    }
}

@Composable
fun OrchActionChip(
    label: String,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null,
    trailingGlyph: String? = null,
    current: Boolean? = null
) {
    AssistChip(
        onClick = onClick,
        leadingIcon = leading,
        trailingIcon = if (trailingGlyph != null) {
            { Symbol(trailingGlyph, contentDescription = null, size = 18.dp) }
        } else null,
        label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        modifier = Modifier.semantics { if (current != null) selected = current }
    )
}

@Composable
fun OrchFilterChip(
    label: String,
    count: Int,
    selected: Boolean,
    onClick: () -> Unit,
    leading: (@Composable () -> Unit)? = null
) {
    FilterChip(
        selected = selected,
        onClick = onClick,
        leadingIcon = leading,
        label = { Text("$label  $count") }
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun <T> OrchSegmentedControl(
    options: List<T>,
    selected: T,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        modifier = modifier.fillMaxWidth().selectableGroup()
    ) {
        options.forEachIndexed { index, option ->
            val isSelected = option == selected
            val shapes = when (index) {
                0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                options.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
            }
            ToggleButton(
                checked = isSelected,
                onCheckedChange = { if (it) onSelect(option) },
                shapes = shapes,
                contentPadding = PaddingValues(horizontal = 8.dp),
                modifier = Modifier.weight(1f).semantics {
                    role = Role.RadioButton
                    this.selected = isSelected
                }
            ) {
                Text(
                    text = label(option),
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}
