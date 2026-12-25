package com.orch.app.ui.runs

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.data.clientConstants
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchMeta
import com.orch.app.ui.components.OrchRunStatusIndicator
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchSwipeToDelete
import com.orch.app.ui.components.formatRelativeTime
import com.orch.app.ui.components.highlightMatches
import com.orch.app.ui.sessionUpdatedMillis
import com.orch.app.ui.theme.OrchTextStyles
import uniffi.orch_protocol.RunStatus
import uniffi.orch_protocol.TaskStepStatus
import uniffi.orch_protocol.ThreadStatusDto
import uniffi.orch_protocol.ThreadSummaryDto

enum class RunGroup(val label: String) {
    NeedsYou("Needs you"),
    Running("Running"),
    Recent("Recent")
}

fun ThreadSummaryDto.runGroup(): RunGroup = when (activeRunStatus) {
    RunStatus.WAITING_INTERACTION -> RunGroup.NeedsYou
    RunStatus.RUNNING -> RunGroup.Running
    else -> RunGroup.Recent
}

fun groupRuns(sessions: List<ThreadSummaryDto>): Map<RunGroup, List<ThreadSummaryDto>> = sessions.groupBy { it.runGroup() }

fun ThreadSummaryDto.displayTitle(): String = title.ifBlank { clientConstants.defaultThreadTitle }

fun taskProgressLabel(status: ThreadStatusDto): String {
    val done = status.steps.count { it.status == TaskStepStatus.COMPLETED }
    val active = status.steps.firstOrNull { it.status == TaskStepStatus.IN_PROGRESS }?.title
    return listOfNotNull(active, "$done/${status.steps.size}").joinToString(" · ")
}

private fun runSubtitle(session: ThreadSummaryDto, group: RunGroup, showWorkspace: Boolean): String? {
    val workspace = session.workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel }.takeIf { showWorkspace }
    val status = session.taskStatus?.takeIf { it.steps.isNotEmpty() }
    return when (group) {
        RunGroup.NeedsYou -> listOfNotNull("Waiting for you", workspace).joinToString(" · ")
        RunGroup.Running -> listOfNotNull(workspace, status?.let(::taskProgressLabel) ?: "Working").joinToString(" · ")
        RunGroup.Recent -> workspace ?: status?.let { if (it.steps.size == 1) "1 step" else "${it.steps.size} steps" }
    }
}

@Composable
fun RunRow(
    session: ThreadSummaryDto,
    nowMillis: Long,
    showWorkspace: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    query: String = ""
) {
    val scheme = MaterialTheme.colorScheme
    val group = session.runGroup()
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val time = if (updatedMs > 0L) formatRelativeTime(updatedMs, nowMillis) else null
    val subtitle = runSubtitle(session, group, showWorkspace)
    val highlight = SpanStyle(color = scheme.onPrimaryContainer, fontWeight = FontWeight.SemiBold)
    val title = remember(session.title, query, highlight) { highlightMatches(session.displayTitle(), query.trim(), highlight) }
    ListItem(
        supportingContent = if (subtitle != null) {
            {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (group == RunGroup.NeedsYou) scheme.onPrimaryContainer else scheme.onSurfaceVariant,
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
        onClick = onClick,
        modifier = modifier.padding(horizontal = 6.dp)
    ) {
        Text(
            text = title,
            style = OrchTextStyles.RowTitle,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

fun LazyListScope.runSections(
    groups: Map<RunGroup, List<ThreadSummaryDto>>,
    nowMillis: Long,
    showWorkspace: Boolean,
    onOpen: (String) -> Unit,
    onRequestDelete: (ThreadSummaryDto) -> Unit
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
        title = "Delete this thread?",
        body = "Removes the conversation and its attachments. The workspace and its files stay.",
        confirmLabel = "Delete thread",
        onConfirm = onConfirm,
        onDismiss = onDismiss
    )
}
