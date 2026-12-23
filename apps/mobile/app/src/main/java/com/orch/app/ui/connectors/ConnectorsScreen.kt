package com.orch.app.ui.connectors

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.graphics.Brush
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
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectorsScreen(
    connectors: ConnectorsUi,
    snackbarHostState: SnackbarHostState? = null,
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
    val searchState = rememberTextFieldState()
    var pendingDisconnectSlug by rememberSaveable { mutableStateOf<String?>(null) }
    var disconnectError by rememberSaveable { mutableStateOf<String?>(null) }

    val bottomInset = WindowInsets.ime.union(WindowInsets.navigationBars).asPaddingValues().calculateBottomPadding()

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
    val trimmedQuery = searchState.text.toString().trim()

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
    val successColor = MaterialTheme.colorScheme.tertiary
    val pendingDisconnect = remember(connectors.items, pendingDisconnectSlug) {
        pendingDisconnectSlug?.let { slug -> connectors.items.firstOrNull { it.definition.slug == slug } }
    }

    Scaffold(
        topBar = {
            Surface(shadowElevation = 6.dp) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    TopAppBar(
                        navigationIcon = {
                            IconButton(
                                onClick = onBack,
                                modifier = Modifier.testTag("connectors_back_button")
                            ) {
                                Codicon(
                                    glyph = Codicons.ArrowLeft,
                                    contentDescription = "Back to chat",
                                    autoMirror = true
                                )
                            }
                        },
                        title = {
                            Column {
                                Text(
                                    text = "Connectors",
                                    style = MaterialTheme.typography.titleLarge,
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
                        },
                        actions = {
                            if (connectors.loading) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(OrchDimens.TouchTarget)
                                        .semantics { contentDescription = "Loading connectors" }
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(18.dp),
                                        strokeWidth = 2.dp
                                    )
                                }
                            } else {
                                IconButton(
                                    onClick = onRefresh,
                                    modifier = Modifier.testTag("connectors_refresh_button")
                                ) {
                                    Codicon(
                                        glyph = Codicons.Refresh,
                                        contentDescription = "Refresh connectors"
                                    )
                                }
                            }
                        }
                    )

                    Column(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 4.dp, bottom = 12.dp)
                    ) {
                        OrchSearchBar(
                            state = searchState,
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
                }
            }
        },
        snackbarHost = {
            if (snackbarHostState != null) {
                SnackbarHost(
                    hostState = snackbarHostState,
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                        .padding(horizontal = OrchDimens.ScreenPadding)
                )
            }
        },
        contentWindowInsets = WindowInsets(0)
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            LazyVerticalGrid(
                columns = gridCells,
                contentPadding = PaddingValues(
                    start = adaptive.horizontalMargin,
                    end = adaptive.horizontalMargin,
                    top = 14.dp,
                    bottom = bottomInset + 24.dp
                ),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxSize()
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
                    item(key = "loading", span = { GridItemSpan(maxLineSpan) }) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 48.dp)
                        ) {
                            CircularProgressIndicator()
                        }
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
                            Surface(
                                shape = MaterialTheme.shapes.medium,
                                color = MaterialTheme.colorScheme.surfaceVariant,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                modifier = Modifier.size(OrchDimens.TouchTarget)
                            ) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier.fillMaxSize()
                                ) {
                                    Codicon(
                                        glyph = Codicons.Extensions,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        size = 22.dp
                                    )
                                }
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
                                        searchState.clearText()
                                        selectedFilter = "all"
                                    }
                                ) {
                                    Text(text = "Reset filters")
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
                            modifier = Modifier.animateItem()
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .height(10.dp)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Black.copy(alpha = 0.85f), Color.Transparent)
                        )
                    )
            )
        }
    }

    pendingDisconnect?.let { item ->
        val def = item.definition
        OrchAlertDialog(
            title = "Disconnect ${def.name}?",
            onDismiss = { pendingDisconnectSlug = null },
            confirmLabel = "Disconnect",
            destructive = true,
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
    FilterChip(
        selected = selected,
        onClick = onClick,
        leadingIcon = accentDotColor?.let { dotColor ->
            {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(dotColor)
                )
            }
        },
        label = {
            Text(
                text = "$label · $count",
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
    val successColor = MaterialTheme.colorScheme.tertiary

    OutlinedCard(
        border = if (item.connected) {
            BorderStroke(1.dp, successColor)
        } else {
            CardDefaults.outlinedCardBorder()
        },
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
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier.size(46.dp)
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.fillMaxSize()
                    ) {
                        ConnectorLogo(iconUrl = def.logo)
                    }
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
    if (connected) {
        OrchSecondaryButton(
            text = if (busy) "Disconnecting…" else "Disconnect",
            onClick = onClick,
            enabled = !busy,
            loading = busy,
            compact = true,
            destructive = true,
            modifier = Modifier.testTag(testTag)
        )
    } else {
        OrchPrimaryButton(
            text = if (busy) "Connecting…" else "Connect",
            onClick = onClick,
            enabled = !busy,
            loading = busy,
            compact = true,
            modifier = Modifier.testTag(testTag)
        )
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
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 22.dp
        )
    }
}
