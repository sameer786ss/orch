package com.orch.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.components.OrchTextField
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchTheme

@Composable
internal fun InlineApprovalCard(
    interaction: Interaction.Approval,
    submitting: Boolean = false,
    onApprove: (interactionId: String, decision: ApprovalDecision) -> Unit,
) {
    val cardShape = MaterialTheme.shapes.large
    val cwd = interaction.cwd?.trim()?.takeIf { it.isNotEmpty() }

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
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Run command",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (cwd != null) {
                    Text(
                        text = cwd,
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 200.dp)
                .clip(MaterialTheme.shapes.small)
                .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                .verticalScroll(rememberScrollState())
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 10.dp, vertical = 8.dp),
        ) {
            SelectionContainer {
                Text(
                    text = interaction.command,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
        ) {
            OrchPrimaryButton(
                text = "Allow once",
                enabled = !submitting,
                loading = submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE) },
            )
            OrchSecondaryButton(
                text = "Deny",
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.DENY) },
            )
            OrchSecondaryButton(
                text = "Always allow",
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_COMMAND) },
            )
            OrchSecondaryButton(
                text = "Allow workspace",
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_WORKSPACE) },
            )
        }
    }
}

@Composable
internal fun InlineQuestionCard(
    interaction: Interaction.Question,
    submitting: Boolean = false,
    onRespond: (interactionId: String, answer: String) -> Unit,
) {
    val keyboardController = LocalSoftwareKeyboardController.current
    var answer by rememberSaveable(interaction.id) { mutableStateOf("") }
    val cardShape = MaterialTheme.shapes.large
    val canSubmit = !submitting && answer.isNotBlank()
    val hasOptions = interaction.options.isNotEmpty()
    val showFreeText = interaction.allowFreeText || !hasOptions

    fun submitAsk() {
        val custom = answer.trim()
        if (!submitting && custom.isNotEmpty()) {
            keyboardController?.hide()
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

        if (hasOptions) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                interaction.options.forEach { opt ->
                    Box(
                        contentAlignment = Alignment.CenterStart,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = OrchDimens.TouchTarget)
                            .clip(MaterialTheme.shapes.small)
                            .background(
                                MaterialTheme.colorScheme.surfaceContainerHigh.copy(
                                    alpha = if (submitting) 0.42f else 0.72f
                                )
                            )
                            .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                            .clickable(enabled = !submitting, role = Role.Button) {
                                keyboardController?.hide()
                                onRespond(interaction.id, opt)
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
                        Text(
                            text = opt,
                            style = MaterialTheme.typography.labelLarge,
                            color = if (submitting) {
                                MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.50f)
                            } else {
                                MaterialTheme.colorScheme.onSurface
                            },
                        )
                    }
                }
            }
        }

        if (showFreeText) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                OrchTextField(
                    value = answer,
                    onValueChange = { answer = it },
                    enabled = !submitting,
                    placeholder = if (hasOptions) "Or type a response…" else "Type your response…",
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = ImeAction.Send
                    ),
                    keyboardActions = KeyboardActions(onSend = { if (canSubmit) submitAsk() }),
                    modifier = Modifier.weight(1f),
                )
                OrchPrimaryButton(
                    text = "Submit",
                    enabled = canSubmit,
                    loading = submitting,
                    onClick = ::submitAsk,
                )
            }
        }
    }
}
