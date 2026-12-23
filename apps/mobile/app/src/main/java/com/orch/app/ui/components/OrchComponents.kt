package com.orch.app.ui.components

import android.content.ClipData
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.core.net.toUri
import coil3.compose.AsyncImage
import com.orch.app.data.OrchSentry
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.abs
import kotlin.math.round

private val SAFE_EXTERNAL_SCHEMES = setOf("http", "https", "mailto", "tel")

fun openExternalUri(
    uriHandler: UriHandler,
    rawUrl: String,
    area: String,
    action: String,
) {
    val scheme = runCatching { rawUrl.toUri().scheme?.lowercase(Locale.ROOT) }.getOrNull()
    if (scheme in SAFE_EXTERNAL_SCHEMES) {
        runCatching { uriHandler.openUri(rawUrl) }.onFailure { err ->
            OrchSentry.captureError(err, area = area, action = action)
        }
    }
}

@Composable
fun OrchCopyButton(
    text: String,
    clipLabel: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    iconSize: Dp = 18.dp,
    buttonSize: Dp = OrchDimens.TouchTarget,
    defaultTint: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    resetKey: Any? = text
) {
    val clipboard = LocalClipboard.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var copyNonce by remember(resetKey) { mutableIntStateOf(0) }
    var copied by remember(resetKey) { mutableStateOf(false) }

    LaunchedEffect(copyNonce) {
        if (copyNonce > 0) {
            delay(1500)
            copied = false
        }
    }

    val successColor = MaterialTheme.colorScheme.tertiary
    IconButton(
        onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            scope.launch {
                runCatching {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(clipLabel, text)))
                    copied = true
                    copyNonce += 1
                }.onFailure { err ->
                    OrchSentry.captureError(err, area = "ui", action = "copy_clipboard")
                }
            }
        },
        modifier = modifier.size(buttonSize)
    ) {
        AnimatedContent(
            targetState = copied,
            label = "copyButtonState"
        ) { isCopied ->
            Codicon(
                glyph = if (isCopied) Codicons.Check else Codicons.Copy,
                contentDescription = if (isCopied) "Copied" else contentDescription,
                tint = if (isCopied) successColor else defaultTint,
                size = iconSize
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrchSwipeToDeleteBox(
    onRequestDelete: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: Shape = MaterialTheme.shapes.small,
    content: @Composable RowScope.() -> Unit
) {
    val scope = rememberCoroutineScope()
    val dismissState = rememberSwipeToDismissBoxState()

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
            val active = dismissState.targetValue == SwipeToDismissBoxValue.EndToStart
            val containerColor by animateColorAsState(
                targetValue = when {
                    !swiping -> Color.Transparent
                    active -> MaterialTheme.colorScheme.error
                    else -> MaterialTheme.colorScheme.errorContainer
                },
                animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
                label = "swipeDeleteContainer"
            )
            val contentColor by animateColorAsState(
                targetValue = if (active) MaterialTheme.colorScheme.onError else MaterialTheme.colorScheme.onErrorContainer,
                animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
                label = "swipeDeleteContent"
            )
            Box(
                contentAlignment = Alignment.CenterEnd,
                modifier = Modifier
                    .fillMaxSize()
                    .clip(shape)
                    .background(containerColor)
                    .padding(horizontal = 18.dp)
            ) {
                if (swiping) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Codicon(
                            glyph = Codicons.Close,
                            contentDescription = null,
                            tint = contentColor,
                            size = 16.dp
                        )
                        Text(
                            text = "Delete",
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = contentColor
                        )
                    }
                }
            }
        },
        modifier = modifier,
        content = content
    )
}

@Composable
fun OrchSelectableRow(
    title: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    leading: (@Composable () -> Unit)? = null,
    enabled: Boolean = true,
    trailing: (@Composable () -> Unit)? = null
) {
    val rowColor = when {
        !enabled -> MaterialTheme.colorScheme.surfaceContainerLow
        selected -> MaterialTheme.colorScheme.secondaryContainer
        else -> MaterialTheme.colorScheme.surfaceContainerHigh
    }
    val rowBorder = if (selected && enabled) {
        BorderStroke(1.dp, MaterialTheme.colorScheme.primary)
    } else {
        BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    }

    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = MaterialTheme.shapes.medium,
        color = rowColor,
        border = rowBorder,
        modifier = modifier
            .fillMaxWidth()
            .semantics {
                this.selected = selected
                this.role = Role.RadioButton
            }
    ) {
        ListItem(
            colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            leadingContent = leading,
            supportingContent = subtitle?.takeIf { it.isNotBlank() }?.let { sub ->
                {
                    Text(
                        text = sub,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            },
            trailingContent = trailing ?: {
                RadioButton(
                    selected = selected,
                    onClick = null,
                    enabled = enabled
                )
            }
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                ),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrchBottomSheet(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    fullScreen: Boolean = false,
    content: @Composable ColumnScope.() -> Unit
) {
    val sheetState = rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded)
    )
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        sheetMaxWidth = if (fullScreen) Dp.Unspecified else BottomSheetDefaults.SheetMaxWidth,
        sheetGesturesEnabled = !fullScreen,
        shape = if (fullScreen) RectangleShape else BottomSheetDefaults.ExpandedShape,
        contentWindowInsets = { if (fullScreen) WindowInsets(0) else BottomSheetDefaults.modalWindowInsets },
        dragHandle = if (fullScreen) null else {
            { BottomSheetDefaults.DragHandle() }
        },
        modifier = if (fullScreen) modifier.fillMaxSize() else modifier
    ) {
        Column(
            modifier = if (fullScreen) {
                Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
            } else {
                Modifier
                    .fillMaxWidth()
                    .imePadding()
            },
            content = content
        )
    }
}

@Composable
fun OrchSheetHeader(
    title: String,
    subtitle: String? = null,
    subtitleContent: (@Composable () -> Unit)? = null,
    leading: (@Composable () -> Unit)? = null,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {}
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = OrchDimens.TopBarHeight)
            .padding(start = OrchDimens.ScreenPadding, end = OrchDimens.TightGap, top = 4.dp, bottom = 6.dp)
    ) {
        if (leading != null) {
            Box(modifier = Modifier.padding(end = 12.dp)) {
                leading()
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (subtitleContent != null) {
                subtitleContent()
            } else if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        actions()
        IconButton(onClick = onClose) {
            Codicon(
                glyph = Codicons.Close,
                contentDescription = "Close",
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
fun OrchUserAvatar(
    photoUrl: String?,
    fallbackLabel: String?,
    size: Dp,
    initialStyle: TextStyle,
    modifier: Modifier = Modifier,
    contentDescription: String? = null
) {
    val label = fallbackLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "?"
    val initial = remember(label) {
        val cp = label.codePointAt(0)
        String(Character.toChars(cp)).uppercase(Locale.ROOT)
    }
    val url = photoUrl?.trim()?.takeIf { it.isNotEmpty() }
    var imageLoaded by remember(url) { mutableStateOf(false) }
    Surface(
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.size(size)
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier.fillMaxSize()
        ) {
            if (!imageLoaded) {
                Text(
                    text = initial,
                    style = initialStyle,
                    color = MaterialTheme.colorScheme.onSurface
                )
            }
            if (url != null) {
                AsyncImage(
                    model = url,
                    contentDescription = contentDescription,
                    contentScale = ContentScale.Crop,
                    onSuccess = { imageLoaded = true },
                    onError = { imageLoaded = false },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}

@Composable
fun OrchSearchBar(
    state: TextFieldState,
    placeholder: String,
    modifier: Modifier = Modifier,
    inputTestTag: String? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
    onKeyboardAction: KeyboardActionHandler? = null
) {
    OutlinedTextField(
        state = state,
        lineLimits = TextFieldLineLimits.SingleLine,
        shape = MaterialTheme.shapes.small,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
        placeholder = {
            Text(
                text = placeholder,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        leadingIcon = {
            Codicon(
                glyph = Codicons.Search,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 18.dp
            )
        },
        trailingIcon = if (state.text.isNotEmpty()) {
            {
                IconButton(
                    onClick = { state.clearText() },
                    modifier = Modifier.size(36.dp)
                ) {
                    Codicon(
                        glyph = Codicons.Close,
                        contentDescription = "Clear search",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 16.dp
                    )
                }
            }
        } else {
            null
        },
        keyboardOptions = keyboardOptions,
        onKeyboardAction = onKeyboardAction,
        modifier = modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 44.dp)
            .then(if (inputTestTag != null) Modifier.testTag(inputTestTag) else Modifier)
    )
}

@Composable
fun OrchPrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    compact: Boolean = false,
    icon: String? = null
) {
    val minHeight = if (compact) OrchDimens.CompactButtonHeight else OrchDimens.ButtonHeight
    val contentPadding = if (compact) {
        PaddingValues(horizontal = 16.dp, vertical = 9.dp)
    } else {
        ButtonDefaults.ContentPadding
    }
    val iconSize = if (compact) 15.dp else 18.dp
    Button(
        onClick = onClick,
        enabled = enabled && !loading,
        contentPadding = contentPadding,
        modifier = modifier.heightIn(min = minHeight)
    ) {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(if (compact) 14.dp else 16.dp),
                strokeWidth = 2.dp,
                color = LocalContentColor.current
            )
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        } else if (icon != null) {
            Codicon(glyph = icon, contentDescription = null, size = iconSize)
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        }
        Text(
            text = text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun OrchSecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    compact: Boolean = false,
    destructive: Boolean = false,
    icon: String? = null
) {
    val minHeight = if (compact) OrchDimens.CompactButtonHeight else OrchDimens.ButtonHeight
    val contentPadding = if (compact) {
        PaddingValues(horizontal = 16.dp, vertical = 9.dp)
    } else {
        ButtonDefaults.ContentPadding
    }
    val iconSize = if (compact) 15.dp else 18.dp
    val colors = if (destructive) {
        ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
    } else {
        ButtonDefaults.outlinedButtonColors()
    }
    val border = if (destructive) {
        BorderStroke(
            width = 1.dp,
            color = MaterialTheme.colorScheme.error.copy(alpha = if (enabled && !loading) 0.5f else 0.25f)
        )
    } else {
        ButtonDefaults.outlinedButtonBorder(enabled && !loading)
    }
    OutlinedButton(
        onClick = onClick,
        enabled = enabled && !loading,
        colors = colors,
        border = border,
        contentPadding = contentPadding,
        modifier = modifier.heightIn(min = minHeight)
    ) {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(if (compact) 14.dp else 16.dp),
                strokeWidth = 2.dp,
                color = LocalContentColor.current
            )
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        } else if (icon != null) {
            Codicon(glyph = icon, contentDescription = null, size = iconSize)
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        }
        Text(
            text = text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun OrchBanner(
    text: String,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    val contentColor = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = contentColor,
        border = BorderStroke(
            width = 1.dp,
            color = if (isError) MaterialTheme.colorScheme.error.copy(alpha = 0.4f) else MaterialTheme.colorScheme.outlineVariant
        ),
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            if (isError) {
                Codicon(
                    glyph = Codicons.Warning,
                    contentDescription = null,
                    size = 18.dp,
                    tint = contentColor
                )
            }
            Text(
                text = text,
                style = MaterialTheme.typography.bodyMedium,
                color = contentColor,
                modifier = Modifier.weight(1f)
            )
            if (actionLabel != null && onAction != null) {
                TextButton(onClick = onAction) {
                    Text(
                        text = actionLabel,
                        color = if (isError) contentColor else MaterialTheme.colorScheme.primary
                    )
                }
            }
        }
    }
}

@Composable
fun OrchEmptyMessage(
    text: String,
    modifier: Modifier = Modifier,
    isError: Boolean = false,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp)
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        if (actionLabel != null && onAction != null) {
            Spacer(Modifier.height(10.dp))
            TextButton(onClick = onAction) {
                Text(
                    text = actionLabel,
                    color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary
                )
            }
        }
    }
}

@Composable
fun OrchAlertDialog(
    title: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    confirmLabel: String? = null,
    onConfirm: (() -> Unit)? = null,
    destructive: Boolean = false,
    dismissLabel: String? = "Cancel",
    cancellable: Boolean = true,
    content: @Composable ColumnScope.() -> Unit
) {
    val activeDismissLabel = dismissLabel?.takeIf { cancellable }
    AlertDialog(
        onDismissRequest = { if (cancellable) onDismiss() },
        properties = DialogProperties(
            dismissOnBackPress = cancellable,
            dismissOnClickOutside = cancellable
        ),
        title = { Text(text = title) },
        text = {
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp),
                content = content
            )
        },
        confirmButton = {
            if (confirmLabel != null && onConfirm != null) {
                TextButton(
                    onClick = onConfirm,
                    colors = if (destructive) {
                        ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)
                    } else {
                        ButtonDefaults.textButtonColors()
                    }
                ) {
                    Text(text = confirmLabel)
                }
            } else if (activeDismissLabel != null) {
                TextButton(onClick = onDismiss) {
                    Text(text = activeDismissLabel)
                }
            }
        },
        dismissButton = if (confirmLabel != null && onConfirm != null && activeDismissLabel != null) {
            {
                TextButton(onClick = onDismiss) {
                    Text(text = activeDismissLabel)
                }
            }
        } else {
            null
        },
        modifier = modifier
    )
}

/**
 * Soft edge fade in [color] so scrolling content dissolves into the screen background at a bar
 * boundary without casting an elevated drop shadow.
 */
@Composable
fun OrchEdgeFade(
    atTop: Boolean,
    modifier: Modifier = Modifier,
    height: Dp = 14.dp,
    color: Color = MaterialTheme.colorScheme.background
) {
    val colors = if (atTop) {
        listOf(color, color.copy(alpha = 0.65f), Color.Transparent)
    } else {
        listOf(Color.Transparent, color.copy(alpha = 0.65f), color)
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(height)
            .background(Brush.verticalGradient(colors = colors))
    )
}

fun formatTokenCount(tokens: Long, compactWhole: Boolean = false): String = when {
    tokens >= 1_000_000L -> {
        val m = tokens / 1_000_000.0
        val rounded = round(m)
        if (compactWhole && abs(m - rounded) < 0.05) "${rounded.toLong()}M"
        else String.format(Locale.US, "%.1fM", m)
    }
    tokens >= 1_000L -> {
        if (compactWhole) "${tokens / 1_000L}K"
        else String.format(Locale.US, "%.1fK", tokens / 1_000.0)
    }
    else -> tokens.toString()
}
