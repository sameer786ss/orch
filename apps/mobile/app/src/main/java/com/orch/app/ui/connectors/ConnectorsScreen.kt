package com.orch.app.ui.connectors

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import coil3.compose.AsyncImage
import com.orch.app.ui.ConnectorItemUi
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchCard
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchSuccess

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
    var selectedFilter by rememberSaveable { mutableStateOf("all") }

    val categories = remember(connectors.items) {
        connectors.items
            .mapNotNull { it.definition.category.trim().takeIf(String::isNotEmpty) }
            .distinctBy { it.lowercase() }
    }
    val connectedCount = remember(connectors.items) {
        connectors.items.count { it.connected }
    }
    val filteredItems = remember(connectors.items, selectedFilter) {
        when {
            selectedFilter == "all" -> connectors.items
            selectedFilter == "connected" -> connectors.items.filter { it.connected }
            else -> connectors.items.filter { it.definition.category.equals(selectedFilter, ignoreCase = true) }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .navigationBarsPadding()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .statusBarsPadding()
                .height(OrchDimens.TopBarHeight)
                .padding(horizontal = OrchDimens.TightGap)
        ) {
            IconButton(
                onClick = onBack,
                modifier = Modifier.testTag("connectors_back_button")
            ) {
                Codicon(
                    resId = Codicons.ArrowLeft,
                    contentDescription = "Back to chat",
                    tint = MaterialTheme.colorScheme.onSurface
                )
            }
            Text(
                text = "Connectors",
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(horizontal = 4.dp)
            )
            if (connectors.loading) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier.size(OrchDimens.TouchTarget)
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.primary
                    )
                }
            } else {
                IconButton(
                    onClick = onRefresh,
                    modifier = Modifier.testTag("connectors_refresh_button")
                ) {
                    Codicon(
                        resId = Codicons.Refresh,
                        contentDescription = "Refresh connectors",
                        tint = MaterialTheme.colorScheme.onSurface
                    )
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)

        val gridCells = if (adaptive.isMediumOrWider) {
            GridCells.Adaptive(minSize = 300.dp)
        } else {
            GridCells.Fixed(1)
        }

        LazyVerticalGrid(
            columns = gridCells,
            contentPadding = PaddingValues(adaptive.horizontalMargin),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            item(key = "header", span = { GridItemSpan(maxLineSpan) }) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = if (connectedCount > 0) "$connectedCount connected" else "Connect external apps",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "Connected accounts are available automatically in every conversation, and the agent can prompt you to connect new apps anytime.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    if (categories.size > 1 || connectedCount > 0) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                        ) {
                            OrchActionChip(
                                label = "All (${connectors.items.size})",
                                selected = selectedFilter == "all",
                                onClick = { selectedFilter = "all" }
                            )
                            if (connectedCount > 0) {
                                OrchActionChip(
                                    label = "Connected ($connectedCount)",
                                    selected = selectedFilter == "connected",
                                    onClick = { selectedFilter = "connected" }
                                )
                            }
                            categories.forEach { cat ->
                                OrchActionChip(
                                    label = formatConnectorCategory(cat),
                                    selected = selectedFilter.equals(cat, ignoreCase = true),
                                    onClick = { selectedFilter = cat }
                                )
                            }
                        }
                    }
                }
            }

            connectors.error?.let { err ->
                item(key = "error", span = { GridItemSpan(maxLineSpan) }) {
                    OrchBanner(text = err, isError = true)
                }
            }

            items(filteredItems, key = { it.definition.id }) { item ->
                ConnectorCard(
                    item = item,
                    onConnect = { onConnect(item.definition.id) },
                    onDisconnect = {
                        val accountId = item.accountId ?: return@ConnectorCard
                        onDisconnect(item.definition.id, accountId)
                    }
                )
            }
        }
    }
}

@Composable
private fun ConnectorCard(
    item: ConnectorItemUi,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit
) {
    val def = item.definition
    OrchCard {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            OrchIconBadge(
                size = 44.dp,
                containerColor = MaterialTheme.colorScheme.surfaceContainerHigh
            ) {
                ConnectorLogo(iconUrl = def.iconUrl)
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.weight(1f)
            ) {
                Text(
                    text = def.name,
                    style = MaterialTheme.typography.titleMedium,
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
                            Surface(
                                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                                shape = MaterialTheme.shapes.extraSmall,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline)
                            ) {
                                Text(
                                    text = formatConnectorCategory(def.category),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                                )
                            }
                        }
                        if (def.toolCount > 0u) {
                            Text(
                                text = "${def.toolCount} ${if (def.toolCount == 1u) "tool" else "tools"}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
            if (item.busy) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.primary
                )
            } else if (item.connected) {
                Surface(
                    color = OrchSuccess.copy(alpha = 0.16f),
                    shape = MaterialTheme.shapes.extraSmall
                ) {
                    Text(
                        text = "Connected",
                        style = MaterialTheme.typography.labelMedium,
                        color = OrchSuccess,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
                    )
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        Text(
            text = def.description,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )

        Spacer(Modifier.height(12.dp))

        if (item.connected) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.End,
                modifier = Modifier.fillMaxWidth()
            ) {
                TextButton(
                    onClick = onDisconnect,
                    enabled = !item.busy,
                    modifier = Modifier.testTag("connector_disconnect_${def.id}")
                ) {
                    Text(
                        text = "Disconnect",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.error
                    )
                }
            }
        } else {
            OrchPrimaryButton(
                text = "Connect",
                onClick = onConnect,
                enabled = !item.busy,
                loading = item.busy,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("connector_connect_${def.id}")
            )
        }
    }
}

@Composable
private fun ConnectorLogo(iconUrl: String?) {
    val url = iconUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return
    AsyncImage(
        model = url,
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = Modifier.size(24.dp)
    )
}
