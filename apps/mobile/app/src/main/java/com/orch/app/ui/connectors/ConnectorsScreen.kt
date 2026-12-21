package com.orch.app.ui.connectors

import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import com.orch.app.protocol.model.ComposioToolkit
import com.orch.app.ui.ConnectorItemUi
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchHeaderIconButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchShimmerBlock
import com.orch.app.ui.theme.OrchShimmerText
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import java.util.Locale

private data class CategoryFilterUi(
    val id: String,
    val label: String,
    val count: Int
)

private val CATEGORY_SPLIT_REGEX = Regex("[-_]+")

private fun connectorCategories(def: ComposioToolkit): List<String> =
    def.categories
        .orEmpty()
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .ifEmpty { listOf("Other") }

private fun formatCategoryLabel(raw: String): String =
    CATEGORY_SPLIT_REGEX
        .split(raw.trim())
        .filter { it.isNotEmpty() }
        .joinToString(" ") { part ->
            part.replaceFirstChar { ch -> if (ch.isLowerCase()) ch.titlecase(Locale.ROOT) else ch.toString() }
        }

@Composable
fun ConnectorsScreen(
    connectors: ConnectorsUi,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnect: (id: String, accountId: String) -> Unit
) {
    LaunchedEffect(Unit) {
        if (connectors.items.isEmpty() && !connectors.loading && connectors.error == null) {
            onRefresh()
        }
    }

    val adaptive = LocalOrchAdaptiveInfo.current
    var selectedFilter by rememberSaveable { mutableStateOf("all") }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var pendingDisconnectSlug by rememberSaveable { mutableStateOf<String?>(null) }
    var disconnectError by rememberSaveable { mutableStateOf<String?>(null) }

    val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    val connectedCount = remember(connectors.items) {
        connectors.items.count { it.connected }
    }
    val categoryFilters = remember(connectors.items) {
        val counts = linkedMapOf<String, Pair<String, Int>>()
        for (item in connectors.items) {
            val seen = hashSetOf<String>()
            for (raw in connectorCategories(item.definition)) {
                val key = raw.lowercase(Locale.ROOT)
                if (!seen.add(key)) continue
                val existing = counts[key]
                counts[key] = if (existing == null) {
                    formatCategoryLabel(raw) to 1
                } else {
                    existing.first to (existing.second + 1)
                }
            }
        }
        counts.entries
            .sortedWith(
                compareByDescending<Map.Entry<String, Pair<String, Int>>> { it.value.second }
                    .thenBy { it.value.first.lowercase(Locale.ROOT) }
            )
            .map { CategoryFilterUi(id = it.key, label = it.value.first, count = it.value.second) }
    }
    LaunchedEffect(categoryFilters, connectedCount) {
        if (selectedFilter == "connected" && connectedCount == 0) {
            selectedFilter = "all"
        } else if (selectedFilter != "all" && selectedFilter != "connected" && categoryFilters.none { it.id == selectedFilter }) {
            selectedFilter = "all"
        }
    }
    val trimmedQuery = searchQuery.trim()

    val filteredItems = remember(connectors.items, selectedFilter, trimmedQuery) {
        val byCategory = when (selectedFilter) {
            "all" -> connectors.items
            "connected" -> connectors.items.filter { it.connected }
            else -> connectors.items.filter { item ->
                connectorCategories(item.definition).any { it.equals(selectedFilter, ignoreCase = true) }
            }
        }
        val bySearch = if (trimmedQuery.isEmpty()) {
            byCategory
        } else {
            byCategory.filter { item ->
                val def = item.definition
                val cats = connectorCategories(def)
                def.name.contains(trimmedQuery, ignoreCase = true) ||
                    def.description.contains(trimmedQuery, ignoreCase = true) ||
                    def.slug.contains(trimmedQuery, ignoreCase = true) ||
                    cats.any {
                        it.contains(trimmedQuery, ignoreCase = true) ||
                            formatCategoryLabel(it).contains(trimmedQuery, ignoreCase = true)
                    }
            }
        }
        if (selectedFilter == "all") {
            bySearch.sortedWith(
                compareByDescending<ConnectorItemUi> { it.connected }
                    .thenBy { it.definition.name.lowercase(Locale.ROOT) }
            )
        } else {
            bySearch.sortedBy { it.definition.name.lowercase(Locale.ROOT) }
        }
    }

    val gridCells = if (adaptive.isMediumOrWider) {
        GridCells.Adaptive(minSize = 310.dp)
    } else {
        GridCells.Fixed(1)
    }
    val successColor = OrchTheme.colors.success
    val pendingDisconnect = remember(connectors.items, pendingDisconnectSlug) {
        pendingDisconnectSlug?.let { slug -> connectors.items.firstOrNull { it.definition.slug == slug } }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .obsidianAmbientBackdrop(intensity = 0.72f)
            .imePadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant)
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
                OrchHeaderIconButton(
                    onClick = onBack,
                    icon = Codicons.ArrowLeft,
                    contentDescription = "Back to chat",
                    autoMirror = true,
                    modifier = Modifier.testTag("connectors_back_button")
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Connectors",
                        style = MaterialTheme.typography.titleLarge,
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
                        color = if (connectedCount > 0) successColor else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (connectors.loading) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(OrchDimens.TouchTarget)
                            .semantics { contentDescription = "Loading connectors" }
                    ) {
                        OrchShimmerBlock(
                            modifier = Modifier.size(20.dp),
                            shape = CircleShape
                        )
                    }
                } else {
                    OrchHeaderIconButton(
                        onClick = onRefresh,
                        icon = Codicons.Refresh,
                        contentDescription = "Refresh connectors",
                        modifier = Modifier.testTag("connectors_refresh_button")
                    )
                }
            }

            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 12.dp)
            ) {
                OrchSearchBar(
                    query = searchQuery,
                    onQueryChange = { searchQuery = it },
                    placeholder = "Search apps, tools, categories…",
                    inputTestTag = "connectors_search_input",
                    modifier = Modifier.padding(horizontal = adaptive.horizontalMargin)
                )

                if (connectors.items.isNotEmpty()) {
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
                                accentDotColor = successColor,
                                onClick = { selectedFilter = "connected" }
                            )
                        }
                        categoryFilters.forEach { category ->
                            CategoryFilterPill(
                                label = category.label,
                                count = category.count,
                                selected = selectedFilter == category.id,
                                onClick = { selectedFilter = category.id }
                            )
                        }
                    }
                }
            }

            OrchDivider()
        }

        LazyVerticalGrid(
            columns = gridCells,
            contentPadding = PaddingValues(
                start = adaptive.horizontalMargin,
                end = adaptive.horizontalMargin,
                top = 14.dp,
                bottom = navBottom + 24.dp
            ),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            val activeError = disconnectError ?: connectors.error
            activeError?.let { err ->
                item(key = "error", span = { GridItemSpan(maxLineSpan) }) {
                    OrchBanner(
                        text = err,
                        isError = true,
                        actionLabel = if (disconnectError != null) "Dismiss" else "Retry",
                        onAction = {
                            if (disconnectError != null) {
                                disconnectError = null
                            } else {
                                onRefresh()
                            }
                        }
                    )
                }
            }

            if (connectors.loading && connectors.items.isEmpty()) {
                items(6, key = { "skeleton_$it" }) {
                    ConnectorSkeletonCard()
                }
            } else if (filteredItems.isEmpty() && !(connectors.items.isEmpty() && connectors.error != null)) {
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
                                .size(OrchDimens.TouchTarget)
                                .clip(MaterialTheme.shapes.medium)
                                .background(MaterialTheme.colorScheme.surfaceVariant)
                                .border(OrchGlass.CardBorder, MaterialTheme.shapes.medium)
                        ) {
                            Codicon(
                                glyph = Codicons.Extensions,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                size = 22.dp
                            )
                        }
                        Text(
                            text = when {
                                trimmedQuery.isNotEmpty() -> "No connectors matching \"$trimmedQuery\""
                                selectedFilter == "connected" -> "No connected apps yet"
                                selectedFilter != "all" -> "No connectors in this category"
                                else -> "No connectors available"
                            },
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            textAlign = TextAlign.Center
                        )
                        Text(
                            text = if (trimmedQuery.isNotEmpty() || selectedFilter != "all") {
                                "Try a different search or category filter."
                            } else {
                                "Connected apps are automatically available across all your conversations."
                            },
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
                items(filteredItems, key = { it.definition.slug }) { item ->
                    ConnectorCard(
                        item = item,
                        multiColumn = adaptive.isMediumOrWider,
                        onConnect = { onConnect(item.definition.slug) },
                        onRequestDisconnect = { pendingDisconnectSlug = item.definition.slug },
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

    pendingDisconnect?.let { item ->
        val def = item.definition
        OrchAlertDialog(
            title = "Disconnect ${def.name}?",
            onDismiss = { pendingDisconnectSlug = null },
            confirmLabel = "Disconnect",
            confirmColor = MaterialTheme.colorScheme.error,
            onConfirm = {
                val accountId = item.accountId
                pendingDisconnectSlug = null
                if (accountId != null) {
                    disconnectError = null
                    onDisconnect(def.slug, accountId)
                } else {
                    disconnectError = "Could not disconnect ${def.name}: missing account ID."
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
private fun CategoryFilterPill(
    label: String,
    count: Int,
    selected: Boolean,
    accentDotColor: Color? = null,
    onClick: () -> Unit
) {
    OrchActionChip(
        label = label,
        selected = selected,
        onClick = onClick,
        labelStyle = MaterialTheme.typography.labelMedium,
        leading = accentDotColor?.let { dotColor ->
            {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(dotColor)
                )
            }
        },
        trailing = { contentColor ->
            Text(
                text = "$count",
                style = MaterialTheme.typography.labelSmall,
                color = contentColor.copy(alpha = if (selected) 0.80f else 0.60f),
                maxLines = 1
            )
        }
    )
}

@Composable
private fun ConnectorCard(
    item: ConnectorItemUi,
    multiColumn: Boolean,
    onConnect: () -> Unit,
    onRequestDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val def = item.definition
    val haptics = LocalHapticFeedback.current
    val cardShape = MaterialTheme.shapes.large
    val successColor = OrchTheme.colors.success

    Surface(
        shape = cardShape,
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = if (item.connected) OrchGlass.ConnectedBorder else OrchGlass.CardBorder,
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
                        .clip(MaterialTheme.shapes.medium)
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                        .border(OrchGlass.CardBorder, MaterialTheme.shapes.medium)
                ) {
                    ConnectorLogo(iconUrl = def.logo)
                }

                val categoryLabel = remember(def.categories) {
                    formatCategoryLabel(connectorCategories(def).first())
                }
                Column(
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Text(
                        text = def.name,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = categoryLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            Spacer(Modifier.height(11.dp))

            Text(
                text = def.description.ifBlank { "Connect ${def.name} to use its tools inside your chats." },
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                minLines = if (multiColumn) 2 else 1,
                overflow = TextOverflow.Ellipsis
            )

            Spacer(Modifier.height(14.dp))

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth()
            ) {
                if (item.connected) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(successColor)
                        )
                        Text(
                            text = "Connected",
                            style = MaterialTheme.typography.labelMedium,
                            color = successColor,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                } else {
                    Spacer(Modifier.weight(1f))
                }
                Spacer(Modifier.width(12.dp))
                ConnectorActionButton(
                    connected = item.connected,
                    busy = item.busy,
                    testTag = if (item.connected) "connector_disconnect_${def.slug}" else "connector_connect_${def.slug}",
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                        if (item.connected) onRequestDisconnect() else onConnect()
                    }
                )
            }
        }
    }
}

@Composable
private fun ConnectorActionButton(
    connected: Boolean,
    busy: Boolean,
    testTag: String,
    onClick: () -> Unit
) {
    val containerColor = if (connected) {
        MaterialTheme.colorScheme.error.copy(alpha = 0.12f)
    } else {
        MaterialTheme.colorScheme.primary
    }
    val contentColor = if (connected) {
        MaterialTheme.colorScheme.error
    } else {
        MaterialTheme.colorScheme.onPrimary
    }
    val border = if (connected) {
        BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.28f))
    } else {
        null
    }

    Surface(
        onClick = onClick,
        enabled = !busy,
        shape = CircleShape,
        color = containerColor,
        contentColor = contentColor,
        border = border,
        modifier = Modifier
            .heightIn(min = OrchDimens.CompactButtonHeight)
            .minimumInteractiveComponentSize()
            .testTag(testTag)
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp)
        ) {
            if (busy) {
                OrchShimmerText(
                    text = if (connected) "Disconnecting…" else "Connecting…",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    baseColor = contentColor.copy(alpha = 0.55f),
                    highlightColor = contentColor
                )
            } else {
                Text(
                    text = if (connected) "Disconnect" else "Connect",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = contentColor
                )
            }
        }
    }
}

@Composable
private fun ConnectorSkeletonCard() {
    Surface(
        shape = MaterialTheme.shapes.large,
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = OrchGlass.CardBorder,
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
                    shape = MaterialTheme.shapes.medium,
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
                    modifier = Modifier.size(width = 88.dp, height = OrchDimens.CompactButtonHeight)
                )
            }
        }
    }
}

@Composable
private fun ConnectorLogo(iconUrl: String?) {
    val url = iconUrl?.trim()?.takeIf { it.isNotEmpty() }
    var failed by remember(url) { mutableStateOf(false) }
    if (url != null && !failed) {
        AsyncImage(
            model = url,
            contentDescription = null,
            contentScale = ContentScale.Fit,
            onState = { state ->
                if (state is AsyncImagePainter.State.Error) failed = true
            },
            modifier = Modifier.size(25.dp)
        )
    } else {
        Codicon(
            glyph = Codicons.Extensions,
            contentDescription = null,
            tint = OrchTheme.colors.glassHighlight.copy(alpha = 0.78f),
            size = 22.dp
        )
    }
}
