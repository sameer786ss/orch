package com.orch.app.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchWarning

@Composable
internal fun InteractionDock(
    interactions: List<Interaction>,
    submittingInteractions: Set<String>,
    onApproveTool: ((String, ApprovalDecision) -> Unit)?,
    onRespondQuestion: ((String, String) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    if (interactions.isEmpty()) return

    Column(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(max = 300.dp)
            .verticalScroll(rememberScrollState()),
    ) {
        interactions.forEachIndexed { index, interaction ->
            if (index > 0) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
            when (interaction) {
                is Interaction.Approval -> if (onApproveTool != null) {
                    DockedApprovalCard(
                        interaction = interaction,
                        submitting = interaction.id in submittingInteractions,
                        onApprove = onApproveTool,
                    )
                }
                is Interaction.Question -> if (onRespondQuestion != null) {
                    DockedQuestionCard(
                        interaction = interaction,
                        submitting = interaction.id in submittingInteractions,
                        onRespond = onRespondQuestion,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DockedApprovalCard(
    interaction: Interaction.Approval,
    submitting: Boolean,
    onApprove: (interactionId: String, decision: ApprovalDecision) -> Unit,
) {
    val cwd = interaction.cwd.trim().takeIf { it.isNotEmpty() }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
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
                glyph = Codicons.Terminal,
                contentDescription = null,
                tint = OrchWarning,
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

        Surface(
            shape = MaterialTheme.shapes.small,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 140.dp),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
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
        }

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            OrchPrimaryButton(
                text = "Allow once",
                compact = true,
                enabled = !submitting,
                loading = submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE) },
            )
            OrchSecondaryButton(
                text = "Deny",
                compact = true,
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.DENY) },
            )
            OrchSecondaryButton(
                text = "Allow everywhere",
                compact = true,
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_COMMAND) },
            )
            OrchSecondaryButton(
                text = "Allow workspace",
                compact = true,
                enabled = !submitting,
                onClick = { onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_WORKSPACE) },
            )
        }
    }
}

@Composable
private fun DockedQuestionCard(
    interaction: Interaction.Question,
    submitting: Boolean,
    onRespond: (interactionId: String, answer: String) -> Unit,
) {
    val keyboardController = LocalSoftwareKeyboardController.current
    val answerState = key(interaction.id) { rememberTextFieldState() }
    val canSubmit = !submitting && answerState.text.isNotBlank()
    val hasOptions = interaction.options.isNotEmpty()
    val showFreeText = interaction.allowFreeText || !hasOptions

    fun submitAsk() {
        val custom = answerState.text.toString().trim()
        if (!submitting && custom.isNotEmpty()) {
            keyboardController?.hide()
            onRespond(interaction.id, custom)
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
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
                    OutlinedCard(
                        onClick = {
                            keyboardController?.hide()
                            onRespond(interaction.id, opt)
                        },
                        enabled = !submitting,
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = OrchDimens.TouchTarget),
                    ) {
                        Box(
                            contentAlignment = Alignment.CenterStart,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Text(
                                text = opt,
                                style = MaterialTheme.typography.labelLarge,
                            )
                        }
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
                OutlinedTextField(
                    state = answerState,
                    enabled = !submitting,
                    lineLimits = TextFieldLineLimits.SingleLine,
                    placeholder = {
                        Text(if (hasOptions) "Or type a response…" else "Type your response…")
                    },
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = ImeAction.Send
                    ),
                    onKeyboardAction = KeyboardActionHandler { if (canSubmit) submitAsk() },
                    modifier = Modifier.weight(1f),
                )
                OrchPrimaryButton(
                    text = "Submit",
                    compact = true,
                    enabled = canSubmit,
                    loading = submitting,
                    onClick = ::submitAsk,
                )
            }
        }
    }
}
