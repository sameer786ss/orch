package com.orch.app.ui.connectors

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import com.orch.app.ui.ConnectorItemUi
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchFilterChip
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchScaffold
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.home.HomeTopBar
import com.orch.app.ui.home.LargeTitle
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import uniffi.orch_protocol.ComposioToolkitDto
import java.util.Locale

private const val FilterAll = "all"
private const val FilterConnected = "connected"
private val CategorySplit = Regex("[-_]+")

private data class CategoryFilter(val id: String, val label: String, val count: Int)

private fun ComposioToolkitDto.categoryKeys(): List<String> =
    categories
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .ifEmpty { listOf("Other") }

private fun categoryLabel(raw: String): String =
    CategorySplit.split(raw.trim())
        .filter { it.isNotEmpty() }
        .joinToString(" ") { part -> part.replaceFirstChar { it.titlecase(Locale.ROOT) } }

private fun categoryFilters(items: List<ComposioToolkitDto>): List<CategoryFilter> {
    val counts = linkedMapOf<String, Pair<String, Int>>()
    for (item in items) {
        for (raw in item.categoryKeys().distinctBy { it.lowercase(Locale.ROOT) }) {
            val key = raw.lowercase(Locale.ROOT)
            val existing = counts[key]
            counts[key] = (existing?.first ?: categoryLabel(raw)) to ((existing?.second ?: 0) + 1)
        }
    }
    return counts.entries
        .sortedWith(compareByDescending<Map.Entry<String, Pair<String, Int>>> { it.value.second }.thenBy { it.value.first })
        .map { CategoryFilter(id = it.key, label = it.value.first, count = it.value.second) }
}

private fun ConnectorItemUi.matches(query: String, categories: Map<String, String>): Boolean {
    if (query.isEmpty()) return true
    val def = definition
    return def.name.contains(query, ignoreCase = true) ||
        def.description.contains(query, ignoreCase = true) ||
        def.slug.contains(query, ignoreCase = true) ||
        categories.values.any { it.contains(query, ignoreCase = true) }
}

@Composable
fun ConnectorsScreen(
    connectors: ConnectorsUi,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    onRefresh: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnect: (slug: String, accountId: String) -> Unit,
    onAccount: () -> Unit
) {
    val colors = OrchTheme.colors
    val listState = rememberLazyListState()
    val searchState = rememberTextFieldState()
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    var filter by rememberSaveable { mutableStateOf(FilterAll) }
    var pendingDisconnect by rememberSaveable { mutableStateOf<String?>(null) }
    val items = connectors.items
    val connectedCount = remember(items) { items.count { it.connected } }
    val definitions = remember(items) { items.map { it.definition } }
    val filters = remember(definitions) { categoryFilters(definitions) }
    val categories = remember(definitions) {
        definitions.associate { def ->
            def.slug to def.categoryKeys().associateBy({ it.lowercase(Locale.ROOT) }, ::categoryLabel)
        }
    }

    LaunchedEffect(Unit) {
        if (items.isEmpty() && !connectors.loading && connectors.error == null) onRefresh()
    }
    LaunchedEffect(filters, connectedCount) {
        val stale = when (filter) {
            FilterAll -> false
            FilterConnected -> connectedCount == 0
            else -> filters.none { it.id == filter }
        }
        if (stale) filter = FilterAll
    }

    val visible = remember(items, filter, query) {
        items.filter { item ->
            val labels = categories.getValue(item.definition.slug)
            val included = when (filter) {
                FilterAll -> true
                FilterConnected -> item.connected
                else -> filter in labels
            }
            included && item.matches(query, labels)
        }
    }
    val connected = remember(visible) { visible.filter { it.connected } }
    val available = remember(visible) { visible.filterNot { it.connected } }
    val pendingItem = remember(items, pendingDisconnect) { items.firstOrNull { it.definition.slug == pendingDisconnect } }

    val subtitle = remember(items.size, connectedCount, connectors.loading, colors.success) {
        when {
            items.isEmpty() && connectors.loading -> buildAnnotatedString { append("Loading apps…") }
            items.isEmpty() -> null
            else -> buildAnnotatedString {
                if (connectedCount > 0) {
                    withStyle(SpanStyle(color = colors.success)) { append("$connectedCount connected") }
                    append(" · ")
                }
                append("${items.size - connectedCount} available")
            }
        }
    }

    OrchScaffold(
        snackbarHostState = snackbarHostState,
        scrolled = { listState.canScrollBackward },
        topBar = {
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                actions = {
                    if (connectors.loading) {
                        Box(contentAlignment = Alignment.Center, modifier = Modifier.size(44.dp)) {
                            OrchLoader(size = 20.dp)
                        }
                    } else {
                        OrchIconButton(glyph = Symbols.Refresh, contentDescription = "Refresh integrations", onClick = onRefresh)
                    }
                }
            )
        },
        bottomBar = {
            OrchSearchField(
                state = searchState,
                placeholder = if (items.isEmpty()) "Search apps" else "Search ${items.size} apps",
                modifier = Modifier
                    .padding(OrchDimens.DockPadding)
            )
        }
    ) {
        LazyColumn(
            state = listState,
            contentPadding = PaddingValues(bottom = OrchDimens.ListBottom),
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .fillMaxSize()
        ) {
            item(key = "title") {
                LargeTitle(title = stringResource(R.string.connectors), subtitle = subtitle)
            }
            if (items.isNotEmpty()) {
                item(key = "filters") {
                    FilterStrip(
                        totalCount = items.size,
                        connectedCount = connectedCount,
                        filters = filters,
                        selected = filter,
                        onSelect = { filter = it }
                    )
                }
            }
            connectors.error?.takeIf { items.isNotEmpty() }?.let { message ->
                item(key = "error") {
                    OrchNotice(
                        text = message,
                        actionLabel = stringResource(R.string.retry),
                        onAction = onRefresh,
                        modifier = Modifier.padding(horizontal = OrchDimens.RowGutter, vertical = 4.dp)
                    )
                }
            }
            if (visible.isNotEmpty()) {
                if (connected.isNotEmpty()) {
                    item(key = "connected-label") {
                        OrchSectionLabel(text = stringResource(R.string.connected))
                    }
                    items(connected, key = { it.definition.slug }) { item ->
                        ConnectorRow(
                            item = item,
                            onConnect = { onConnect(item.definition.slug) },
                            onRequestDisconnect = { pendingDisconnect = item.definition.slug }
                        )
                    }
                }
                if (available.isNotEmpty()) {
                    item(key = "available-label") {
                        OrchSectionLabel(text = "Available")
                    }
                    items(available, key = { it.definition.slug }) { item ->
                        ConnectorRow(
                            item = item,
                            onConnect = { onConnect(item.definition.slug) },
                            onRequestDisconnect = { pendingDisconnect = item.definition.slug }
                        )
                    }
                }
            } else {
                item(key = "empty-state") {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier.fillParentMaxHeight(0.75f).fillMaxWidth()
                    ) {
                        when {
                            items.isEmpty() && connectors.loading -> OrchCenteredLoader()
                            items.isEmpty() && connectors.error != null -> OrchEmptyState(
                                title = "Couldn't load integrations",
                                body = connectors.error,
                                glyph = Symbols.Warning,
                                isError = true,
                                actionLabel = stringResource(R.string.try_again),
                                onAction = onRefresh
                            )
                            else -> OrchEmptyState(
                                title = when {
                                    query.isNotEmpty() -> "No apps match \"$query\""
                                    filter == FilterConnected -> "Nothing connected yet"
                                    filter != FilterAll -> "No apps in this category"
                                    else -> "No integrations available"
                                },
                                body = "Connected apps are available to every thread.",
                                glyph = Symbols.Extension,
                                actionLabel = if (query.isNotEmpty() || filter != FilterAll) "Show all" else null,
                                onAction = {
                                    searchState.clearText()
                                    filter = FilterAll
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    pendingItem?.let { item ->
        val name = item.definition.name
        OrchConfirmSheet(
            title = "Disconnect $name?",
            body = "Threads can't use $name tools until you connect it again.",
            confirmLabel = stringResource(R.string.disconnect),
            glyph = Symbols.Extension,
            onConfirm = {
                pendingDisconnect = null
                item.accountId?.let { onDisconnect(item.definition.slug, it) }
            },
            onDismiss = { pendingDisconnect = null }
        )
    }
}

@Composable
private fun FilterStrip(
    totalCount: Int,
    connectedCount: Int,
    filters: List<CategoryFilter>,
    selected: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = OrchTheme.colors
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, top = 2.dp, bottom = 10.dp)
    ) {
        OrchFilterChip(
            label = "All",
            count = totalCount,
            selected = selected == FilterAll,
            onClick = { onSelect(FilterAll) }
        )
        if (connectedCount > 0) {
            OrchFilterChip(
                label = stringResource(R.string.connected),
                count = connectedCount,
                selected = selected == FilterConnected,
                leading = { OrchStatusDot(color = colors.success) },
                onClick = { onSelect(FilterConnected) }
            )
        }
        filters.forEach { category ->
            OrchFilterChip(
                label = category.label,
                count = category.count,
                selected = selected == category.id,
                onClick = { onSelect(category.id) }
            )
        }
    }
}

@Composable
private fun ConnectorRow(
    item: ConnectorItemUi,
    onConnect: () -> Unit,
    onRequestDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    val colors = OrchTheme.colors
    val haptics = LocalHapticFeedback.current
    val def = item.definition
    val canDisconnect = item.connected && item.accountId != null && !item.busy
    val connect: () -> Unit = {
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
        onConnect()
    }
    ListItem(
        onClick = if (item.connected) onRequestDisconnect else connect,
        enabled = canDisconnect || (!item.connected && !item.busy),
        supportingContent = if (def.description.isNotBlank()) {
            {
                Text(
                    text = def.description,
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        } else {
            null
        },
        leadingContent = { ConnectorLogo(def) },
        trailingContent = {
            when {
                item.connected && item.busy -> OrchLoader(size = 18.dp)
                item.connected -> Symbol(
                    glyph = Symbols.CheckCircle,
                    contentDescription = stringResource(R.string.connected),
                    size = 22.dp,
                    tint = colors.success,
                    filled = true
                )
                else -> OrchButton(
                    text = if (item.busy) "Opening" else stringResource(R.string.connect),
                    onClick = connect,
                    style = OrchButtonStyle.Tonal,
                    loading = item.busy
                )
            }
        },
        modifier = modifier.padding(horizontal = 6.dp)
    ) {
        Text(
            text = def.name,
            style = OrchTextStyles.RowTitle,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun ConnectorLogo(def: ComposioToolkitDto) {
    val scheme = MaterialTheme.colorScheme
    val url = def.logo?.trim()?.takeIf { it.isNotEmpty() }
    var failed by remember(url) { mutableStateOf(false) }
    OrchTile(shape = MaterialTheme.shapes.medium) {
        if (url != null && !failed) {
            AsyncImage(
                model = url,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                onState = { state -> if (state is AsyncImagePainter.State.Error) failed = true },
                modifier = Modifier.size(24.dp)
            )
        } else {
            Text(
                text = def.name.trim().take(1).uppercase(Locale.ROOT).ifEmpty { "?" },
                style = MaterialTheme.typography.titleMedium,
                color = scheme.onSurfaceVariant
            )
        }
    }
}
