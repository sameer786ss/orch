package com.orch.app.ui.components

import android.content.ClipData
import android.content.Context
import android.text.format.Formatter
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActionScope
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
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
import com.orch.app.ui.icons.CodiconLoading
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.util.Locale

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

fun formatByteSize(context: Context, bytes: Long): String = Formatter.formatShortFileSize(context, bytes)

@Composable
fun OrchShimmerText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium.copy(
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum"
    ),
    baseColor: Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f),
    highlightColor: Color = MaterialTheme.colorScheme.onSurface
) {
    val transition = rememberInfiniteTransition(label = "shimmerText")
    val progress = transition.animateFloat(
        initialValue = -0.5f,
        targetValue = 1.5f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "shimmerTextProgress"
    )
    val shimmerColors = remember(baseColor, highlightColor) {
        listOf(baseColor, highlightColor, baseColor)
    }
    Text(
        text = text,
        style = style,
        color = Color.White,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
            .drawWithContent {
                drawContent()
                val widthPx = size.width.coerceAtLeast(1f)
                val bandWidth = (widthPx * 0.45f).coerceAtLeast(80f)
                val centerX = progress.value * widthPx
                drawRect(
                    brush = Brush.linearGradient(
                        colors = shimmerColors,
                        start = Offset(centerX - bandWidth, 0f),
                        end = Offset(centerX + bandWidth, 0f)
                    ),
                    blendMode = BlendMode.SrcIn
                )
            }
    )
}

@Composable
fun OrchDivider(
    modifier: Modifier = Modifier,
    color: Color = OrchGlass.DividerColor
) {
    HorizontalDivider(
        thickness = OrchDimens.DividerThickness,
        color = color,
        modifier = modifier
    )
}

@Composable
fun OrchSnackbarHost(
    hostState: SnackbarHostState,
    modifier: Modifier = Modifier
) {
    SnackbarHost(
        hostState = hostState,
        modifier = modifier
    ) { data ->
        Surface(
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.inverseSurface,
            contentColor = MaterialTheme.colorScheme.inverseOnSurface,
            border = OrchGlass.SurfaceBorderStrong,
            shadowElevation = 6.dp,
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
            ) {
                Text(
                    text = data.visuals.message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.inverseOnSurface,
                    modifier = Modifier.weight(1f)
                )
                data.visuals.actionLabel?.let { action ->
                    TextButton(onClick = { data.performAction() }) {
                        Text(
                            text = action,
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.inversePrimary
                        )
                    }
                }
            }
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
    buttonSize: Dp = 48.dp,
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

    val successColor = OrchTheme.colors.success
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
            transitionSpec = { OrchMotion.FadeThrough },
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

@Composable
fun OrchSelectableRow(
    title: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    leading: (@Composable () -> Unit)? = null,
    enabled: Boolean = true,
    onLongClick: (() -> Unit)? = null,
    onLongClickLabel: String? = null,
    trailing: (@Composable () -> Unit)? = null
) {
    val rowShape = MaterialTheme.shapes.medium
    val rowColor by animateColorAsState(
        targetValue = when {
            !enabled -> MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.42f)
            selected -> OrchTheme.colors.glassHighlight.copy(alpha = 0.11f)
            else -> MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f)
        },
        animationSpec = OrchMotion.ColorSpec,
        label = "selectableRowBg"
    )
    val rowBorder = if (enabled) OrchGlass.cardBorder(highlighted = selected) else OrchGlass.CardBorder
    val titleColor = if (enabled) {
        MaterialTheme.colorScheme.onSurface
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.50f)
    }
    val subtitleColor = if (enabled) {
        MaterialTheme.colorScheme.onSurfaceVariant
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.42f)
    }
    val rowContent: @Composable () -> Unit = {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .then(
                    if (onLongClick != null) {
                        Modifier.combinedClickable(
                            enabled = enabled,
                            role = Role.RadioButton,
                            onClick = onClick,
                            onLongClick = onLongClick,
                            onLongClickLabel = onLongClickLabel
                        )
                    } else {
                        Modifier
                    }
                )
                .padding(horizontal = 14.dp, vertical = 10.dp)
        ) {
            if (leading != null) {
                leading()
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
                    ),
                    color = titleColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = subtitleColor,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            if (trailing != null) {
                trailing()
            } else {
                AnimatedVisibility(
                    visible = selected,
                    enter = fadeIn(tween(180, easing = OrchMotion.StandardEasing)) + scaleIn(initialScale = 0.7f, animationSpec = OrchMotion.SnappyFloat),
                    exit = fadeOut(tween(120, easing = OrchMotion.StandardEasing)) + scaleOut(targetScale = 0.7f)
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(26.dp)
                            .clip(CircleShape)
                            .background(
                                if (enabled) MaterialTheme.colorScheme.primary
                                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f)
                            )
                    ) {
                        Codicon(
                            glyph = Codicons.Check,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onPrimary,
                            size = 15.dp
                        )
                    }
                }
            }
        }
    }
    if (onLongClick == null) {
        Surface(
            onClick = onClick,
            enabled = enabled,
            shape = rowShape,
            color = rowColor,
            border = rowBorder,
            modifier = modifier
                .fillMaxWidth()
                .semantics {
                    this.selected = selected
                    this.role = Role.RadioButton
                },
            content = rowContent
        )
    } else {
        Surface(
            shape = rowShape,
            color = rowColor,
            border = rowBorder,
            modifier = modifier
                .fillMaxWidth()
                .semantics {
                    this.selected = selected
                    this.role = Role.RadioButton
                },
            content = rowContent
        )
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
    val sheetShape = RoundedCornerShape(
        topStart = 26.dp,
        topEnd = 26.dp,
        bottomStart = 0.dp,
        bottomEnd = 0.dp
    )
    val glassHighlight = OrchTheme.colors.glassHighlight
    val sheetTopHairlineBrush = remember(glassHighlight) {
        Brush.horizontalGradient(
            colors = listOf(
                Color.Transparent,
                glassHighlight.copy(alpha = 0.24f),
                Color.Transparent
            )
        )
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        sheetMaxWidth = if (fullScreen) Dp.Unspecified else BottomSheetDefaults.SheetMaxWidth,
        sheetGesturesEnabled = !fullScreen,
        containerColor = if (fullScreen) MaterialTheme.colorScheme.background else MaterialTheme.colorScheme.surfaceVariant,
        contentColor = if (fullScreen) MaterialTheme.colorScheme.onBackground else MaterialTheme.colorScheme.onSurface,
        scrimColor = MaterialTheme.colorScheme.scrim.copy(alpha = 0.62f),
        shape = if (fullScreen) RectangleShape else sheetShape,
        contentWindowInsets = { if (fullScreen) WindowInsets(0) else BottomSheetDefaults.modalWindowInsets },
        dragHandle = if (fullScreen) null else {
            {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(sheetTopHairlineBrush)
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 11.dp, bottom = 7.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(width = 40.dp, height = 4.dp)
                                .clip(CircleShape)
                                .background(glassHighlight.copy(alpha = 0.24f))
                        )
                    }
                }
            }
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
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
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
            OrchIconButton(
                onClick = onClose,
                icon = Codicons.Close,
                contentDescription = "Close",
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        OrchDivider()
    }
}

@Composable
fun OrchCard(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.surfaceVariant,
    border: BorderStroke = OrchGlass.CardBorder,
    shape: Shape = MaterialTheme.shapes.large,
    contentPadding: PaddingValues = PaddingValues(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV),
    content: @Composable ColumnScope.() -> Unit
) {
    Surface(
        color = color,
        shape = shape,
        border = border,
        modifier = modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(contentPadding),
            content = content
        )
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
        border = OrchGlass.CardBorder,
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
fun OrchCircleIconButton(
    onClick: () -> Unit,
    icon: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    allowClickWhenLoading: Boolean = false,
    containerColor: Color = MaterialTheme.colorScheme.primary,
    contentColor: Color = MaterialTheme.colorScheme.onPrimary,
    disabledContainerColor: Color = MaterialTheme.colorScheme.surfaceContainerHigh,
    disabledContentColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    visualSize: Dp = OrchDimens.ComposerActionVisualSize,
    iconSize: Dp = 20.dp
) {
    val clickable = enabled && (!loading || allowClickWhenLoading)
    val bg by animateColorAsState(
        targetValue = if (enabled || loading) containerColor else disabledContainerColor,
        animationSpec = OrchMotion.ColorSpec,
        label = "circleBtnBg"
    )
    val fg by animateColorAsState(
        targetValue = if (enabled || loading) contentColor else disabledContentColor,
        animationSpec = OrchMotion.ColorSpec,
        label = "circleBtnFg"
    )
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier.minimumInteractiveComponentSize()
    ) {
        Surface(
            onClick = onClick,
            enabled = clickable,
            shape = CircleShape,
            color = bg,
            contentColor = fg,
            modifier = Modifier
                .size(visualSize)
                .semantics {
                    this.contentDescription = contentDescription
                    this.role = Role.Button
                }
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (loading) {
                    CodiconLoading(
                        size = iconSize,
                        contentDescription = "Loading"
                    )
                } else {
                    Codicon(
                        glyph = icon,
                        contentDescription = null,
                        size = iconSize
                    )
                }
            }
        }
    }
}

@Composable
fun OrchIconButton(
    onClick: () -> Unit,
    icon: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tint: Color = MaterialTheme.colorScheme.onSurface,
    disabledTint: Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
    iconSize: Dp = 20.dp,
    autoMirror: Boolean = false
) {
    IconButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.size(OrchDimens.TouchTarget)
    ) {
        Codicon(
            glyph = icon,
            contentDescription = contentDescription,
            tint = if (enabled) tint else disabledTint,
            size = iconSize,
            autoMirror = autoMirror
        )
    }
}

@Composable
fun OrchHeaderIconButton(
    onClick: () -> Unit,
    icon: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    visualSize: Dp = 38.dp,
    iconSize: Dp = 18.dp,
    autoMirror: Boolean = false
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier.minimumInteractiveComponentSize()
    ) {
        OutlinedIconButton(
            onClick = onClick,
            shape = CircleShape,
            border = OrchGlass.CardBorder,
            colors = IconButtonDefaults.outlinedIconButtonColors(
                containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = MaterialTheme.colorScheme.onSurface
            ),
            modifier = Modifier.size(visualSize)
        ) {
            Codicon(
                glyph = icon,
                contentDescription = contentDescription,
                tint = LocalContentColor.current,
                size = iconSize,
                autoMirror = autoMirror
            )
        }
    }
}

@Composable
fun OrchSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    inputTestTag: String? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
    keyboardActions: KeyboardActions = KeyboardActions.Default
) {
    val textState = rememberTextFieldState(initialText = query)
    val latestOnQueryChange by rememberUpdatedState(onQueryChange)
    var lastSyncedQuery by remember { mutableStateOf(query) }

    LaunchedEffect(query) {
        if (query != lastSyncedQuery) {
            lastSyncedQuery = query
            if (textState.text.toString() != query) {
                textState.setTextAndPlaceCursorAtEnd(query)
            }
        }
    }
    LaunchedEffect(textState) {
        snapshotFlow { textState.text.toString() }
            .distinctUntilChanged()
            .collect { value ->
                if (value != lastSyncedQuery) {
                    lastSyncedQuery = value
                    latestOnQueryChange(value)
                }
            }
    }

    val keyboardActionHandler = remember(keyboardActions, keyboardOptions.imeAction) {
        val action = when (keyboardOptions.imeAction) {
            ImeAction.Done -> keyboardActions.onDone
            ImeAction.Go -> keyboardActions.onGo
            ImeAction.Next -> keyboardActions.onNext
            ImeAction.Previous -> keyboardActions.onPrevious
            ImeAction.Search -> keyboardActions.onSearch
            ImeAction.Send -> keyboardActions.onSend
            else -> null
        }
        action?.let { callback ->
            KeyboardActionHandler { performDefaultAction ->
                callback(
                    object : KeyboardActionScope {
                        override fun defaultKeyboardAction(imeAction: ImeAction) {
                            performDefaultAction()
                        }
                    }
                )
            }
        }
    }

    val hasQuery = textState.text.isNotEmpty()
    val shape = MaterialTheme.shapes.medium
    Surface(
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceContainerLowest,
        border = OrchGlass.CardBorder,
        tonalElevation = 1.dp,
        modifier = modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = OrchDimens.TouchTarget)
                .padding(start = 12.dp, end = if (hasQuery) 2.dp else 12.dp)
        ) {
        Codicon(
            glyph = Codicons.Search,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 16.dp
        )
        BasicTextField(
            state = textState,
            enabled = enabled,
            lineLimits = TextFieldLineLimits.SingleLine,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            keyboardOptions = keyboardOptions,
            onKeyboardAction = keyboardActionHandler,
            decorator = { inner ->
                Box(
                    contentAlignment = Alignment.CenterStart,
                    modifier = Modifier.padding(vertical = 10.dp)
                ) {
                    if (!hasQuery) {
                        Text(
                            text = placeholder,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    inner()
                }
            },
            modifier = Modifier
                .weight(1f)
                .then(if (inputTestTag != null) Modifier.testTag(inputTestTag) else Modifier)
        )
        AnimatedVisibility(visible = hasQuery && enabled) {
            IconButton(
                onClick = {
                    textState.clearText()
                    lastSyncedQuery = ""
                    onQueryChange("")
                }
            ) {
                Codicon(
                    glyph = Codicons.Close,
                    contentDescription = "Clear search",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp
                )
            }
        }
    }
    }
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
        PaddingValues(horizontal = 20.dp, vertical = 12.dp)
    }
    val textStyle = if (compact) {
        MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold)
    } else {
        MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold)
    }
    val iconSize = if (compact) 15.dp else 18.dp
    Button(
        onClick = onClick,
        enabled = enabled && !loading,
        shape = CircleShape,
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            disabledContainerColor = if (loading) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerHigh,
            disabledContentColor = if (loading) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant
        ),
        contentPadding = contentPadding,
        modifier = modifier.heightIn(min = minHeight)
    ) {
        if (loading) {
            CodiconLoading(
                size = if (compact) 14.dp else 16.dp,
                tint = MaterialTheme.colorScheme.onPrimary
            )
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
            Text(
                text = text,
                style = textStyle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        } else {
            if (icon != null) {
                Codicon(glyph = icon, contentDescription = null, size = iconSize)
                Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
            }
            Text(
                text = text,
                style = textStyle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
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
        PaddingValues(horizontal = 16.dp, vertical = 12.dp)
    }
    val textStyle = if (compact) {
        MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
    } else {
        MaterialTheme.typography.labelLarge
    }
    val iconSize = if (compact) 15.dp else 18.dp
    val containerColor = if (destructive) {
        MaterialTheme.colorScheme.error.copy(alpha = 0.14f)
    } else {
        MaterialTheme.colorScheme.surfaceContainerHigh
    }
    val contentColor = if (destructive) {
        MaterialTheme.colorScheme.error
    } else {
        MaterialTheme.colorScheme.onSurface
    }
    val border = when {
        destructive -> BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = if (enabled || loading) 0.36f else 0.18f))
        enabled -> OrchGlass.ButtonBorder
        else -> OrchGlass.CardBorder
    }
    OutlinedButton(
        onClick = onClick,
        enabled = enabled && !loading,
        shape = CircleShape,
        border = border,
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = containerColor,
            contentColor = contentColor,
            disabledContainerColor = if (loading) containerColor else containerColor.copy(alpha = 0.45f),
            disabledContentColor = if (loading) contentColor else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
        ),
        contentPadding = contentPadding,
        modifier = modifier.heightIn(min = minHeight)
    ) {
        if (loading) {
            CodiconLoading(
                size = if (compact) 14.dp else 16.dp,
                tint = contentColor
            )
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        } else if (icon != null) {
            Codicon(glyph = icon, contentDescription = null, size = iconSize, tint = LocalContentColor.current)
            Spacer(Modifier.width(if (compact) 6.dp else 8.dp))
        }
        Text(
            text = text,
            style = textStyle,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun OrchTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    label: String? = null,
    enabled: Boolean = true,
    isError: Boolean = false,
    singleLine: Boolean = true,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier.fillMaxWidth()
    ) {
        if (!label.isNullOrBlank()) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            isError = isError,
            singleLine = singleLine,
            maxLines = maxLines,
            shape = MaterialTheme.shapes.medium,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
            placeholder = {
                Text(
                    text = placeholder,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
                    style = MaterialTheme.typography.bodyLarge
                )
            },
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest.copy(alpha = 0.75f),
                focusedBorderColor = OrchTheme.colors.glassHighlight.copy(alpha = 0.48f),
                unfocusedBorderColor = MaterialTheme.colorScheme.outline,
                errorBorderColor = MaterialTheme.colorScheme.error,
                cursorColor = MaterialTheme.colorScheme.primary
            ),
            modifier = Modifier.fillMaxWidth()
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
    val shape = MaterialTheme.shapes.medium
    val contentColor = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        shape = shape,
        color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = contentColor,
        border = BorderStroke(
            width = 1.dp,
            color = if (isError) MaterialTheme.colorScheme.error.copy(alpha = 0.30f) else OrchGlass.DividerColor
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
                        style = MaterialTheme.typography.labelLarge,
                        color = if (isError) contentColor else MaterialTheme.colorScheme.primary
                    )
                }
            }
        }
    }
}

@Composable
fun OrchCenteredShimmer(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .semantics { contentDescription = "Loading" },
        contentAlignment = Alignment.Center
    ) {
        CodiconLoading(
            size = 28.dp,
            tint = MaterialTheme.colorScheme.onSurfaceVariant
        )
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
                    color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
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
    val dialogShape = MaterialTheme.shapes.extraLarge
    BasicAlertDialog(
        onDismissRequest = { if (cancellable) onDismiss() },
        properties = DialogProperties(
            dismissOnBackPress = cancellable,
            dismissOnClickOutside = cancellable
        )
    ) {
        Surface(
            shape = dialogShape,
            color = MaterialTheme.colorScheme.surfaceVariant,
            contentColor = MaterialTheme.colorScheme.onSurface,
            tonalElevation = 6.dp,
            border = OrchGlass.SurfaceBorderStrong,
            modifier = modifier.fillMaxWidth()
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.padding(22.dp)
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Column(
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    content = content
                )
                if ((cancellable && dismissLabel != null) || (confirmLabel != null && onConfirm != null)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        if (cancellable && dismissLabel != null) {
                            TextButton(
                                onClick = onDismiss,
                                shape = CircleShape,
                                modifier = Modifier.heightIn(min = OrchDimens.ButtonHeight)
                            ) {
                                Text(
                                    text = dismissLabel,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        if (confirmLabel != null && onConfirm != null) {
                            if (destructive) {
                                OrchSecondaryButton(
                                    text = confirmLabel,
                                    onClick = onConfirm,
                                    destructive = true
                                )
                            } else {
                                OrchPrimaryButton(
                                    text = confirmLabel,
                                    onClick = onConfirm
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun OrchActionChip(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    selected: Boolean = false,
    labelStyle: TextStyle = MaterialTheme.typography.labelLarge,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable (Color) -> Unit)? = null
) {
    val bg by animateColorAsState(
        targetValue = when {
            !enabled -> MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.45f)
            selected -> OrchTheme.colors.glassHighlight.copy(alpha = 0.16f)
            else -> MaterialTheme.colorScheme.surfaceContainerHigh
        },
        animationSpec = OrchMotion.ColorSpec,
        label = "chipBg"
    )
    val fg by animateColorAsState(
        targetValue = when {
            !enabled -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
            selected -> MaterialTheme.colorScheme.onSurface
            else -> MaterialTheme.colorScheme.onSurfaceVariant
        },
        animationSpec = OrchMotion.ColorSpec,
        label = "chipFg"
    )
    Surface(
        onClick = onClick,
        enabled = enabled,
        color = bg,
        shape = CircleShape,
        border = if (selected && enabled) OrchGlass.ChipSelectedBorder else OrchGlass.CardBorder,
        modifier = modifier
            .heightIn(min = OrchDimens.CompactButtonHeight)
            .minimumInteractiveComponentSize()
            .semantics {
                this.selected = selected
                this.role = Role.Button
            }
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)
        ) {
            leading?.invoke()
            Text(
                text = label,
                style = labelStyle,
                color = fg,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            trailing?.invoke(fg)
        }
    }
}
