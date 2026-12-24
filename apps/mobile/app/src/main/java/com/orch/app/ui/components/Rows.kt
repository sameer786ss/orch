package com.orch.app.ui.components

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import kotlinx.coroutines.launch

@Composable
fun OrchSectionLabel(
    text: String,
    modifier: Modifier = Modifier,
    count: Int? = null
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = OrchDimens.RowGutter, end = OrchDimens.RowGutter, top = 18.dp, bottom = 4.dp)
    ) {
        Text(
            text = text,
            style = OrchTextStyles.SectionLabel,
            color = scheme.onSurfaceVariant
        )
        if (count != null && count > 0) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .heightIn(min = 20.dp)
                    .clip(CircleShape)
                    .background(scheme.primary)
                    .padding(horizontal = 7.dp)
            ) {
                Text(
                    text = count.toString(),
                    style = OrchTextStyles.LabelSmallTabular.copy(fontWeight = FontWeight.Bold),
                    color = scheme.onPrimary
                )
            }
        }
    }
}

@Composable
fun OrchMeta(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant
) {
    Text(
        text = text,
        style = OrchTextStyles.MetaTabular,
        color = color,
        maxLines = 1,
        modifier = modifier
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrchSwipeToDelete(
    onRequestDelete: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    content: @Composable RowScope.() -> Unit
) {
    val scope = rememberCoroutineScope()
    val dismissState = rememberSwipeToDismissBoxState()
    val deleteLabel = stringResource(R.string.delete)
    val scheme = MaterialTheme.colorScheme
    SwipeToDismissBox(
        state = dismissState,
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = enabled,
        gesturesEnabled = enabled,
        onDismiss = { direction ->
            if (direction == SwipeToDismissBoxValue.EndToStart) {
                onRequestDelete()
                scope.launch { dismissState.reset() }
            }
        },
        backgroundContent = {
            val swiping = dismissState.dismissDirection == SwipeToDismissBoxValue.EndToStart
            val armed = dismissState.targetValue == SwipeToDismissBoxValue.EndToStart
            val container by animateColorAsState(
                targetValue = when {
                    !swiping -> Color.Transparent
                    armed -> scheme.error
                    else -> scheme.errorContainer
                },
                animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
                label = "swipeDelete"
            )
            val tint = if (armed) scheme.onError else scheme.error
            Box(
                contentAlignment = Alignment.CenterEnd,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(MaterialTheme.shapes.largeIncreased)
                    .background(container)
                    .padding(horizontal = OrchDimens.PageGutter)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.graphicsLayer { alpha = if (swiping) 1f else 0f }
                ) {
                    Symbol(glyph = Symbols.Delete, contentDescription = null, size = 18.dp, tint = tint)
                    Text(text = deleteLabel, style = MaterialTheme.typography.labelLarge, color = tint)
                }
            }
        },
        modifier = modifier.semantics {
            if (enabled) customActions = listOf(CustomAccessibilityAction(deleteLabel) {
                onRequestDelete()
                true
            })
        },
        content = content
    )
}
