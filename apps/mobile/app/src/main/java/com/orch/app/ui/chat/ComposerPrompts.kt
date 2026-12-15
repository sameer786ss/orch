package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.MastraTaskItem
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.PendingApprovalItem
import com.orch.app.protocol.PendingSuspensionItem
import com.orch.app.protocol.inferToolDisplay
import com.orch.app.protocol.str
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchTheme
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

private data class AskOptionUi(
    val label: String,
    val description: String?,
    val recommended: Boolean,
)

private fun parseAskOptions(raw: JsonElement?): List<AskOptionUi> {
    val arr = raw as? JsonArray ?: return emptyList()
    return arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val label = obj.str("label")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
        AskOptionUi(
            label = label,
            description = obj.str("description"),
            recommended = obj["recommended"]?.jsonPrimitive?.booleanOrNull == true,
        )
    }
}

private fun formatApprovalDetail(args: JsonObject?): String? {
    if (args == null || args.isEmpty()) return null
    args.str("command")?.takeIf { it.isNotBlank() }?.let { return it }
    args.str("path")?.takeIf { it.isNotBlank() }?.let { return it }
    args.str("patch")?.takeIf { it.isNotBlank() }?.let {
        return it.lineSequence().take(8).joinToString("\n")
    }
    return runCatching { OrchJson.encodeToString(JsonObject.serializer(), args) }.getOrNull()
}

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

@Composable
internal fun ComposerApprovalContent(
    approval: PendingApprovalItem,
    queueCount: Int,
    onApprove: (String, Boolean, Boolean) -> Unit,
) {
    val display = remember(approval.toolCallId, approval.toolName, approval.args) {
        inferToolDisplay(approval.toolName, approval.args)
    }
    val detail = remember(approval.toolCallId, approval.args) {
        formatApprovalDetail(approval.args)
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Codicon(
                glyph = Codicons.Warning,
                contentDescription = null,
                tint = OrchTheme.colors.warning,
                size = 16.dp,
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "${display.activeLabel} (${approval.toolName})",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (queueCount > 1) {
                Text(
                    text = "1 of $queueCount",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        if (detail != null) {
            Text(
                text = detail,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 6,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(MaterialTheme.shapes.small)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                    .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            )
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            OrchSecondaryButton(
                text = "Deny",
                onClick = { onApprove(approval.toolCallId, false, false) },
            )
            OrchSecondaryButton(
                text = "Always allow",
                onClick = { onApprove(approval.toolCallId, true, true) },
            )
            Spacer(modifier = Modifier.weight(1f))
            OrchPrimaryButton(
                text = "Approve",
                onClick = { onApprove(approval.toolCallId, true, false) },
            )
        }
    }
}

@Composable
internal fun ComposerSuspensionContent(
    suspension: PendingSuspensionItem,
    queueCount: Int,
    onRespond: (String, JsonElement) -> Unit,
    onOpenFile: (String) -> Unit,
) {
    val payload = suspension.suspendPayload as? JsonObject
    var answer by remember(suspension.toolCallId) { mutableStateOf("") }
    var showPlan by remember(suspension.toolCallId) { mutableStateOf(false) }
    val selected = remember(suspension.toolCallId) { mutableStateListOf<String>() }

    if (suspension.toolName == "submit_plan") {
        val title = payload?.str("title")?.takeIf { it.isNotBlank() } ?: "Implementation plan ready"
        val planPath = payload?.str("path")?.takeIf { it.isNotBlank() }
        val planBody = payload?.str("plan")?.takeIf { it.isNotBlank() }

        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Codicon(
                    glyph = Codicons.Book,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    size = 16.dp,
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (planBody != null) {
                    TextButton(onClick = { showPlan = !showPlan }) {
                        Text(if (showPlan) "Hide" else "Preview")
                    }
                }
                if (planPath != null) {
                    TextButton(onClick = { onOpenFile(planPath) }) {
                        Text("Open")
                    }
                }
            }

            if (showPlan && planBody != null) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 180.dp)
                        .clip(MaterialTheme.shapes.small)
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.65f))
                        .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                        .verticalScroll(rememberScrollState())
                        .padding(10.dp),
                ) {
                    ChatMarkdown(planBody, incremental = false)
                }
            }

            OutlinedTextField(
                value = answer,
                onValueChange = { answer = it },
                singleLine = true,
                shape = MaterialTheme.shapes.small,
                placeholder = { Text("Optional feedback for changes…") },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(
                    onSend = {
                        if (answer.isNotBlank()) {
                            onRespond(
                                suspension.toolCallId,
                                buildJsonObject {
                                    put("action", "rejected")
                                    put("feedback", answer.trim())
                                },
                            )
                        }
                    },
                ),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                ),
                modifier = Modifier.fillMaxWidth(),
            )

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                OrchSecondaryButton(
                    text = "Request changes",
                    onClick = {
                        onRespond(
                            suspension.toolCallId,
                            buildJsonObject {
                                put("action", "rejected")
                                put("feedback", answer.trim().ifEmpty { "Needs adjustments" })
                            },
                        )
                    },
                    modifier = Modifier.weight(1f),
                )
                OrchPrimaryButton(
                    text = "Approve plan",
                    onClick = {
                        onRespond(
                            suspension.toolCallId,
                            buildJsonObject { put("action", "approved") },
                        )
                    },
                    modifier = Modifier.weight(1f),
                )
            }
        }
        return
    }

    val question = payload?.str("question")
        ?: payload?.str("message")
        ?: "Input needed for ${suspension.toolName}"
    val options = remember(suspension.toolCallId, payload) { parseAskOptions(payload?.get("options")) }
    val isMulti = payload?.str("selectionMode") == "multi_select"
    val canSubmit = if (isMulti) selected.isNotEmpty() || answer.isNotBlank() else answer.isNotBlank()

    fun submitAsk() {
        val custom = answer.trim()
        if (isMulti) {
            val all = if (custom.isNotEmpty()) selected + custom else selected.toList()
            if (all.isNotEmpty()) {
                onRespond(suspension.toolCallId, JsonArray(all.map { JsonPrimitive(it) }))
            }
        } else if (custom.isNotEmpty()) {
            onRespond(suspension.toolCallId, JsonPrimitive(custom))
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = question,
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            if (queueCount > 1) {
                Text(
                    text = "1 of $queueCount",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        if (options.isNotEmpty()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 180.dp)
                    .verticalScroll(rememberScrollState()),
            ) {
                options.forEach { opt ->
                    val isChecked = opt.label in selected
                    Column(
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(MaterialTheme.shapes.small)
                            .background(
                                if (isChecked) {
                                    MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)
                                } else {
                                    MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f)
                                },
                            )
                            .border(
                                if (isChecked) OrchGlass.CardBorderHighlighted else OrchGlass.CardBorder,
                                MaterialTheme.shapes.small,
                            )
                            .clickable(role = Role.Button) {
                                if (isMulti) {
                                    if (isChecked) selected.remove(opt.label) else selected.add(opt.label)
                                } else {
                                    onRespond(suspension.toolCallId, JsonPrimitive(opt.label))
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = opt.label,
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
                            if (opt.recommended) {
                                Text(
                                    text = "Recommended",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                            if (isMulti && isChecked) {
                                Codicon(
                                    glyph = Codicons.Check,
                                    contentDescription = "Selected",
                                    tint = MaterialTheme.colorScheme.primary,
                                    size = 14.dp,
                                )
                            }
                        }
                        if (!opt.description.isNullOrBlank()) {
                            Text(
                                text = opt.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            OutlinedTextField(
                value = answer,
                onValueChange = { answer = it },
                singleLine = true,
                shape = MaterialTheme.shapes.small,
                placeholder = {
                    Text(if (options.isNotEmpty()) "Or type a response…" else "Type your response…")
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { if (canSubmit) submitAsk() }),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                ),
                modifier = Modifier.weight(1f),
            )
            OrchPrimaryButton(
                text = "Submit",
                enabled = canSubmit,
                onClick = ::submitAsk,
            )
        }
    }
}
