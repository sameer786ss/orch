package com.orch.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchTheme

@Composable
internal fun InlineApprovalCard(
    interaction: Interaction.Approval,
    onApprove: (interactionId: String, decision: ApprovalDecision) -> Unit,
) {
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
                glyph = Codicons.Terminal,
                contentDescription = null,
                tint = OrchTheme.colors.warning,
                size = 16.dp,
            )
            Text(
                text = "Run command",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }

        Text(
            text = interaction.command,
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

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            OrchSecondaryButton(
                text = "Deny",
                onClick = { onApprove(interaction.id, ApprovalDecision.DENY) },
            )
            OrchSecondaryButton(
                text = "Always allow",
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_COMMAND) },
            )
            OrchSecondaryButton(
                text = "Allow workspace",
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_WORKSPACE) },
            )
            Spacer(modifier = Modifier.weight(1f))
            OrchPrimaryButton(
                text = "Allow once",
                onClick = { onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE) },
            )
        }
    }
}

@Composable
internal fun InlineQuestionCard(
    interaction: Interaction.Question,
    onRespond: (interactionId: String, answer: String) -> Unit,
) {
    var answer by remember(interaction.id) { mutableStateOf("") }
    val cardShape = MaterialTheme.shapes.large
    val canSubmit = answer.isNotBlank()

    fun submitAsk() {
        val custom = answer.trim()
        if (custom.isNotEmpty()) {
            onRespond(interaction.id, custom)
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
            text = interaction.question,
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurface,
        )

        if (interaction.options.isNotEmpty()) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 220.dp)
                    .verticalScroll(rememberScrollState()),
            ) {
                interaction.options.forEach { opt ->
                    Column(
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(MaterialTheme.shapes.small)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                            .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                            .clickable(role = Role.Button) { onRespond(interaction.id, opt) }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                    ) {
                        Text(
                            text = opt,
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }

        if (interaction.allowFreeText) {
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
                        Text(if (interaction.options.isNotEmpty()) "Or type a response…" else "Type your response…")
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
}
