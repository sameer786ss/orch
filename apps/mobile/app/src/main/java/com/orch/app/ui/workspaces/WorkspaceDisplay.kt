package com.orch.app.ui.workspaces

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.orch.app.R
import com.orch.app.data.clientConstants
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.isScratchWorkspace
import uniffi.orch_protocol.RunStatus
import uniffi.orch_protocol.ThreadSummaryDto
import uniffi.orch_protocol.WorkspaceRefDto
import java.util.Locale

@Immutable
data class WorkspaceEntry(
    val uri: String,
    val label: String,
    val repoUrl: String?,
    val isDefault: Boolean
) {
    val key: String
        get() = normalizeWorkspaceUri(uri)
}

@Immutable
data class WorkspaceActivity(
    val runs: Int = 0,
    val waiting: Int = 0,
    val running: Int = 0
)

val DefaultWorkspaceKey: String = normalizeWorkspaceUri(clientConstants.cloudDefaultWorkspace)

fun workspaceEntries(workspaces: List<WorkspaceRefDto>): List<WorkspaceEntry> = buildList {
    add(
        WorkspaceEntry(
            uri = clientConstants.cloudDefaultWorkspace,
            label = clientConstants.defaultWorkspaceLabel,
            repoUrl = null,
            isDefault = true
        )
    )
    workspaces
        .filterNot { isScratchWorkspace(it.workspaceUri) }
        .forEach { ref ->
            add(
                WorkspaceEntry(
                    uri = ref.workspaceUri,
                    label = ref.label.ifBlank { ref.workspaceUri },
                    repoUrl = ref.repoUrl?.trim()?.takeIf { it.isNotEmpty() },
                    isDefault = false
                )
            )
        }
}

fun List<WorkspaceEntry>.findEntry(uri: String?): WorkspaceEntry? {
    val key = normalizeWorkspaceUri(uri)
    if (key.isEmpty()) return null
    return firstOrNull { it.key == key }
}

fun sessionWorkspaceKey(session: ThreadSummaryDto, knownKeys: Set<String>): String {
    val key = normalizeWorkspaceUri(session.workspaceUri)
    return if (key.isNotEmpty() && key in knownKeys) key else DefaultWorkspaceKey
}

fun workspaceActivity(sessions: List<ThreadSummaryDto>, entries: List<WorkspaceEntry>): Map<String, WorkspaceActivity> {
    val known = entries.mapTo(HashSet()) { it.key }
    val counts = HashMap<String, WorkspaceActivity>()
    for (session in sessions) {
        val key = sessionWorkspaceKey(session, known)
        val current = counts[key] ?: WorkspaceActivity()
        counts[key] = current.copy(
            runs = current.runs + 1,
            waiting = current.waiting + if (session.activeRunStatus == RunStatus.WAITING_INTERACTION) 1 else 0,
            running = current.running + if (session.activeRunStatus == RunStatus.RUNNING) 1 else 0
        )
    }
    return counts
}

fun sessionsInWorkspace(sessions: List<ThreadSummaryDto>, entries: List<WorkspaceEntry>, workspaceKey: String): List<ThreadSummaryDto> {
    val known = entries.mapTo(HashSet()) { it.key }
    return sessions.filter { sessionWorkspaceKey(it, known) == workspaceKey }
}

fun repoShortName(url: String?): String? {
    val clean = url?.trim()?.removeSuffix("/")?.removeSuffix(".git")?.takeIf { it.isNotEmpty() } ?: return null
    val uri = runCatching { clean.toUri() }.getOrNull() ?: return clean
    val segments = uri.pathSegments.orEmpty().filter { it.isNotBlank() }
    return when {
        segments.size >= 2 -> "${segments[0]}/${segments[1]}"
        segments.size == 1 -> segments[0]
        else -> uri.host ?: clean
    }
}

fun repoNameFromUrl(url: String?): String? =
    repoShortName(url)?.substringAfterLast('/')?.takeIf { it.isNotBlank() }

fun isGitHubRepo(url: String?): Boolean {
    val host = url?.let { runCatching { it.trim().toUri().host }.getOrNull() }?.lowercase(Locale.ROOT) ?: return false
    return host == "github.com" || host.endsWith(".github.com")
}

fun workspaceSubtitle(entry: WorkspaceEntry): String = when {
    entry.isDefault -> "Cloud workspace"
    entry.repoUrl != null -> repoShortName(entry.repoUrl) ?: entry.repoUrl
    else -> "No repository"
}

fun activitySummary(activity: WorkspaceActivity?): String {
    val runs = activity?.runs ?: 0
    return if (runs == 1) "1 thread" else "$runs threads"
}

fun workspaceSummarySubtitle(entry: WorkspaceEntry, activity: WorkspaceActivity?): String =
    "${workspaceSubtitle(entry)} · ${activitySummary(activity)}"

@Composable
fun WorkspaceGlyph(
    entry: WorkspaceEntry?,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalContentColor.current
) {
    when {
        entry == null -> Symbol(Symbols.Stacks, contentDescription = null, size = size, tint = tint, modifier = modifier)
        entry.isDefault -> Symbol(Symbols.Cloud, contentDescription = null, size = size, tint = tint, modifier = modifier)
        isGitHubRepo(entry.repoUrl) -> Icon(
            painter = painterResource(R.drawable.ic_github),
            contentDescription = null,
            tint = tint,
            modifier = modifier.size(size * 0.9f)
        )
        else -> Symbol(Symbols.DeployedCode, contentDescription = null, size = size, tint = tint, modifier = modifier)
    }
}

@Composable
fun DeleteWorkspaceConfirmSheet(
    label: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchConfirmSheet(
        title = "Delete $label?",
        body = "Deletes the cloud sandbox, its threads and its workspace policies. This can't be undone.",
        confirmLabel = "Delete workspace",
        onConfirm = onConfirm,
        onDismiss = onDismiss
    )
}
