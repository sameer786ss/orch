package com.orch.app.ui.connectors

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import coil3.compose.AsyncImage
import com.orch.app.ui.ConnectorItemUi
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchBackground
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchIceTint
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchObsidianDeep
import com.orch.app.ui.theme.OrchPulsingDot
import com.orch.app.ui.theme.OrchShimmerBlock
import com.orch.app.ui.theme.OrchSuccess
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.ui.theme.obsidianFrostedBar
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState

fun formatConnectorCategory(raw: String): String =
    raw.trim()
        .split('_', '-', ' ')
        .filter { it.isNotEmpty() }
        .joinToString(" ") { word ->
            word.lowercase().replaceFirstChar(Char::uppercase)
        }

@Composable
fun ConnectorsScreen(
    connectors: ConnectorsUi,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnect: (id: String, accountId: String) -> Unit
) {
    BackHandler(onBack = onBack)
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { onRefresh() }

    val adaptive = LocalOrchAdaptiveInfo.current
    val density = LocalDensity.current
    val hazeState = rememberHazeState()
    var selectedFilter by rememberSaveable { mutableStateOf("all") }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var pendingDisconnect by remember { mutableStateOf<ConnectorItemUi?>(null) }
    var headerHeightPx by remember { mutableIntStateOf(0) }

    val headerHeight = with(density) { headerHeightPx.toDp() }.coerceAtLeast(164.dp)
    val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    val categoriesWithCounts = remember(connectors.items) {
        connectors.items
            .mapNotNull { it.definition.category.trim().takeIf(String::isNotEmpty) }
            .groupBy { it.lowercase() }
            .entries
            .map { (_, group) -> group.first() to group.size }
            .sortedBy { formatConnectorCategory(it.first).lowercase() }
    }
    val connectedCount = remember(connectors.items) {
        connectors.items.count { it.connected }
    }
    val trimmedQuery = searchQuery.trim()

    val filteredItems = remember(connectors.items, selectedFilter, trimmedQuery) {
        val byCategory = when {
            selectedFilter == "all" -> connectors.items
            selectedFilter == "connected" -> connectors.items.filter { it.connected }
            else -> connectors.items.filter {
                it.definition.category.equals(selectedFilter, ignoreCase = true)
            }
        }
        val bySearch = if (trimmedQuery.isEmpty()) {
            byCategory
        } else {
            byCategory.filter { item ->
                val def = item.definition
                def.name.contains(trimmedQuery, ignoreCase = true) ||
                    def.description.contains(trimmedQuery, ignoreCase = true) ||
                    def.category.contains(trimmedQuery, ignoreCase = true) ||
                    formatConnectorCategory(def.category).contains(trimmedQuery, ignoreCase = true)
            }
        }
        if (selectedFilter == "all") {
            bySearch.sortedWith(
                compareByDescending<ConnectorItemUi> { it.connected }
                    .thenBy { it.definition.name.lowercase() }
            )
        } else {
            bySearch.sortedBy { it.definition.name.lowercase() }
        }
    }

    val gridCells = if (adaptive.isMediumOrWider) {
        GridCells.Adaptive(minSize = 310.dp)
    } else {
        GridCells.Fixed(1)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(OrchBackground)
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .hazeSource(state = hazeState)
                .obsidianAmbientBackdrop(intensity = 0.85f)
        ) {
            LazyVerticalGrid(
                columns = gridCells,
                contentPadding = PaddingValues(
                    start = adaptive.horizontalMargin,
                    end = adaptive.horizontalMargin,
                    top = headerHeight + 14.dp,
                    bottom = navBottom + 24.dp
                ),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                connectors.error?.let { err ->
                    item(key = "error", span = { GridItemSpan(maxLineSpan) }) {
                        OrchBanner(
                            text = err,
                            isError = true,
                            actionLabel = "Retry",
                            onAction = onRefresh
                        )
                    }
                }

                if (connectors.loading && connectors.items.isEmpty()) {
                    items(6, key = { "skeleton_$it" }) {
                        ConnectorSkeletonCard()
                    }
                } else if (filteredItems.isEmpty()) {
                    item(key = "empty", span = { GridItemSpan(maxLineSpan) }) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 24.dp, vertical = 48.dp)
                        ) {
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(48.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.8f))
                                    .border(OrchGlass.cardBorder(), RoundedCornerShape(14.dp))
                            ) {
                                Codicon(
                                    glyph = Codicons.Extensions,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    size = 22.dp
                                )
                            }
                            Text(
                                text = if (trimmedQuery.isNotEmpty()) {
                                    "No connectors matching \"$trimmedQuery\""
                                } else if (selectedFilter == "connected") {
                                    "No connected apps yet"
                                } else {
                                    "No connectors available"
                                },
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center
                            )
                            Text(
                                text = "Connected apps are automatically available across all your conversations.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center
                            )
                            if (trimmedQuery.isNotEmpty() || selectedFilter != "all") {
                                TextButton(
                                    onClick = {
                                        searchQuery = ""
                                        selectedFilter = "all"
                                    }
                                ) {
                                    Text(
                                        text = "Reset filters",
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                }
                            }
                        }
                    }
                } else {
                    items(filteredItems, key = { it.definition.id }) { item ->
                        ConnectorCard(
                            item = item,
                            onConnect = { onConnect(item.definition.id) },
                            onRequestDisconnect = { pendingDisconnect = item },
                            modifier = Modifier.animateItem(
                                fadeInSpec = tween(180),
                                placementSpec = OrchMotion.GentleOffset,
                                fadeOutSpec = tween(140)
                            )
                        )
                    }
                }
            }
        }

        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .onSizeChanged { headerHeightPx = it.height }
                .obsidianFrostedBar(
                    hazeState = hazeState,
                    blurRadius = 26.dp,
                    topEdgeFade = true
                )
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .height(OrchDimens.TopBarHeight)
                    .padding(horizontal = 8.dp)
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.testTag("connectors_back_button")
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(38.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                            .border(OrchGlass.specularBorder(topAlpha = 0.22f, bottomAlpha = 0.06f), CircleShape)
                    ) {
                        Codicon(
                            glyph = Codicons.ArrowLeft,
                            contentDescription = "Back to chat",
                            tint = MaterialTheme.colorScheme.onSurface,
                            size = 18.dp
                        )
                    }
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Connectors",
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    val subtitle = when {
                        connectors.items.isEmpty() && connectors.loading -> "Loading integrations…"
                        connectedCount > 0 -> "$connectedCount of ${connectors.items.size} connected"
                        connectors.items.isNotEmpty() -> "${connectors.items.size} apps ready to connect"
                        else -> "Connect external apps"
                    }
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (connectedCount > 0) OrchSuccess else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (connectors.loading) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.size(OrchDimens.TouchTarget)
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(19.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.primary
                        )
                    }
                } else {
                    IconButton(
                        onClick = onRefresh,
                        modifier = Modifier.testTag("connectors_refresh_button")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(38.dp)
                                .clip(CircleShape)
                                .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                                .border(OrchGlass.specularBorder(topAlpha = 0.22f, bottomAlpha = 0.06f), CircleShape)
                        ) {
                            Codicon(
                                glyph = Codicons.Refresh,
                                contentDescription = "Refresh connectors",
                                tint = MaterialTheme.colorScheme.onSurface,
                                size = 18.dp
                            )
                        }
                    }
                }
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 12.dp)
            ) {
                ConnectorSearchBar(
                    query = searchQuery,
                    onQueryChange = { searchQuery = it },
                    modifier = Modifier.padding(horizontal = adaptive.horizontalMargin)
                )

                if (categoriesWithCounts.isNotEmpty() || connectedCount > 0) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = adaptive.horizontalMargin)
                    ) {
                        CategoryFilterPill(
                            label = "All",
                            count = connectors.items.size,
                            selected = selectedFilter == "all",
                            onClick = { selectedFilter = "all" }
                        )
                        if (connectedCount > 0) {
                            CategoryFilterPill(
                                label = "Connected",
                                count = connectedCount,
                                selected = selectedFilter == "connected",
                                accentDotColor = OrchSuccess,
                                onClick = { selectedFilter = "connected" }
                            )
                        }
                        categoriesWithCounts.forEach { (cat, count) ->
                            CategoryFilterPill(
                                label = formatConnectorCategory(cat),
                                count = count,
                                selected = selectedFilter.equals(cat, ignoreCase = true),
                                onClick = { selectedFilter = cat }
                            )
                        }
                    }
                }
            }

            HorizontalDivider(
                thickness = 0.75.dp,
                color = OrchIceTint.copy(alpha = 0.09f)
            )
        }
    }

    pendingDisconnect?.let { item ->
        val def = item.definition
        OrchAlertDialog(
            title = "Disconnect ${def.name}?",
            onDismiss = { pendingDisconnect = null },
            confirmLabel = "Disconnect",
            onConfirm = {
                val accountId = item.accountId
                pendingDisconnect = null
                if (accountId != null) {
                    onDisconnect(def.id, accountId)
                }
            }
        ) {
            Text(
                text = "Orch will no longer be able to access ${def.name} tools in your conversations until you reconnect.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun ConnectorSearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .height(42.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(OrchObsidianDeep.copy(alpha = 0.76f))
            .border(
                border = OrchGlass.cardBorder(highlighted = query.isNotEmpty()),
                shape = RoundedCornerShape(14.dp)
            )
            .padding(horizontal = 12.dp)
    ) {
        Codicon(
            glyph = Codicons.Search,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 16.dp
        )
        Box(
            contentAlignment = Alignment.CenterStart,
            modifier = Modifier.weight(1f)
        ) {
            if (query.isEmpty()) {
                Text(
                    text = "Search apps, tools, categories…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            BasicTextField(
                value = query,
                onValueChange = onQueryChange,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("connectors_search_input")
            )
        }
        AnimatedVisibility(visible = query.isNotEmpty()) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .clickable { onQueryChange("") }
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

@Composable
private fun CategoryFilterPill(
    label: String,
    count: Int,
    selected: Boolean,
    accentDotColor: Color? = null,
    onClick: () -> Unit
) {
    val bg by animateColorAsState(
        targetValue = if (selected) {
            MaterialTheme.colorScheme.primary
        } else {
            MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.76f)
        },
        animationSpec = OrchMotion.ColorSpec,
        label = "pillBg"
    )
    val contentColor by animateColorAsState(
        targetValue = if (selected) {
            MaterialTheme.colorScheme.onPrimary
        } else {
            MaterialTheme.colorScheme.onSurface
        },
        animationSpec = OrchMotion.ColorSpec,
        label = "pillFg"
    )
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = bg,
        border = if (selected) null else OrchGlass.cardBorder(),
        modifier = Modifier.heightIn(min = 34.dp)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
        ) {
            if (accentDotColor != null) {
                OrchPulsingDot(
                    color = if (selected) MaterialTheme.colorScheme.onPrimary else accentDotColor,
                    size = 6.dp
                )
            }
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = contentColor,
                maxLines = 1
            )
            Text(
                text = "$count",
                style = MaterialTheme.typography.labelSmall,
                color = contentColor.copy(alpha = if (selected) 0.78f else 0.58f),
                maxLines = 1
            )
        }
    }
}

@Composable
private fun ConnectorCard(
    item: ConnectorItemUi,
    onConnect: () -> Unit,
    onRequestDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val def = item.definition
    val haptics = LocalHapticFeedback.current
    val cardShape = RoundedCornerShape(20.dp)

    Surface(
        shape = cardShape,
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.86f),
        border = if (item.connected) OrchGlass.connectedBorder() else OrchGlass.cardBorder(),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 15.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(46.dp)
                        .clip(RoundedCornerShape(13.dp))
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                        .border(OrchGlass.specularBorder(topAlpha = 0.20f, bottomAlpha = 0.05f), RoundedCornerShape(13.dp))
                ) {
                    ConnectorLogo(iconUrl = def.iconUrl)
                }

                Column(
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Text(
                        text = def.name,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (def.category.isNotBlank() || def.toolCount > 0u) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (def.category.isNotBlank()) {
                                Text(
                                    text = formatConnectorCategory(def.category),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(OrchIceTint.copy(alpha = 0.07f))
                                        .padding(horizontal = 8.dp, vertical = 2.dp)
                                )
                            }
                            if (def.toolCount > 0u) {
                                Text(
                                    text = "${def.toolCount} ${if (def.toolCount == 1u) "tool" else "tools"}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }

                if (item.connected && !item.busy) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(OrchSuccess.copy(alpha = 0.14f))
                            .border(BorderStroke(1.dp, OrchSuccess.copy(alpha = 0.28f)), CircleShape)
                            .padding(horizontal = 9.dp, vertical = 4.dp)
                    ) {
                        OrchPulsingDot(color = OrchSuccess, size = 6.dp)
                        Text(
                            text = "Connected",
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                            color = OrchSuccess
                        )
                    }
                }
            }

            Spacer(Modifier.height(11.dp))

            Text(
                text = def.description.ifBlank { "Connect ${def.name} to use its tools inside your chats." },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                minLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            Spacer(Modifier.height(14.dp))

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = if (item.connected) "Active in all chats" else "OAuth integration",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(Modifier.width(12.dp))
                if (item.connected) {
                    Surface(
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            onRequestDisconnect()
                        },
                        enabled = !item.busy,
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.28f)),
                        modifier = Modifier
                            .heightIn(min = 38.dp)
                            .testTag("connector_disconnect_${def.id}")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp)
                        ) {
                            if (item.busy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.error
                                )
                            } else {
                                Text(
                                    text = "Disconnect",
                                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.error
                                )
                            }
                        }
                    }
                } else {
                    Surface(
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            onConnect()
                        },
                        enabled = !item.busy,
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier
                            .heightIn(min = 38.dp)
                            .testTag("connector_connect_${def.id}")
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                        ) {
                            if (item.busy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.onPrimary
                                )
                            } else {
                                Text(
                                    text = "Connect",
                                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.onPrimary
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
private fun ConnectorSkeletonCard() {
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.72f),
        border = OrchGlass.cardBorder(),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 15.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                OrchShimmerBlock(
                    shape = RoundedCornerShape(13.dp),
                    modifier = Modifier.size(46.dp)
                )
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OrchShimmerBlock(modifier = Modifier.size(width = 132.dp, height = 16.dp))
                    OrchShimmerBlock(modifier = Modifier.size(width = 88.dp, height = 12.dp))
                }
            }
            Spacer(Modifier.height(14.dp))
            OrchShimmerBlock(modifier = Modifier.fillMaxWidth().height(13.dp))
            Spacer(Modifier.height(8.dp))
            OrchShimmerBlock(modifier = Modifier.fillMaxWidth(0.72f).height(13.dp))
            Spacer(Modifier.height(16.dp))
            Row(
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth()
            ) {
                OrchShimmerBlock(modifier = Modifier.size(width = 96.dp, height = 12.dp))
                OrchShimmerBlock(
                    shape = CircleShape,
                    modifier = Modifier.size(width = 88.dp, height = 34.dp)
                )
            }
        }
    }
}

@Composable
private fun ConnectorLogo(iconUrl: String?) {
    val url = iconUrl?.trim()?.takeIf { it.isNotEmpty() }
    if (url != null) {
        AsyncImage(
            model = url,
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(25.dp)
        )
    } else {
        Codicon(
            glyph = Codicons.Extensions,
            contentDescription = null,
            tint = OrchIceTint.copy(alpha = 0.78f),
            size = 22.dp
        )
    }
}
