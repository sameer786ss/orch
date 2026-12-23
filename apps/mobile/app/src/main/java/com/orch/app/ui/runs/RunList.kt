package com.orch.app.ui.runs

import androidx.compose.foundation.background
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.TaskStepStatus
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchMeta
import com.orch.app.ui.components.OrchRow
import com.orch.app.ui.components.OrchRowSubtitle
import com.orch.app.ui.components.OrchRowTitle
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchStatusDot
import com.orch.app.ui.components.OrchSwipeToDelete
import com.orch.app.ui.components.formatRelativeTime
import com.orch.app.ui.sessionUpdatedMillis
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

fun highlightMatches(text: String, query: String, style: SpanStyle): AnnotatedString {
    if (query.isBlank()) return AnnotatedString(text)
    return buildAnnotatedString {
        var start = 0
        while (start < text.length) {
            val index = text.indexOf(query, startIndex = start, ignoreCase = true)
            if (index < 0) break
            append(text, start, index)
            withStyle(style) { append(text, index, index + query.length) }
            start = index + query.length
        }
        if (start < text.length) append(text, start, text.length)
    }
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
    val group = session.runGroup()
    val updatedMs = remember(session.updatedAt) { sessionUpdatedMillis(session.updatedAt) }
    val time = if (updatedMs > 0L) formatRelativeTime(updatedMs, nowMillis) else null
    val subtitle = runSubtitle(session, group, showWorkspace)
    val highlight = SpanStyle(color = colors.accentInk, fontWeight = FontWeight.SemiBold)
    val title = remember(session.title, query, highlight) { highlightMatches(session.displayTitle(), query.trim(), highlight) }
    OrchRow(
        onClick = onClick,
        modifier = modifier.background(colors.background),
        trailing = {
            if (time != null) OrchMeta(text = time)
            when (group) {
                RunGroup.NeedsYou -> OrchStatusDot()
                RunGroup.Running -> OrchLoader(size = 15.dp)
                RunGroup.Recent -> Unit
            }
        }
    ) {
        OrchRowTitle(text = title)
        if (subtitle != null) {
            OrchRowSubtitle(
                text = subtitle,
                color = if (group == RunGroup.NeedsYou) colors.accentInk else colors.textSecondary
            )
        }
    }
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
                count = if (group == RunGroup.NeedsYou) runs.size else null,
                modifier = Modifier.animateItem()
            )
        }
        items(runs, key = { "run:${it.id}" }, contentType = { "run" }) { session ->
            OrchSwipeToDelete(
                onRequestDelete = { onRequestDelete(session) },
                modifier = Modifier.animateItem()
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
