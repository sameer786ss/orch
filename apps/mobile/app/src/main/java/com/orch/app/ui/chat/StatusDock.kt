package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.model.TaskStepStatus
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens

@Composable
fun StatusDock(
    status: ThreadStatus,
    resetKey: Any? = null,
    modifier: Modifier = Modifier,
) {
    val steps = status.steps
    if (steps.isEmpty()) return

    var expanded by rememberSaveable(resetKey) { mutableStateOf(false) }
    val activeStep = steps.firstOrNull { it.status == TaskStepStatus.IN_PROGRESS }
    val failedStep = steps.firstOrNull { it.status == TaskStepStatus.FAILED }
    val completedCount = steps.count { it.status == TaskStepStatus.COMPLETED }
    val summaryText = activeStep?.title
        ?: status.title?.takeIf { it.isNotBlank() }
        ?: failedStep?.title
        ?: steps.last().title

    val headStatus = when {
        activeStep != null -> TaskStepStatus.IN_PROGRESS
        failedStep != null -> TaskStepStatus.FAILED
        completedCount == steps.size -> TaskStepStatus.COMPLETED
        else -> TaskStepStatus.PENDING
    }

    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        label = "statusDockChevron",
    )

    Column(
        modifier = modifier
            .fillMaxWidth()
            .animateContentSize(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
            modifier = Modifier
                .fillMaxWidth()
                .clickable(
                    role = Role.Button,
                    onClickLabel = if (expanded) "Collapse task status" else "Expand task status",
                ) { expanded = !expanded }
                .padding(horizontal = 14.dp, vertical = 10.dp)
                .semantics {
                    contentDescription = "$summaryText, $completedCount of ${steps.size} steps completed"
                },
        ) {
            StepStatusGlyph(status = headStatus)
            Text(
                text = summaryText,
                style = MaterialTheme.typography.labelLarge.copy(
                    fontWeight = if (activeStep != null) FontWeight.SemiBold else FontWeight.Medium,
                ),
                color = if (activeStep != null) {
                    MaterialTheme.colorScheme.onSurface
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "$completedCount/${steps.size}",
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 14.dp,
                modifier = Modifier.rotate(chevronRotation),
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(modifier = Modifier.fillMaxWidth()) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Column(
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 168.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                ) {
                    steps.forEach { step ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            StepStatusGlyph(status = step.status)
                            Text(
                                text = step.title,
                                style = MaterialTheme.typography.bodySmall.copy(
                                    fontWeight = if (step.status == TaskStepStatus.IN_PROGRESS) {
                                        FontWeight.Medium
                                    } else {
                                        FontWeight.Normal
                                    },
                                    textDecoration = if (step.status == TaskStepStatus.COMPLETED) {
                                        TextDecoration.LineThrough
                                    } else {
                                        TextDecoration.None
                                    },
                                ),
                                color = when (step.status) {
                                    TaskStepStatus.IN_PROGRESS -> MaterialTheme.colorScheme.onSurface
                                    TaskStepStatus.FAILED -> MaterialTheme.colorScheme.error
                                    TaskStepStatus.COMPLETED -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)
                                    TaskStepStatus.PENDING -> MaterialTheme.colorScheme.onSurfaceVariant
                                },
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StepStatusGlyph(status: TaskStepStatus) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier.size(16.dp),
    ) {
        when (status) {
            TaskStepStatus.COMPLETED -> Codicon(
                glyph = Codicons.Check,
                contentDescription = "Completed",
                tint = MaterialTheme.colorScheme.tertiary,
                size = 14.dp,
            )
            TaskStepStatus.IN_PROGRESS -> CircularProgressIndicator(
                modifier = Modifier.size(12.dp),
                strokeWidth = 1.75.dp,
                color = MaterialTheme.colorScheme.primary,
            )
            TaskStepStatus.FAILED -> Codicon(
                glyph = Codicons.Warning,
                contentDescription = "Failed",
                tint = MaterialTheme.colorScheme.error,
                size = 14.dp,
            )
            TaskStepStatus.PENDING -> {
                val dotColor: Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f)
                Canvas(modifier = Modifier.size(6.dp)) {
                    drawCircle(color = dotColor, style = Stroke(width = 1.5.dp.toPx()))
                }
            }
        }
    }
}
