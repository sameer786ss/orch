package com.orch.app.ui.runs

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.TaskStepStatus
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchMeta
import com.orch.app.ui.components.OrchRunStatusIndicator
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchSwipeToDelete
import com.orch.app.ui.components.formatRelativeTime
import com.orch.app.ui.components.highlightMatches
import com.orch.app.ui.sessionUpdatedMillis
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme

enum class RunGroup(val label: String) {
    NeedsYou("Needs you"),
    Running("Running"),
    Recent("Recent")
}

fun ThreadSummary.runGroup(): RunGroup = when (activeRunStatus) {
    RunStatus.WAITING_INTERACTION -> RunGroup.NeedsYou
    RunStatus.RUNNING -> RunGroup.Running
    else -> RunGroup.Recent
}

fun groupRuns(sessions: List<ThreadSummary>): Map<RunGroup, List<ThreadSummary>> = sessions.groupBy { it.runGroup() }

fun ThreadSummary.displayTitle(): String = title.ifBlank { "New run" }

fun taskProgressLabel(status: ThreadStatus): String {
    val done = status.steps.count { it.status == TaskStepStatus.COMPLETED }
    val active = status.steps.firstOrNull { it.status == TaskStepStatus.IN_PROGRESS }?.title
    return listOfNotNull(active, "$done/${status.steps.size}").joinToString(" · ")
}

private fun runSubtitle(session: ThreadSummary, group: RunGroup, showWorkspace: Boolean): String? {
    val workspace = session.workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }.takeIf { showWorkspace }
    val status = session.taskStatus?.takeIf { it.steps.isNotEmpty() }
    return when (group) {
        RunGroup.NeedsYou -> listOfNotNull("Waiting for you", workspace).joinToString(" · ")
        RunGroup.Running -> listOfNotNull(workspace, status?.let(::taskProgressLabel) ?: "Working").joinToString(" · ")
        RunGroup.Recent -> workspace ?: status?.let { if (it.steps.size == 1) "1 step" else "${it.steps.size} steps" }
    }
}

@Composable
fun RunRow(
    session: ThreadSummary,
    nowMillis: Long,
    showWorkspace: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    query: String = ""
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val group = session.runGroup()
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val time = if (updatedMs > 0L) formatRelativeTime(updatedMs, nowMillis) else null
    val subtitle = runSubtitle(session, group, showWorkspace)
    val highlight = SpanStyle(color = colors.accentInk, fontWeight = FontWeight.SemiBold)
    val title = remember(session.title, query, highlight) { highlightMatches(session.displayTitle(), query.trim(), highlight) }
    ListItem(
        headlineContent = {
            Text(
                text = title,
                style = OrchTextStyles.RowTitle,
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        supportingContent = if (subtitle != null) {
            {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (group == RunGroup.NeedsYou) colors.accentInk else scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        } else {
            null
        },
        trailingContent = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (time != null) OrchMeta(text = time)
                OrchRunStatusIndicator(
                    waiting = group == RunGroup.NeedsYou,
                    running = group == RunGroup.Running
                )
            }
        },
        colors = ListItemDefaults.colors(containerColor = scheme.background),
        modifier = modifier
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 6.dp)
    )
}

fun LazyListScope.runSections(
    groups: Map<RunGroup, List<ThreadSummary>>,
    nowMillis: Long,
    showWorkspace: Boolean,
    onOpen: (String) -> Unit,
    onRequestDelete: (ThreadSummary) -> Unit
) {
    RunGroup.entries.forEach { group ->
        val runs = groups[group].orEmpty()
        if (runs.isEmpty()) return@forEach
        item(key = "section:${group.name}", contentType = "section") {
            OrchSectionLabel(
                text = group.label,
                count = if (group == RunGroup.NeedsYou) runs.size else null
            )
        }
        items(runs, key = { "run:${it.id}" }, contentType = { "run" }) { session ->
            OrchSwipeToDelete(
                onRequestDelete = { onRequestDelete(session) }
            ) {
                RunRow(
                    session = session,
                    nowMillis = nowMillis,
                    showWorkspace = showWorkspace,
                    onClick = { onOpen(session.id) }
                )
            }
        }
    }
}

@Composable
fun DeleteRunConfirmSheet(
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchConfirmSheet(
        title = "Delete this run?",
        body = "Removes the conversation and its attachments. The workspace and its files stay.",
        confirmLabel = "Delete run",
        onConfirm = onConfirm,
        onDismiss = onDismiss
    )
}
