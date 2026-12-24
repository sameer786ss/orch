package com.orch.app.ui.chat

import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.model.TaskStepStatus
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.ui.components.OrchExpandable
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchProgressRing
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme

@Composable
fun TaskSegment(
    status: ThreadStatus,
    shape: Shape,
    modifier: Modifier = Modifier,
    resetKey: Any? = null,
) {
    val steps = status.steps
    if (steps.isEmpty()) return
    val scheme = MaterialTheme.colorScheme
    var expanded by rememberSaveable(resetKey) { mutableStateOf(false) }
    val activeStep = steps.firstOrNull { it.status == TaskStepStatus.IN_PROGRESS }
    val failedStep = steps.firstOrNull { it.status == TaskStepStatus.FAILED }
    val completed = steps.count { it.status == TaskStepStatus.COMPLETED }
    val summary = activeStep?.title
        ?: status.title?.takeIf { it.isNotBlank() }
        ?: failedStep?.title
        ?: steps.last().title
    val rotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "taskChevron"
    )
    Surface(
        shape = shape,
        color = scheme.surfaceContainer,
        contentColor = scheme.onSurface,
        modifier = modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(
                        role = Role.Button,
                        onClickLabel = if (expanded) "Collapse steps" else "Expand steps"
                    ) { expanded = !expanded }
                    .padding(horizontal = 14.dp, vertical = 13.dp)
                    .semantics { contentDescription = "$summary, $completed of ${steps.size} steps done" }
            ) {
                OrchProgressRing(
                    ratio = completed.toFloat() / steps.size,
                    color = if (failedStep != null) scheme.error else scheme.primary,
                )
                Text(
                    text = summary,
                    style = OrchTextStyles.StatusPlain,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    text = "$completed/${steps.size}",
                    style = OrchTextStyles.MetaTabular,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Symbol(
                    glyph = Symbols.ExpandLess,
                    contentDescription = null,
                    size = 18.dp,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.rotate(rotation)
                )
            }
            OrchExpandable(visible = expanded) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 220.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(start = 14.dp, end = 14.dp, bottom = 14.dp)
                ) {
                    steps.forEach { step ->
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            StepGlyph(step.status)
                            Text(
                                text = step.title,
                                style = if (step.status == TaskStepStatus.IN_PROGRESS) {
                                    MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium)
                                } else {
                                    MaterialTheme.typography.bodySmall
                                },
                                color = when (step.status) {
                                    TaskStepStatus.IN_PROGRESS -> scheme.onSurface
                                    TaskStepStatus.FAILED -> scheme.error
                                    TaskStepStatus.COMPLETED -> MaterialTheme.colorScheme.onSurfaceVariant
                                    TaskStepStatus.PENDING -> scheme.onSurfaceVariant
                                },
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StepGlyph(status: TaskStepStatus) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    Box(contentAlignment = Alignment.Center, modifier = Modifier.size(20.dp)) {
        when (status) {
            TaskStepStatus.COMPLETED -> Symbol(Symbols.CheckCircle, contentDescription = "Done", size = 18.dp, tint = colors.success, filled = true)
            TaskStepStatus.IN_PROGRESS -> OrchLoader(size = 16.dp, color = scheme.primary)
            TaskStepStatus.FAILED -> Symbol(Symbols.Warning, contentDescription = "Failed", size = 18.dp, tint = scheme.error)
            TaskStepStatus.PENDING -> Symbol(Symbols.RadioButtonUnchecked, contentDescription = "Pending", size = 18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
