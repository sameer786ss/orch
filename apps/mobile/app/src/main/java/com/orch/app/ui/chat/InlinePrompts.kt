package com.orch.app.ui.chat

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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.PendingApprovalItem
import com.orch.app.protocol.PendingSuspensionItem
import com.orch.app.protocol.fallbackToolDisplay
import com.orch.app.protocol.str
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchTheme
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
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

private fun extractPlanPath(payload: JsonObject?): String? {
    if (payload == null) return null
    for (key in listOf("path", "planPath", "filePath", "plan_path")) {
        val raw = payload.str(key)?.trim()?.takeIf { it.isNotEmpty() } ?: continue
        if (raw != "." && !raw.startsWith("/") && !raw.startsWith("~")) return raw
    }
    return null
}

@Composable
internal fun InlineApprovalCard(
    approval: PendingApprovalItem,
    onApprove: (String, Boolean, Boolean) -> Unit,
) {
    val display = approval.display ?: remember(approval.toolName) {
        fallbackToolDisplay(approval.toolName)
    }
    val detail = approval.detail?.takeIf { it.isNotBlank() }
    val cardShape = MaterialTheme.shapes.large

    Column(
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(cardShape)
            .background(MaterialTheme.colorScheme.surfaceContainer.copy(alpha = 0.92f))
            .border(OrchGlass.CardBorderHighlighted, cardShape)
            .padding(horizontal = 14.dp, vertical = 12.dp),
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
            Text(
                text = "${display.activeLabel} (${approval.toolName})",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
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
internal fun InlineSuspensionCard(
    suspension: PendingSuspensionItem,
    onRespond: (String, JsonElement) -> Unit,
    onOpenFile: (String) -> Unit,
) {
    val payload = suspension.suspendPayload as? JsonObject
    var answer by remember(suspension.toolCallId) { mutableStateOf("") }
    var showPlan by remember(suspension.toolCallId) { mutableStateOf(false) }
    val selected = remember(suspension.toolCallId) { mutableStateListOf<String>() }
    val cardShape = MaterialTheme.shapes.large

    if (suspension.toolName == "submit_plan") {
        val title = payload?.str("title")?.takeIf { it.isNotBlank() } ?: "Implementation plan ready"
        val planPath = extractPlanPath(payload)
        val planBody = (payload?.str("plan") ?: payload?.str("planBody") ?: payload?.str("content"))
            ?.takeIf { it.isNotBlank() }

        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .clip(cardShape)
                .background(MaterialTheme.colorScheme.surfaceContainer.copy(alpha = 0.92f))
                .border(OrchGlass.CardBorderHighlighted, cardShape)
                .padding(horizontal = 14.dp, vertical = 12.dp),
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
                        .heightIn(max = 260.dp)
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
            .clip(cardShape)
            .background(MaterialTheme.colorScheme.surfaceContainer.copy(alpha = 0.92f))
            .border(OrchGlass.CardBorderHighlighted, cardShape)
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        Text(
            text = question,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )

        if (options.isNotEmpty()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 220.dp)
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
