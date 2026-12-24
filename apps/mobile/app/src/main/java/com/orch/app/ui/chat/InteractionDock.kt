package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SplitButtonDefaults
import androidx.compose.material3.SplitButtonLayout
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.orchTextFieldColors
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchShapes
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme

@Composable
fun InteractionSegment(
    interaction: Interaction,
    submitting: Boolean,
    workspaceName: String,
    shape: Shape,
    onApprove: (String, ApprovalDecision) -> Unit,
    onRespond: (String, String) -> Unit,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = shape,
        color = scheme.surfaceContainer,
        contentColor = scheme.onSurface,
        modifier = modifier.fillMaxWidth()
    ) {
        when (interaction) {
            is Interaction.Approval -> ApprovalContent(interaction, submitting, workspaceName, onApprove)
            is Interaction.Question -> QuestionContent(interaction, submitting, onRespond)
        }
    }
}

@Composable
private fun SegmentHeader(glyph: String, label: String, trailing: String? = null) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Symbol(glyph = glyph, contentDescription = null, size = 18.dp, tint = colors.accentInk, filled = true)
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onSurfaceVariant
        )
        Spacer(Modifier.weight(1f))
        if (trailing != null) {
            Text(
                text = trailing,
                style = OrchTextStyles.CodeSmall,
                color = colors.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
        }
    }
}

@Composable
private fun ApprovalContent(
    interaction: Interaction.Approval,
    submitting: Boolean,
    workspaceName: String,
    onApprove: (String, ApprovalDecision) -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    var menuOpen by remember(interaction.id) { mutableStateOf(false) }
    val chevron by animateFloatAsState(
        targetValue = if (menuOpen) 180f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "approvalMenu"
    )
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 14.dp, top = 16.dp, bottom = 14.dp)
    ) {
        SegmentHeader(
            glyph = Symbols.Terminal,
            label = "Run command",
            trailing = interaction.cwd.trim().takeIf { it.isNotEmpty() }
        )
        Text(
            text = "Allow Orch to run this?",
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(top = 8.dp, bottom = 10.dp)
        )
        Surface(
            shape = MaterialTheme.shapes.large,
            color = scheme.surfaceContainerHigh,
            contentColor = scheme.onSurface,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 140.dp)
        ) {
            Box(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 11.dp)
            ) {
                SelectionContainer {
                    Text(text = interaction.command, style = OrchTextStyles.CodeSmall)
                }
            }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 12.dp)
        ) {
            OrchButton(
                text = "Deny",
                onClick = { onApprove(interaction.id, ApprovalDecision.DENY) },
                style = OrchButtonStyle.Tonal,
                enabled = !submitting,
                modifier = Modifier.weight(1f)
            )
            Box(modifier = Modifier.weight(1.5f)) {
                val primaryButtonColors = ButtonDefaults.buttonColors(
                    containerColor = scheme.primary,
                    contentColor = scheme.onPrimary,
                    disabledContainerColor = scheme.primary.copy(alpha = 0.5f),
                    disabledContentColor = scheme.onPrimary
                )
                SplitButtonLayout(
                    leadingButton = {
                        SplitButtonDefaults.LeadingButton(
                            onClick = { onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE) },
                            enabled = !submitting,
                            shapes = SplitButtonDefaults.leadingButtonShapesFor(ApprovalButtonHeight),
                            colors = primaryButtonColors,
                            elevation = null,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = ApprovalButtonHeight)
                        ) {
                            if (submitting) {
                                OrchLoader(size = 18.dp, color = scheme.onPrimary)
                                Spacer(Modifier.widthIn(min = 8.dp))
                            }
                            Text(text = "Allow once", style = MaterialTheme.typography.labelLarge, maxLines = 1)
                        }
                    },
                    trailingButton = {
                        SplitButtonDefaults.TrailingButton(
                            checked = menuOpen,
                            onCheckedChange = { menuOpen = it },
                            enabled = !submitting,
                            shapes = SplitButtonDefaults.trailingButtonShapesFor(ApprovalButtonHeight),
                            colors = primaryButtonColors,
                            elevation = null,
                            modifier = Modifier.heightIn(min = ApprovalButtonHeight)
                        ) {
                            Symbol(
                                glyph = Symbols.ExpandMore,
                                contentDescription = "More ways to allow",
                                size = 22.dp,
                                modifier = Modifier.rotate(chevron)
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                )
                DropdownMenu(
                    expanded = menuOpen,
                    onDismissRequest = { menuOpen = false },
                    shape = OrchShapes.Menu,
                    containerColor = colors.menu,
                    shadowElevation = 0.dp,
                    tonalElevation = 0.dp
                ) {
                    DropdownMenuItem(
                        leadingIcon = { Symbol(Symbols.Terminal, contentDescription = null, size = 20.dp, tint = scheme.onSurfaceVariant) },
                        text = {
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(text = "Always allow this command", style = OrchTextStyles.StatusPlain, color = scheme.onSurface)
                                Text(
                                    text = interaction.command.lineSequence().firstOrNull()?.trim().orEmpty(),
                                    style = OrchTextStyles.CodeSmall,
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        },
                        modifier = Modifier.widthIn(min = 240.dp, max = 320.dp),
                        onClick = {
                            menuOpen = false
                            onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_COMMAND)
                        }
                    )
                    DropdownMenuItem(
                        leadingIcon = { Symbol(Symbols.DeployedCode, contentDescription = null, size = 20.dp, tint = scheme.onSurfaceVariant) },
                        text = {
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(text = "Always allow in $workspaceName", style = OrchTextStyles.StatusPlain, color = scheme.onSurface)
                                Text(
                                    text = "Any command in this workspace",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        },
                        modifier = Modifier.widthIn(min = 240.dp, max = 320.dp),
                        onClick = {
                            menuOpen = false
                            onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_WORKSPACE)
                        }
                    )
                }
            }
        }
    }
}

private val ApprovalButtonHeight = 48.dp

@Composable
private fun QuestionContent(
    interaction: Interaction.Question,
    submitting: Boolean,
    onRespond: (String, String) -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val keyboard = LocalSoftwareKeyboardController.current
    val hasOptions = interaction.options.isNotEmpty()
    val allowCustom = interaction.allowFreeText || !hasOptions
    var selected by rememberSaveable(interaction.id) { mutableStateOf<String?>(null) }
    var custom by rememberSaveable(interaction.id) { mutableStateOf(!hasOptions) }
    val answerState = key(interaction.id) { rememberTextFieldState() }
    val hasAnswer by remember(custom, selected, answerState) {
        derivedStateOf {
            if (custom) answerState.text.isNotBlank() else !selected.isNullOrBlank()
        }
    }
    val canSend = !submitting && hasAnswer

    fun send() {
        if (!canSend) return
        val answer = if (custom) answerState.text.toString().trim() else selected.orEmpty()
        if (answer.isEmpty()) return
        keyboard?.hide()
        onRespond(interaction.id, answer)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 14.dp, end = 14.dp, top = 16.dp, bottom = 14.dp)
    ) {
        Box(modifier = Modifier.padding(horizontal = 2.dp)) {
            SegmentHeader(glyph = Symbols.Help, label = "Orch is asking")
        }
        Text(
            text = interaction.question,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(start = 2.dp, end = 2.dp, top = 8.dp, bottom = 8.dp)
        )
        Column(modifier = Modifier.selectableGroup()) {
            interaction.options.forEach { option ->
                val isSelected = !custom && selected == option
                OptionRow(
                    selected = isSelected,
                    enabled = !submitting,
                    onClick = {
                        custom = false
                        selected = option
                    }
                ) {
                    Text(text = option, style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (allowCustom && hasOptions) {
                OptionRow(
                    selected = custom,
                    enabled = !submitting,
                    onClick = { custom = true },
                    glyph = Symbols.Edit
                ) {
                    Text(
                        text = "Something else…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (custom) scheme.onSurface else scheme.onSurfaceVariant
                    )
                }
            }
        }
        if (allowCustom) {
            AnimatedVisibility(visible = custom) {
                TextField(
                    state = answerState,
                    enabled = !submitting,
                    lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 1, maxHeightInLines = 4),
                    textStyle = MaterialTheme.typography.bodyMedium,
                    placeholder = {
                        Text(
                            text = "Type your answer",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.textTertiary
                        )
                    },
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = ImeAction.Send
                    ),
                    onKeyboardAction = KeyboardActionHandler { send() },
                    shape = MaterialTheme.shapes.large,
                    colors = orchTextFieldColors(scheme.surfaceContainerHigh),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 6.dp)
                )
            }
        }
        Row(
            horizontalArrangement = Arrangement.End,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp)
        ) {
            OrchButton(
                text = "Send answer",
                onClick = ::send,
                enabled = canSend,
                loading = submitting,
                height = 40.dp
            )
        }
    }
}

@Composable
private fun OptionRow(
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    glyph: String? = null,
    content: @Composable () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(MaterialTheme.shapes.large)
            .background(if (selected) scheme.surfaceContainerHigh else Color.Transparent)
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp)
    ) {
        if (glyph != null) {
            Symbol(
                glyph = glyph,
                contentDescription = null,
                size = 20.dp,
                tint = if (selected) scheme.primary else OrchTheme.colors.textTertiary
            )
        } else {
            RadioButton(
                selected = selected,
                onClick = null,
                enabled = enabled
            )
        }
        Box(modifier = Modifier.weight(1f)) { content() }
    }
}
