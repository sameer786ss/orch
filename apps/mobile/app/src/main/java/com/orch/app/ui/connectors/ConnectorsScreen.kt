package com.orch.app.ui.connectors

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import com.orch.app.protocol.model.ComposioToolkit
import com.orch.app.ui.ConnectorItemUi
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchChip
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchRow
import com.orch.app.ui.components.OrchRowSubtitle
import com.orch.app.ui.components.OrchRowTitle
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.home.HomeTopBar
import com.orch.app.ui.home.LargeTitle
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import java.util.Locale

private const val FilterAll = "all"
private const val FilterConnected = "connected"
private val CategorySplit = Regex("[-_]+")

private data class CategoryFilter(val id: String, val label: String, val count: Int)

private fun ComposioToolkit.categoryKeys(): List<String> =
    categories.orEmpty()
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .ifEmpty { listOf("Other") }

private fun categoryLabel(raw: String): String =
    CategorySplit.split(raw.trim())
        .filter { it.isNotEmpty() }
        .joinToString(" ") { part -> part.replaceFirstChar { it.titlecase(Locale.ROOT) } }

private fun categoryFilters(items: List<ConnectorItemUi>): List<CategoryFilter> {
    val counts = linkedMapOf<String, Pair<String, Int>>()
    for (item in items) {
        for (raw in item.definition.categoryKeys().distinctBy { it.lowercase(Locale.ROOT) }) {
            val key = raw.lowercase(Locale.ROOT)
            val existing = counts[key]
            counts[key] = (existing?.first ?: categoryLabel(raw)) to ((existing?.second ?: 0) + 1)
        }
    }
    return counts.entries
        .sortedWith(compareByDescending<Map.Entry<String, Pair<String, Int>>> { it.value.second }.thenBy { it.value.first })
        .map { CategoryFilter(id = it.key, label = it.value.first, count = it.value.second) }
}

private fun ConnectorItemUi.matches(query: String): Boolean {
    if (query.isEmpty()) return true
    val def = definition
    return def.name.contains(query, ignoreCase = true) ||
        def.description.contains(query, ignoreCase = true) ||
        def.slug.contains(query, ignoreCase = true) ||
        def.categoryKeys().any { categoryLabel(it).contains(query, ignoreCase = true) }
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
    val searchState = rememberTextFieldState()
    val query = searchState.text.toString().trim()
    var filter by rememberSaveable { mutableStateOf(FilterAll) }
    var pendingDisconnect by rememberSaveable { mutableStateOf<String?>(null) }
    val items = connectors.items
    val connectedCount = remember(items) { items.count { it.connected } }
    val filters = remember(items) { categoryFilters(items) }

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
        items
            .filter { item ->
                when (filter) {
                    FilterAll -> true
                    FilterConnected -> item.connected
                    else -> item.definition.categoryKeys().any { it.equals(filter, ignoreCase = true) }
                }
            }
            .filter { it.matches(query) }
            .sortedBy { it.definition.name.lowercase(Locale.ROOT) }
    }
    val connected = remember(visible) { visible.filter { it.connected } }
    val available = remember(visible) { visible.filterNot { it.connected } }
    val pendingItem = remember(items, pendingDisconnect) { items.firstOrNull { it.definition.slug == pendingDisconnect } }

    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight
    val subtitle = when {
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

    @Composable
    fun FilterStrip() {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 10.dp)
        ) {
            OrchChip(
                label = "All",
                count = items.size,
                selected = filter == FilterAll,
                onClick = { filter = FilterAll }
            )
            if (connectedCount > 0) {
                OrchChip(
                    label = "Connected",
                    count = connectedCount,
                    selected = filter == FilterConnected,
                    leading = { OrchStatusDot(color = colors.success) },
                    onClick = { filter = FilterConnected }
                )
            }
            filters.forEach { category ->
                OrchChip(
                    label = category.label,
                    count = category.count,
                    selected = filter == category.id,
                    onClick = { filter = category.id }
                )
            }
        }
    }

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxSize()
    ) {
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            when {
                items.isEmpty() && connectors.loading -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topBarInset)
                ) {
                    LargeTitle(title = "Connectors", subtitle = subtitle, modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth))
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.weight(1f).fillMaxWidth()) {
                        OrchLoader(size = 44.dp, color = colors.accent)
                    }
                }
                items.isEmpty() && connectors.error != null -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topBarInset)
                ) {
                    LargeTitle(title = "Connectors", subtitle = subtitle, modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth))
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.weight(1f).fillMaxWidth()) {
                        OrchEmptyState(
                            title = "Couldn't load connectors",
                            body = connectors.error,
                            glyph = Symbols.Warning,
                            isError = true,
                            actionLabel = "Try again",
                            onAction = onRefresh
                        )
                    }
                }
                visible.isEmpty() -> Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(top = topBarInset)
                ) {
                    LargeTitle(title = "Connectors", subtitle = subtitle, modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth))
                    if (items.isNotEmpty()) FilterStrip()
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.weight(1f).fillMaxWidth()) {
                        OrchEmptyState(
                            title = when {
                                query.isNotEmpty() -> "No apps match \"$query\""
                                filter == FilterConnected -> "Nothing connected yet"
                                filter != FilterAll -> "No apps in this category"
                                else -> "No connectors available"
                            },
                            body = "Connected apps are available to every run.",
                            glyph = Symbols.Extension,
                            actionLabel = if (query.isNotEmpty() || filter != FilterAll) "Show all" else null,
                            onAction = {
                                searchState.clearText()
                                filter = FilterAll
                            }
                        )
                    }
                }
                else -> LazyColumn(
                    contentPadding = PaddingValues(top = topBarInset, bottom = 12.dp),
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .fillMaxSize()
                ) {
                    item(key = "title") {
                        LargeTitle(title = "Connectors", subtitle = subtitle)
                    }
                    if (items.isNotEmpty()) {
                        item(key = "filters") {
                            FilterStrip()
                        }
                    }
                    connectors.error?.let { message ->
                        item(key = "error") {
                            OrchNotice(
                                text = message,
                                actionLabel = "Retry",
                                onAction = onRefresh,
                                modifier = Modifier.padding(horizontal = 22.dp, vertical = 4.dp)
                            )
                        }
                    }
                    if (connected.isNotEmpty()) {
                        item(key = "connected-label") {
                            OrchSectionLabel(text = "Connected", modifier = Modifier.animateItem())
                        }
                        items(connected, key = { it.definition.slug }) { item ->
                            ConnectorRow(
                                item = item,
                                onConnect = { onConnect(item.definition.slug) },
                                onRequestDisconnect = { pendingDisconnect = item.definition.slug },
                                modifier = Modifier.animateItem()
                            )
                        }
                    }
                    if (available.isNotEmpty()) {
                        item(key = "available-label") {
                            OrchSectionLabel(text = "Available", modifier = Modifier.animateItem())
                        }
                        items(available, key = { it.definition.slug }) { item ->
                            ConnectorRow(
                                item = item,
                                onConnect = { onConnect(item.definition.slug) },
                                onRequestDisconnect = { pendingDisconnect = item.definition.slug },
                                modifier = Modifier.animateItem()
                            )
                        }
                    }
                }
            }
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                actions = {
                    if (connectors.loading) {
                        Box(contentAlignment = Alignment.Center, modifier = Modifier.size(44.dp)) {
                            OrchLoader(size = 20.dp)
                        }
                    } else {
                        OrchIconButton(glyph = Symbols.Refresh, contentDescription = "Refresh connectors", onClick = onRefresh)
                    }
                },
                modifier = Modifier.align(Alignment.TopCenter)
            )
            if (snackbarHostState != null) {
                OrchSnackbarHost(hostState = snackbarHostState, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
        OrchSearchField(
            state = searchState,
            placeholder = if (items.isEmpty()) "Search apps" else "Search ${items.size} apps",
            height = 56.dp,
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
                .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp)
        )
    }

    pendingItem?.let { item ->
        val name = item.definition.name
        OrchConfirmSheet(
            title = "Disconnect $name?",
            body = "Runs can't use $name tools until you connect it again.",
            confirmLabel = "Disconnect",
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
private fun ConnectorRow(
    item: ConnectorItemUi,
    onConnect: () -> Unit,
    onRequestDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    val haptics = LocalHapticFeedback.current
    val def = item.definition
    val canDisconnect = item.connected && item.accountId != null && !item.busy
    OrchRow(
        onClick = if (canDisconnect) onRequestDisconnect else null,
        modifier = modifier,
        leading = { ConnectorLogo(def) },
        trailing = {
            when {
                item.connected && item.busy -> OrchLoader(size = 18.dp)
                item.connected -> Symbol(
                    glyph = Symbols.CheckCircle,
                    contentDescription = "Connected",
                    size = 22.dp,
                    tint = colors.success,
                    filled = true
                )
                else -> OrchButton(
                    text = if (item.busy) "Opening" else "Connect",
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onConnect()
                    },
                    style = OrchButtonStyle.Tonal,
                    loading = item.busy,
                    height = 38.dp
                )
            }
        }
    ) {
        OrchRowTitle(text = def.name)
        if (def.description.isNotBlank()) {
            OrchRowSubtitle(text = def.description)
        }
    }
}

@Composable
private fun ConnectorLogo(def: ComposioToolkit) {
    val colors = OrchTheme.colors
    val url = def.logo?.trim()?.takeIf { it.isNotEmpty() }
    var failed by remember(url) { mutableStateOf(false) }
    OrchTile(shape = RoundedCornerShape(13.dp)) {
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
                color = colors.textSecondary
            )
        }
    }
}
