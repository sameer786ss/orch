package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.MastraTaskItem
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchTheme

@Composable
internal fun DockedTasksBar(tasks: List<MastraTaskItem>) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val completedCount = tasks.count { it.status == "completed" }
    val activeTask = tasks.firstOrNull { it.status == "in_progress" }
    val pendingTask = tasks.firstOrNull { it.status == "pending" }
    val allDone = tasks.isNotEmpty() && completedCount == tasks.size
    val summary = when {
        activeTask != null -> activeTask.activeForm.ifBlank { activeTask.content }
        allDone -> "All tasks completed"
        pendingTask != null -> pendingTask.content
        else -> "Tasks"
    }
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "tasksChevron",
    )

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(MaterialTheme.shapes.small)
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            if (activeTask != null) {
                CircularProgressIndicator(
                    modifier = Modifier.size(13.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.primary,
                )
            } else {
                Codicon(
                    glyph = if (allDone) Codicons.Check else Codicons.Book,
                    contentDescription = null,
                    tint = if (allDone) OrchTheme.colors.success else MaterialTheme.colorScheme.primary,
                    size = 14.dp,
                )
            }
            Text(
                text = summary,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "$completedCount/${tasks.size}",
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = if (expanded) "Collapse tasks" else "Expand tasks",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 14.dp,
                modifier = Modifier.rotate(chevronRotation),
            )
        }
        AnimatedVisibility(
            visible = expanded,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit,
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 170.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(start = 14.dp, end = 14.dp, bottom = 10.dp),
            ) {
                tasks.forEach { task ->
                    val done = task.status == "completed"
                    val inProgress = task.status == "in_progress"
                    Row(
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.size(width = 14.dp, height = 18.dp),
                        ) {
                            when {
                                done -> Codicon(
                                    glyph = Codicons.Check,
                                    contentDescription = null,
                                    tint = OrchTheme.colors.success,
                                    size = 13.dp,
                                )
                                inProgress -> CircularProgressIndicator(
                                    modifier = Modifier.size(11.dp),
                                    strokeWidth = 1.8.dp,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                else -> Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .border(1.2.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape),
                                )
                            }
                        }
                        Text(
                            text = if (inProgress) task.activeForm.ifBlank { task.content } else task.content,
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontWeight = if (inProgress) FontWeight.Medium else FontWeight.Normal,
                                textDecoration = if (done) TextDecoration.LineThrough else TextDecoration.None,
                            ),
                            color = when {
                                done -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f)
                                inProgress -> MaterialTheme.colorScheme.onSurface
                                else -> MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        OrchDivider()
    }
}
