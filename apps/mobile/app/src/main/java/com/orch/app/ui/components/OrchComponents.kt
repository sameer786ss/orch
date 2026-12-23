package com.orch.app.ui.components

import android.content.ClipData
import android.text.format.DateUtils
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.ButtonShapes
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.ToggleButtonShapes
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import coil3.compose.AsyncImage
import com.orch.app.data.OrchSentry
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchShapes
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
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

fun formatRelativeTime(timestampMillis: Long, nowMillis: Long): String {
    if ((nowMillis - timestampMillis) < DateUtils.MINUTE_IN_MILLIS) return "Now"
    return DateUtils.getRelativeTimeSpanString(
        timestampMillis,
        nowMillis,
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE
    ).toString()
}

enum class SegmentPosition { Single, Leading, Middle, Trailing }

enum class StackPosition { Single, Top, Middle, Bottom }

fun segmentShape(position: SegmentPosition, outer: Dp, inner: Dp = OrchShapes.SegmentInner): Shape = when (position) {
    SegmentPosition.Single -> RoundedCornerShape(outer)
    SegmentPosition.Leading -> RoundedCornerShape(topStart = outer, bottomStart = outer, topEnd = inner, bottomEnd = inner)
    SegmentPosition.Middle -> RoundedCornerShape(inner)
    SegmentPosition.Trailing -> RoundedCornerShape(topStart = inner, bottomStart = inner, topEnd = outer, bottomEnd = outer)
}

fun stackShape(position: StackPosition, outer: Dp = OrchShapes.SegmentOuter, inner: Dp = OrchShapes.SegmentInner): Shape = when (position) {
    StackPosition.Single -> RoundedCornerShape(outer)
    StackPosition.Top -> RoundedCornerShape(topStart = outer, topEnd = outer, bottomStart = inner, bottomEnd = inner)
    StackPosition.Middle -> RoundedCornerShape(inner)
    StackPosition.Bottom -> RoundedCornerShape(topStart = inner, topEnd = inner, bottomStart = outer, bottomEnd = outer)
}

fun stackPosition(index: Int, count: Int): StackPosition = when {
    count <= 1 -> StackPosition.Single
    index == 0 -> StackPosition.Top
    index == count - 1 -> StackPosition.Bottom
    else -> StackPosition.Middle
}

fun Modifier.orchTopBarFade(color: Color): Modifier = background(
    Brush.verticalGradient(
        0f to color.copy(alpha = 0.94f),
        0.72f to color.copy(alpha = 0.68f),
        1f to Color.Transparent
    )
)

@Composable
fun OrchTopBar(
    modifier: Modifier = Modifier,
    leading: @Composable RowScope.() -> Unit = {},
    title: @Composable RowScope.() -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .orchTopBarFade(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .height(OrchDimens.BarHeight)
            .padding(horizontal = 14.dp)
    ) {
        leading()
        title()
        actions()
    }
}

@Composable
fun OrchListScaffold(
    topBar: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    snackbarHostState: SnackbarHostState? = null,
    imeInsets: Boolean = false,
    bottomBar: @Composable () -> Unit = {},
    content: @Composable BoxScope.(topPadding: Dp) -> Unit
) {
    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight
    val insetsModifier = if (imeInsets) {
        Modifier.windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
    } else {
        Modifier
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .fillMaxSize()
            .then(insetsModifier)
    ) {
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            content(topBarInset)
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
            ) {
                topBar()
            }
            if (snackbarHostState != null) {
                OrchSnackbarHost(
                    hostState = snackbarHostState,
                    modifier = Modifier.align(Alignment.BottomCenter)
                )
            }
        }
        bottomBar()
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchIconButton(
    glyph: String,
    contentDescription: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    size: Dp = 44.dp,
    iconSize: Dp = 22.dp,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    filled: Boolean = false,
    autoMirror: Boolean = false,
    enforceMinTouchTarget: Boolean = true,
) {
    val sizedModifier = if (enforceMinTouchTarget) {
        modifier.minimumInteractiveComponentSize().size(size)
    } else {
        modifier.size(size)
    }
    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        shapes = IconButtonDefaults.shapes(
            shape = CircleShape,
            pressedShape = RoundedCornerShape(size * 0.32f)
        ),
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = containerColor,
            contentColor = contentColor,
            disabledContainerColor = if (containerColor == Color.Transparent) {
                Color.Transparent
            } else {
                containerColor.copy(alpha = 0.4f)
            },
            disabledContentColor = contentColor.copy(alpha = 0.38f)
        ),
        modifier = sizedModifier
    ) {
        Symbol(
            glyph = glyph,
            contentDescription = contentDescription,
            size = iconSize,
            filled = filled,
            autoMirror = autoMirror
        )
    }
}

@Composable
fun OrchIconGroup(
    modifier: Modifier = Modifier,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainer,
    content: @Composable RowScope.() -> Unit
) {
    Surface(
        shape = CircleShape,
        color = containerColor,
        contentColor = MaterialTheme.colorScheme.onSurface,
        modifier = modifier.height(44.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = 3.dp),
            content = content
        )
    }
}

@Composable
fun OrchIconGroupItem(
    contentDescription: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    content: @Composable () -> Unit
) {
    val colors = OrchTheme.colors
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .size(width = 40.dp, height = 44.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClickLabel = contentDescription, role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription }
    ) {
        CompositionLocalProvider(
            LocalContentColor provides if (enabled) MaterialTheme.colorScheme.onSurface else colors.textTertiary,
            content = content
        )
    }
}

enum class OrchButtonStyle { Primary, Tonal, Inverse, Text, Danger }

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
    height: Dp = 48.dp,
    position: SegmentPosition = SegmentPosition.Single,
    tonalColor: Color = MaterialTheme.colorScheme.surfaceContainerHigh
) {
    val scheme = MaterialTheme.colorScheme
    val (container, content) = when (style) {
        OrchButtonStyle.Primary -> scheme.primary to scheme.onPrimary
        OrchButtonStyle.Tonal -> tonalColor to scheme.onSurface
        OrchButtonStyle.Inverse -> scheme.inverseSurface to scheme.inverseOnSurface
        OrchButtonStyle.Text -> Color.Transparent to scheme.onSurface
        OrchButtonStyle.Danger -> scheme.error to scheme.onError
    }
    val outer = height / 2
    val pressedOuter = height * 0.3f
    val shapes = ButtonShapes(
        shape = segmentShape(position, outer),
        pressedShape = segmentShape(position, pressedOuter, minOf(OrchShapes.SegmentInner, pressedOuter))
    )
    Button(
        onClick = onClick,
        shapes = shapes,
        enabled = enabled && !loading,
        colors = ButtonDefaults.buttonColors(
            containerColor = container,
            contentColor = content,
            disabledContainerColor = if (style == OrchButtonStyle.Text) Color.Transparent else container.copy(alpha = 0.4f),
            disabledContentColor = content.copy(alpha = if (loading) 1f else 0.5f)
        ),
        elevation = null,
        contentPadding = PaddingValues(horizontal = if (position == SegmentPosition.Single) 22.dp else 12.dp),
        modifier = modifier.heightIn(min = height)
    ) {
        if (loading) {
            OrchLoader(size = 18.dp, color = content)
            Spacer(Modifier.width(8.dp))
        } else if (leadingIcon != null) {
            leadingIcon()
            Spacer(Modifier.width(10.dp))
        } else if (glyph != null) {
            Symbol(glyph = glyph, contentDescription = null, size = 20.dp)
            Spacer(Modifier.width(8.dp))
        }
        Text(
            text = text,
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun OrchChip(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    count: Int? = null,
    leading: (@Composable () -> Unit)? = null,
    trailingGlyph: String? = null,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainer
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val background by animateColorAsState(
        targetValue = if (selected) scheme.inverseSurface else containerColor,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "chipColor"
    )
    val contentColor = if (selected) scheme.inverseOnSurface else scheme.onSurface
    Surface(
        onClick = onClick,
        shape = if (selected) MaterialTheme.shapes.medium else CircleShape,
        color = background,
        contentColor = contentColor,
        modifier = modifier
            .height(34.dp)
            .semantics { this.selected = selected }
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(horizontal = 14.dp)
        ) {
            leading?.invoke()
            Text(text = label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            if (count != null) {
                Text(
                    text = count.toString(),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) contentColor.copy(alpha = 0.6f) else colors.textTertiary,
                    maxLines = 1
                )
            }
            if (trailingGlyph != null) {
                Symbol(glyph = trailingGlyph, contentDescription = null, size = 16.dp)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun <T> OrchSegmentedControl(
    options: List<T>,
    selected: T,
    label: (T) -> String,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    height: Dp = 52.dp,
    containerColor: Color = OrchTheme.colors.sheetContainer
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        modifier = modifier.fillMaxWidth()
    ) {
        options.forEachIndexed { index, option ->
            val isSelected = option == selected
            val shapes = if (options.size <= 1) {
                ToggleButtonShapes(
                    shape = CircleShape,
                    pressedShape = MaterialTheme.shapes.medium,
                    checkedShape = CircleShape
                )
            } else {
                when (index) {
                    0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                    options.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                    else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
                }
            }
            ToggleButton(
                checked = isSelected,
                onCheckedChange = { if (it) onSelect(option) },
                shapes = shapes,
                colors = ToggleButtonDefaults.toggleButtonColors(
                    containerColor = containerColor,
                    contentColor = scheme.onSurface,
                    checkedContainerColor = scheme.inverseSurface,
                    checkedContentColor = scheme.inverseOnSurface
                ),
                elevation = null,
                contentPadding = PaddingValues(horizontal = 12.dp),
                modifier = Modifier
                    .weight(1f)
                    .height(height)
            ) {
                Text(text = label(option), style = MaterialTheme.typography.labelLarge, maxLines = 1)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchLoader(
    modifier: Modifier = Modifier,
    size: Dp = 16.dp,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant
) {
    LoadingIndicator(
        color = color,
        modifier = modifier.size(size)
    )
}

@Composable
fun OrchCenteredLoader(
    modifier: Modifier = Modifier,
    size: Dp = 44.dp,
    color: Color = MaterialTheme.colorScheme.primary
) {
    Box(contentAlignment = Alignment.Center, modifier = modifier.fillMaxSize()) {
        OrchLoader(size = size, color = color)
    }
}

@Composable
fun OrchStatusDot(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.primary,
    size: Dp = 8.dp
) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(color)
    )
}

@Composable
fun OrchContextRing(
    ratio: Float,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    color: Color? = null,
    warnAt: Float = 0.8f
) {
    val scheme = MaterialTheme.colorScheme
    val arc = color ?: if (ratio >= warnAt) scheme.error else scheme.onSurfaceVariant
    CircularProgressIndicator(
        progress = { ratio.coerceIn(0f, 1f) },
        color = arc,
        trackColor = scheme.outline,
        strokeWidth = 2.6.dp,
        strokeCap = StrokeCap.Round,
        gapSize = 0.dp,
        modifier = modifier.size(size)
    )
}

@Composable
fun OrchWavyProgress(
    progress: Float?,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.primary
) {
    if (progress == null) {
        LinearWavyProgressIndicator(
            color = color,
            trackColor = MaterialTheme.colorScheme.outline,
            modifier = modifier.fillMaxWidth()
        )
    } else {
        LinearWavyProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            color = color,
            trackColor = MaterialTheme.colorScheme.outline,
            modifier = modifier.fillMaxWidth()
        )
    }
}

@Composable
fun OrchTile(
    modifier: Modifier = Modifier,
    size: Dp = 42.dp,
    shape: Shape = MaterialTheme.shapes.medium,
    color: Color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    content: @Composable () -> Unit
) {
    Surface(
        shape = shape,
        color = color,
        contentColor = contentColor,
        modifier = modifier.size(size)
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
            content()
        }
    }
}

@Composable
fun OrchAvatar(
    photoUrl: String?,
    fallbackLabel: String?,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    contentDescription: String? = null
) {
    val label = fallbackLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "?"
    val initial = remember(label) {
        String(Character.toChars(label.codePointAt(0))).uppercase(Locale.ROOT)
    }
    val url = photoUrl?.trim()?.takeIf { it.isNotEmpty() }
    var imageLoaded by remember(url) { mutableStateOf(false) }
    Surface(
        shape = CircleShape,
        color = OrchTheme.colors.avatar,
        contentColor = Color.White,
        modifier = modifier.size(size)
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
            if (!imageLoaded) {
                Text(
                    text = initial,
                    style = if (size >= 52.dp) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleMedium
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
fun OrchCopyButton(
    text: String,
    clipLabel: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    iconSize: Dp = 18.dp,
    size: Dp = 36.dp,
    tint: Color = OrchTheme.colors.textTertiary,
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
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .minimumInteractiveComponentSize()
            .size(size)
            .clip(CircleShape)
            .clickable(onClickLabel = if (copied) "Copied" else contentDescription, role = Role.Button) {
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
            }
    ) {
        Symbol(
            glyph = if (copied) Symbols.Check else Symbols.ContentCopy,
            contentDescription = null,
            tint = if (copied) successColor else tint,
            size = iconSize
        )
    }
}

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
            .padding(start = 22.dp, end = 22.dp, top = 18.dp, bottom = 4.dp)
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
fun OrchRow(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
    contentPadding: PaddingValues = PaddingValues(horizontal = 22.dp, vertical = 10.dp),
    minHeight: Dp = 62.dp,
    content: @Composable ColumnScope.() -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = minHeight)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(contentPadding)
    ) {
        leading?.invoke()
        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f),
            content = content
        )
        if (trailing != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                content = trailing
            )
        }
    }
}

@Composable
fun OrchRowTitle(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurface
) {
    OrchRowTitle(text = AnnotatedString(text), modifier = modifier, color = color)
}

@Composable
fun OrchRowTitle(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurface
) {
    Text(
        text = text,
        style = OrchTextStyles.RowTitle,
        color = color,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
    )
}

@Composable
fun OrchRowSubtitle(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    glyph: String? = null,
    filledGlyph: Boolean = false
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        modifier = modifier
    ) {
        if (glyph != null) {
            Symbol(glyph = glyph, contentDescription = null, size = 15.dp, tint = color, filled = filledGlyph)
        }
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun OrchMeta(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = OrchTheme.colors.textTertiary
) {
    Text(
        text = text,
        style = OrchTextStyles.MetaTabular,
        color = color,
        maxLines = 1,
        modifier = modifier
    )
}

@Composable
fun OrchMenuItem(
    glyph: String,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    detail: String? = null,
    monoDetail: Boolean = false,
    destructive: Boolean = false
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = if (detail == null) Alignment.CenterVertically else Alignment.Top,
        modifier = modifier
            .padding(horizontal = 6.dp, vertical = 2.dp)
            .clip(MaterialTheme.shapes.large)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp)
    ) {
        Symbol(
            glyph = glyph,
            contentDescription = null,
            size = 20.dp,
            tint = if (destructive) scheme.error else scheme.onSurfaceVariant
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f)
        ) {
            Text(
                text = title,
                style = OrchTextStyles.StatusPlain,
                color = if (destructive) scheme.error else scheme.onSurface
            )
            if (detail != null) {
                Text(
                    text = detail,
                    style = if (monoDetail) OrchTextStyles.CodeSmall else MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
fun OrchNotice(
    text: String,
    modifier: Modifier = Modifier,
    isError: Boolean = true,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    val scheme = MaterialTheme.colorScheme
    val tint = if (isError) scheme.error else scheme.onSurfaceVariant
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 40.dp)
    ) {
        Symbol(
            glyph = if (isError) Symbols.Error else Symbols.Info,
            contentDescription = null,
            size = 18.dp,
            tint = tint
        )
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = tint,
            modifier = Modifier.weight(1f)
        )
        if (actionLabel != null && onAction != null) {
            OrchButton(
                text = actionLabel,
                onClick = onAction,
                style = OrchButtonStyle.Tonal,
                height = 36.dp
            )
        }
    }
}

@Composable
fun OrchEmptyState(
    title: String,
    modifier: Modifier = Modifier,
    body: String? = null,
    glyph: String? = null,
    isError: Boolean = false,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    val scheme = MaterialTheme.colorScheme
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = modifier
            .fillMaxSize()
            .padding(horizontal = 32.dp)
    ) {
        if (glyph != null) {
            OrchTile(size = 52.dp, shape = MaterialTheme.shapes.large) {
                Symbol(
                    glyph = glyph,
                    contentDescription = null,
                    size = 24.dp,
                    tint = if (isError) scheme.error else scheme.onSurfaceVariant
                )
            }
            Spacer(Modifier.height(16.dp))
        }
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = if (isError) scheme.error else scheme.onSurface,
            textAlign = TextAlign.Center
        )
        if (body != null) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
        }
        if (actionLabel != null && onAction != null) {
            Spacer(Modifier.height(18.dp))
            OrchButton(text = actionLabel, onClick = onAction, style = OrchButtonStyle.Tonal, height = 44.dp)
        }
    }
}

@Composable
fun OrchSearchField(
    state: TextFieldState,
    placeholder: String,
    modifier: Modifier = Modifier,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainer,
    height: Dp = 48.dp,
    focusRequester: FocusRequester? = null,
    onSubmit: (() -> Unit)? = null
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val isEmpty by remember(state) { derivedStateOf { state.text.isEmpty() } }
    BasicTextField(
        state = state,
        lineLimits = TextFieldLineLimits.SingleLine,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface),
        cursorBrush = SolidColor(scheme.primary),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        onKeyboardAction = KeyboardActionHandler { onSubmit?.invoke() },
        decorator = { inner ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(height)
                    .clip(CircleShape)
                    .background(containerColor)
                    .padding(start = 16.dp, end = 6.dp)
            ) {
                Symbol(glyph = Symbols.Search, contentDescription = null, size = 20.dp, tint = colors.textTertiary)
                Box(contentAlignment = Alignment.CenterStart, modifier = Modifier.weight(1f)) {
                    if (isEmpty) {
                        Text(
                            text = placeholder,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    inner()
                }
                if (!isEmpty) {
                    OrchIconButton(
                        glyph = Symbols.Close,
                        contentDescription = "Clear search",
                        onClick = { state.clearText() },
                        size = 36.dp,
                        iconSize = 18.dp,
                        containerColor = Color.Transparent,
                        contentColor = scheme.onSurfaceVariant
                    )
                }
            }
        },
        modifier = modifier
            .fillMaxWidth()
            .then(if (focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier)
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrchSheet(
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    fullScreen: Boolean = false,
    dismissible: Boolean = true,
    containerColor: Color = if (fullScreen) MaterialTheme.colorScheme.background else OrchTheme.colors.sheet,
    content: @Composable ColumnScope.() -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val latestDismissible by rememberUpdatedState(dismissible)
    val sheetState = rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        confirmValueChange = { target -> latestDismissible || target != SheetValue.Hidden }
    )
    ModalBottomSheet(
        onDismissRequest = { if (latestDismissible) onDismiss() },
        sheetState = sheetState,
        sheetMaxWidth = if (fullScreen) Dp.Unspecified else 640.dp,
        sheetGesturesEnabled = !fullScreen && dismissible,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = dismissible,
            shouldDismissOnClickOutside = dismissible
        ),
        shape = if (fullScreen) RectangleShape else OrchShapes.Sheet,
        containerColor = containerColor,
        contentColor = scheme.onSurface,
        scrimColor = scheme.scrim,
        dragHandle = if (fullScreen) null else {
            {
                Box(
                    modifier = Modifier
                        .padding(top = 10.dp, bottom = 4.dp)
                        .size(width = 36.dp, height = 4.dp)
                        .clip(CircleShape)
                        .background(scheme.outline)
                )
            }
        },
        contentWindowInsets = {
            if (fullScreen) WindowInsets(0) else BottomSheetDefaults.modalWindowInsets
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
                    .padding(bottom = 12.dp)
            },
            content = content
        )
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
                contentDescription = "Close",
                onClick = onClose,
                size = 38.dp,
                iconSize = 20.dp,
                containerColor = OrchTheme.colors.sheetContainer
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
    val scheme = MaterialTheme.colorScheme
    OrchSheet(onDismiss = onDismiss) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 28.dp, vertical = 14.dp)
        ) {
            OrchTile(
                size = 56.dp,
                shape = CircleShape,
                color = if (destructive) scheme.errorContainer else OrchTheme.colors.sheetContainer,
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
                .padding(horizontal = 20.dp, vertical = 8.dp)
        ) {
            OrchButton(
                text = confirmLabel,
                onClick = onConfirm,
                style = if (destructive) OrchButtonStyle.Danger else OrchButtonStyle.Primary,
                height = 52.dp,
                modifier = Modifier.fillMaxWidth()
            )
            OrchButton(
                text = "Cancel",
                onClick = onDismiss,
                style = OrchButtonStyle.Text,
                height = 48.dp,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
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
                    .padding(horizontal = 20.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.graphicsLayer { alpha = if (swiping) 1f else 0f }
                ) {
                    Symbol(glyph = Symbols.Delete, contentDescription = null, size = 18.dp, tint = tint)
                    Text(text = "Delete", style = MaterialTheme.typography.labelLarge, color = tint)
                }
            }
        },
        modifier = modifier,
        content = content
    )
}

@Composable
fun OrchSnackbarHost(
    hostState: SnackbarHostState,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    SnackbarHost(hostState = hostState, modifier = modifier) { data ->
        Surface(
            shape = CircleShape,
            color = scheme.inverseSurface,
            contentColor = scheme.inverseOnSurface,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
        ) {
            Text(
                text = data.visuals.message,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 13.dp)
            )
        }
    }
}
