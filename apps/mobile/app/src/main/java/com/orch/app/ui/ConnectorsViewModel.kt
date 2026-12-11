package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.runCatchingSuspend
import com.orch.app.data.toApiError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import com.orch.app.protocol.ConnectorAccountDto
import com.orch.app.protocol.ConnectorCatalogEntry

data class ConnectorItemUi(
    val definition: ConnectorCatalogEntry,
    val accountId: String? = null,
    val connected: Boolean = false,
    val busy: Boolean = false
)

data class ConnectorsUi(
    val items: List<ConnectorItemUi> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null
)

class ConnectorsViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val reportError: (Throwable) -> Unit
) {
    private val _connectors = MutableStateFlow(ConnectorsUi())
    val connectors: StateFlow<ConnectorsUi> = _connectors.asStateFlow()

    private var connectorsJob: Job? = null
    private var lastLoadedAccounts: List<ConnectorAccountDto> = emptyList()
    private var connectorDefinitions: List<ConnectorCatalogEntry> = emptyList()

    fun loadConnectors() {
        if (connectorsJob?.isActive == true) return
        _connectors.update { it.copy(loading = true, error = null) }
        connectorsJob = scope.launch {
            val catalogDeferred = async { runCatchingSuspend { core.connectorCatalog() } }
            val accountsDeferred = async { runCatchingSuspend { core.connectorAccounts() } }
            val definitions = catalogDeferred.await().getOrElse { error ->
                _connectors.update { state -> state.copy(loading = false, error = error.toApiError().message) }
                return@launch
            }
            connectorDefinitions = definitions
            accountsDeferred.await()
                .onSuccess { accounts ->
                    lastLoadedAccounts = accounts
                    val busyIds = _connectors.value.items
                        .filter { it.busy }
                        .mapTo(HashSet()) { it.definition.id }
                    _connectors.value = ConnectorsUi(
                        items = rebuildConnectors(definitions, accounts, busyIds),
                        loading = false
                    )
                }
                .onFailure { error ->
                    _connectors.update { it.copy(loading = false, error = error.toApiError().message) }
                }
        }
    }

    fun connectConnector(id: String, onOpenUrl: (String) -> Unit) {
        val current = _connectors.value.items.firstOrNull { it.definition.id == id } ?: return
        if (current.busy) return
        setConnectorBusy(id, true)
        scope.launch {
            runCatchingSuspend { core.connectConnector(id) }
                .onSuccess { url ->
                    setConnectorBusy(id, false)
                    onOpenUrl(url)
                }
                .onFailure { error ->
                    setConnectorBusy(id, false)
                    reportError(error)
                }
        }
    }

    fun disconnectConnector(id: String, accountId: String) {
        val current = _connectors.value.items.firstOrNull { it.definition.id == id } ?: return
        if (current.busy) return
        setConnectorBusy(id, true)
        scope.launch {
            runCatchingSuspend { core.disconnectConnector(accountId) }
                .onSuccess {
                    lastLoadedAccounts = lastLoadedAccounts.filterNot {
                        it.id == accountId || it.toolkit.equals(id, ignoreCase = true)
                    }
                    val busyIds = _connectors.value.items
                        .filter { it.busy && it.definition.id != id }
                        .mapTo(HashSet()) { it.definition.id }
                    _connectors.value = ConnectorsUi(
                        items = rebuildConnectors(connectorDefinitions, lastLoadedAccounts, busyIds),
                        loading = false
                    )
                }
                .onFailure { error ->
                    setConnectorBusy(id, false)
                    reportError(error)
                }
        }
    }

    private fun setConnectorBusy(id: String, busy: Boolean) {
        _connectors.update { state ->
            state.copy(items = state.items.map { if (it.definition.id == id) it.copy(busy = busy) else it })
        }
    }

    private fun rebuildConnectors(
        definitions: List<ConnectorCatalogEntry>,
        accounts: List<ConnectorAccountDto>,
        busyIds: Set<String>
    ): List<ConnectorItemUi> {
        val byToolkit = HashMap<String, ConnectorAccountDto>()
        for (acc in accounts) {
            if (acc.status.equals("ACTIVE", ignoreCase = true)) {
                byToolkit.putIfAbsent(acc.toolkit.lowercase(), acc)
            }
        }
        return definitions.map { def ->
            val match = byToolkit[def.id.lowercase()]
            ConnectorItemUi(
                definition = def,
                accountId = match?.id,
                connected = match != null,
                busy = def.id in busyIds
            )
        }
    }
}
