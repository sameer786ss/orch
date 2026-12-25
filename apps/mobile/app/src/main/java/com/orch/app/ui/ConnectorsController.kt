package com.orch.app.ui

import androidx.compose.runtime.Immutable
import com.orch.app.data.CoreBridge
import io.sentry.Sentry
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.model.ComposioConnectRequest
import com.orch.app.protocol.model.ComposioToolkit
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

@Immutable
data class ConnectorItemUi(
    val definition: ComposioToolkit,
    val accountId: String? = definition.connectionId,
    val connected: Boolean = definition.connected,
    val busy: Boolean = false
)

@Immutable
data class ConnectorsUi(
    val items: List<ConnectorItemUi> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null
)

class ConnectorsController(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val reportError: (Throwable) -> Unit
) {
    val connectors: StateFlow<ConnectorsUi> field = MutableStateFlow(ConnectorsUi())

    private var connectorsJob: Job? = null
    private val disconnectedDuringLoad = HashSet<String>()
    @Volatile
    private var loadingActive = false

    fun loadConnectors(force: Boolean = false) {
        if (!force && connectorsJob?.isActive == true) return
        if (force) {
            connectorsJob?.cancel()
        }
        disconnectedDuringLoad.clear()
        loadingActive = true
        connectors.update { it.copy(loading = true, error = null) }
        connectorsJob = scope.launch {
            runCatchingSuspend {
                withContext(Dispatchers.Default) {
                    core.api.composioToolkits().toolkits.sortedBy { it.name.lowercase(Locale.ROOT) }
                }
            }
                .onSuccess { toolkits ->
                    loadingActive = false
                    val busySlugs = connectors.value.items
                        .filter { it.busy }
                        .mapTo(HashSet()) { it.definition.slug }
                    val disconnected = HashSet(disconnectedDuringLoad)
                    disconnectedDuringLoad.clear()
                    connectors.value = ConnectorsUi(
                        items = toolkits.map { toolkit ->
                            val wasDisconnected = toolkit.slug in disconnected
                            val effective = if (wasDisconnected) {
                                toolkit.copy(connected = false, connectionId = null)
                            } else {
                                toolkit
                            }
                            ConnectorItemUi(
                                definition = effective,
                                accountId = effective.connectionId,
                                connected = effective.connected,
                                busy = toolkit.slug in busySlugs
                            )
                        },
                        loading = false
                    )
                }
                .onFailure { error ->
                    loadingActive = false
                    disconnectedDuringLoad.clear()
                    Sentry.captureException(error) { scope ->
                        scope.setTag("orch.area", "connectors")
                        scope.setTag("orch.action", "load")
                    }
                    connectors.update { it.copy(loading = false, error = error.toApiError().message) }
                }
        }
    }

    fun connectConnector(slug: String, onOpenUrl: (String) -> Unit) {
        val current = connectors.value.items.firstOrNull { it.definition.slug == slug } ?: return
        if (current.busy) return
        setConnectorBusy(slug, true)
        scope.launch {
            runCatchingSuspend {
                core.api.composioConnect(
                    ComposioConnectRequest(
                        toolkit = slug,
                        callbackUrl = "${OrchNetwork.webAppBaseUrl}/oauth/composio"
                    )
                ).redirectUrl
            }
                .onSuccess { url ->
                    setConnectorBusy(slug, false)
                    if (!url.isNullOrBlank()) {
                        onOpenUrl(url)
                    } else {
                        loadConnectors(force = true)
                    }
                }
                .onFailure { error ->
                    setConnectorBusy(slug, false)
                    reportError(error)
                }
        }
    }

    fun disconnectConnector(slug: String, accountId: String) {
        val current = connectors.value.items.firstOrNull { it.definition.slug == slug } ?: return
        if (current.busy) return
        setConnectorBusy(slug, true)
        scope.launch {
            runCatchingSuspend { core.api.composioDisconnect(accountId) }
                .onSuccess {
                    if (loadingActive) {
                        disconnectedDuringLoad.add(slug)
                    }
                    connectors.update { state ->
                        state.copy(
                            items = state.items.map { item ->
                                if (item.definition.slug == slug) {
                                    item.copy(
                                        definition = item.definition.copy(connected = false, connectionId = null),
                                        accountId = null,
                                        connected = false,
                                        busy = false
                                    )
                                } else {
                                    item
                                }
                            }
                        )
                    }
                }
                .onFailure { error ->
                    setConnectorBusy(slug, false)
                    reportError(error)
                }
        }
    }

    private fun setConnectorBusy(slug: String, busy: Boolean) {
        connectors.update { state ->
            state.copy(items = state.items.map { if (it.definition.slug == slug) it.copy(busy = busy) else it })
        }
    }

    fun shutdown() {
        loadingActive = false
        connectorsJob?.cancel()
    }
}
