package com.orch.app.ui.components

import android.content.ClipData
import android.text.format.DateUtils
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonShapes
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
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
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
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
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchShapes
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

fun segmentPosition(index: Int, count: Int): SegmentPosition = when {
    count <= 1 -> SegmentPosition.Single
    index == 0 -> SegmentPosition.Leading
    index == count - 1 -> SegmentPosition.Trailing
    else -> SegmentPosition.Middle
}

@Composable
fun animateCorner(target: Dp): Dp {
    val corner by animateDpAsState(
        targetValue = target,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "corner"
    )
    return corner.coerceAtLeast(0.dp)
}

fun Modifier.orchTopBarFade(color: Color): Modifier = background(
    Brush.verticalGradient(
        0f to color.copy(alpha = 0.78f),
        0.65f to color.copy(alpha = 0.36f),
        1f to Color.Transparent
    )
)

@Composable
fun OrchIconButton(
    glyph: String,
    contentDescription: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    size: Dp = 44.dp,
    iconSize: Dp = 22.dp,
    containerColor: Color = OrchTheme.colors.container,
    contentColor: Color = OrchTheme.colors.text,
    filled: Boolean = false,
    autoMirror: Boolean = false
) {
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val corner = animateCorner(if (pressed) size * 0.32f else size / 2)
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(corner),
        color = containerColor,
        contentColor = if (enabled) contentColor else contentColor.copy(alpha = 0.38f),
        interactionSource = interactionSource,
        modifier = modifier.size(size)
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
            Symbol(
                glyph = glyph,
                contentDescription = contentDescription,
                size = iconSize,
                filled = filled,
                autoMirror = autoMirror
            )
        }
    }
}

@Composable
fun OrchIconGroup(
    modifier: Modifier = Modifier,
    containerColor: Color = OrchTheme.colors.container,
    content: @Composable RowScope.() -> Unit
) {
    Surface(
        shape = CircleShape,
        color = containerColor,
        contentColor = OrchTheme.colors.text,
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
            .size(width = 40.dp, height = 44.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClickLabel = contentDescription, role = Role.Button, onClick = onClick)
            .semantics { this.contentDescription = contentDescription }
    ) {
        CompositionLocalProvider(
            LocalContentColor provides if (enabled) colors.text else colors.textTertiary,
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
    tonalColor: Color = OrchTheme.colors.containerHigh
) {
    val colors = OrchTheme.colors
    val (container, content) = when (style) {
        OrchButtonStyle.Primary -> colors.accent to colors.onAccent
        OrchButtonStyle.Tonal -> tonalColor to colors.text
        OrchButtonStyle.Inverse -> colors.inverse to colors.onInverse
        OrchButtonStyle.Text -> Color.Transparent to colors.text
        OrchButtonStyle.Danger -> colors.error to colors.onError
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
    containerColor: Color = OrchTheme.colors.container
) {
    val colors = OrchTheme.colors
    val corner = animateCorner(if (selected) 12.dp else 17.dp)
    val background by animateColorAsState(
        targetValue = if (selected) colors.inverse else containerColor,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "chipColor"
    )
    val contentColor = if (selected) colors.onInverse else colors.text
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(corner),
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
    val colors = OrchTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        modifier = modifier.fillMaxWidth()
    ) {
        options.forEachIndexed { index, option ->
            val isSelected = option == selected
            val position = segmentPosition(index, options.size)
            val outer = height / 2
            val start = animateCorner(
                if (isSelected || position == SegmentPosition.Leading || position == SegmentPosition.Single) outer else OrchShapes.SegmentInner
            )
            val end = animateCorner(
                if (isSelected || position == SegmentPosition.Trailing || position == SegmentPosition.Single) outer else OrchShapes.SegmentInner
            )
            Surface(
                onClick = { onSelect(option) },
                shape = RoundedCornerShape(topStart = start, bottomStart = start, topEnd = end, bottomEnd = end),
                color = if (isSelected) colors.inverse else containerColor,
                contentColor = if (isSelected) colors.onInverse else colors.text,
                modifier = Modifier
                    .weight(1f)
                    .height(height)
                    .semantics {
                        this.selected = isSelected
                        role = Role.RadioButton
                    }
            ) {
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    Text(text = label(option), style = MaterialTheme.typography.labelLarge, maxLines = 1)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchLoader(
    modifier: Modifier = Modifier,
    size: Dp = 16.dp,
    color: Color = OrchTheme.colors.textSecondary
) {
    LoadingIndicator(
        color = color,
        modifier = modifier.size(size)
    )
}

@Composable
fun OrchStatusDot(
    modifier: Modifier = Modifier,
    color: Color = OrchTheme.colors.accent,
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
    val colors = OrchTheme.colors
    val arc = color ?: if (ratio >= warnAt) colors.error else colors.textSecondary
    CircularProgressIndicator(
        progress = { ratio.coerceIn(0f, 1f) },
        color = arc,
        trackColor = colors.outline,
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
    color: Color = OrchTheme.colors.accent
) {
    if (progress == null) {
        LinearWavyProgressIndicator(
            color = color,
            trackColor = OrchTheme.colors.outline,
            modifier = modifier.fillMaxWidth()
        )
    } else {
        LinearWavyProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            color = color,
            trackColor = OrchTheme.colors.outline,
            modifier = modifier.fillMaxWidth()
        )
    }
}

@Composable
fun OrchTile(
    modifier: Modifier = Modifier,
    size: Dp = 42.dp,
    shape: Shape = OrchShapes.Tile,
    color: Color = OrchTheme.colors.container,
    contentColor: Color = OrchTheme.colors.text,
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
        AnimatedContent(targetState = copied, label = "copyState") { isCopied ->
            Symbol(
                glyph = if (isCopied) Symbols.Check else Symbols.ContentCopy,
                contentDescription = null,
                tint = if (isCopied) successColor else tint,
                size = iconSize
            )
        }
    }
}

@Composable
fun OrchSectionLabel(
    text: String,
    modifier: Modifier = Modifier,
    count: Int? = null
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 22.dp, end = 22.dp, top = 18.dp, bottom = 4.dp)
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = OrchTheme.colors.textSecondary
        )
        if (count != null && count > 0) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .heightIn(min = 20.dp)
                    .clip(CircleShape)
                    .background(OrchTheme.colors.accent)
                    .padding(horizontal = 7.dp)
            ) {
                Text(
                    text = count.toString(),
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontWeight = FontWeight.Bold,
                        fontFeatureSettings = "tnum"
                    ),
                    color = OrchTheme.colors.onAccent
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
    color: Color = OrchTheme.colors.text
) {
    OrchRowTitle(text = AnnotatedString(text), modifier = modifier, color = color)
}

@Composable
fun OrchRowTitle(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    color: Color = OrchTheme.colors.text
) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium),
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
    color: Color = OrchTheme.colors.textSecondary,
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
        style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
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
    val colors = OrchTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = if (detail == null) Alignment.CenterVertically else Alignment.Top,
        modifier = modifier
            .padding(horizontal = 6.dp, vertical = 2.dp)
            .clip(RoundedCornerShape(18.dp))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 11.dp)
    ) {
        Symbol(glyph = glyph, contentDescription = null, size = 20.dp, tint = if (destructive) colors.error else colors.textSecondary)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
                color = if (destructive) colors.error else colors.text
            )
            if (detail != null) {
                Text(
                    text = detail,
                    style = if (monoDetail) {
                        CodeTextStyle.copy(fontSize = MaterialTheme.typography.labelSmall.fontSize)
                    } else {
                        MaterialTheme.typography.labelSmall
                    },
                    color = colors.textSecondary,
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
    val colors = OrchTheme.colors
    val tint = if (isError) colors.error else colors.textSecondary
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
    val colors = OrchTheme.colors
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = modifier
            .fillMaxSize()
            .padding(horizontal = 32.dp)
    ) {
        if (glyph != null) {
            OrchTile(size = 52.dp, shape = RoundedCornerShape(18.dp)) {
                Symbol(glyph = glyph, contentDescription = null, size = 24.dp, tint = if (isError) colors.error else colors.textSecondary)
            }
            Spacer(Modifier.height(16.dp))
        }
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            color = if (isError) colors.error else colors.text,
            textAlign = TextAlign.Center
        )
        if (body != null) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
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
    containerColor: Color = OrchTheme.colors.container,
    height: Dp = 48.dp,
    focusRequester: FocusRequester? = null,
    onSubmit: (() -> Unit)? = null
) {
    val colors = OrchTheme.colors
    BasicTextField(
        state = state,
        lineLimits = TextFieldLineLimits.SingleLine,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.text),
        cursorBrush = SolidColor(colors.accent),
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
                    if (state.text.isEmpty()) {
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
                if (state.text.isNotEmpty()) {
                    OrchIconButton(
                        glyph = Symbols.Close,
                        contentDescription = "Clear search",
                        onClick = { state.clearText() },
                        size = 36.dp,
                        iconSize = 18.dp,
                        containerColor = Color.Transparent,
                        contentColor = colors.textSecondary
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
    containerColor: Color = if (fullScreen) OrchTheme.colors.background else OrchTheme.colors.sheet,
    content: @Composable ColumnScope.() -> Unit
) {
    val colors = OrchTheme.colors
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
        contentColor = colors.text,
        scrimColor = colors.scrim,
        dragHandle = if (fullScreen) null else {
            {
                Box(
                    modifier = Modifier
                        .padding(top = 10.dp, bottom = 4.dp)
                        .size(width = 36.dp, height = 4.dp)
                        .clip(CircleShape)
                        .background(colors.outline)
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
    val colors = OrchTheme.colors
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
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (subtitleContent != null) {
                subtitleContent()
            } else if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.textSecondary,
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
                containerColor = colors.sheetContainer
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
    val colors = OrchTheme.colors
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
                color = if (destructive) colors.errorContainer else colors.sheetContainer,
                contentColor = if (destructive) colors.error else colors.text
            ) {
                Symbol(glyph = glyph, contentDescription = null, size = 24.dp)
            }
            Spacer(Modifier.height(14.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = colors.text,
                textAlign = TextAlign.Center
            )
            Spacer(Modifier.height(6.dp))
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary,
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
    val colors = OrchTheme.colors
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
                    armed -> colors.error
                    else -> colors.errorContainer
                },
                animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
                label = "swipeDelete"
            )
            val tint = if (armed) colors.onError else colors.error
            Box(
                contentAlignment = Alignment.CenterEnd,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(container)
                    .padding(horizontal = 20.dp)
            ) {
                if (swiping) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Symbol(glyph = Symbols.Delete, contentDescription = null, size = 18.dp, tint = tint)
                        Text(text = "Delete", style = MaterialTheme.typography.labelLarge, color = tint)
                    }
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
    SnackbarHost(hostState = hostState, modifier = modifier) { data ->
        Surface(
            shape = CircleShape,
            color = OrchTheme.colors.inverse,
            contentColor = OrchTheme.colors.onInverse,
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
