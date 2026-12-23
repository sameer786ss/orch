package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SplitButtonDefaults
import androidx.compose.material3.SplitButtonLayout
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.graphics.SolidColor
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
import com.orch.app.ui.components.OrchMenuItem
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchShapes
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
    val colors = OrchTheme.colors
    Surface(
        shape = shape,
        color = colors.container,
        contentColor = colors.text,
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
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Symbol(glyph = glyph, contentDescription = null, size = 18.dp, tint = colors.accentInk, filled = true)
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = colors.textSecondary
        )
        Spacer(Modifier.weight(1f))
        if (trailing != null) {
            Text(
                text = trailing,
                style = CodeTextStyle.copy(fontSize = MaterialTheme.typography.labelSmall.fontSize),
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
    var menuOpen by remember(interaction.id) { mutableStateOf(false) }
    val chevron by animateFloatAsState(
        targetValue = if (menuOpen) 180f else 0f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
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
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.padding(top = 8.dp, bottom = 10.dp)
        )
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = colors.containerHigh,
            contentColor = colors.text,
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
                    Text(text = interaction.command, style = CodeTextStyle.copy(lineHeight = MaterialTheme.typography.bodySmall.lineHeight))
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
                SplitButtonLayout(
                    leadingButton = {
                        SplitButtonDefaults.LeadingButton(
                            onClick = { onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE) },
                            enabled = !submitting,
                            shapes = SplitButtonDefaults.leadingButtonShapesFor(ApprovalButtonHeight),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                                disabledContainerColor = colors.accent.copy(alpha = 0.5f),
                                disabledContentColor = colors.onAccent
                            ),
                            elevation = null,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = ApprovalButtonHeight)
                        ) {
                            if (submitting) {
                                OrchLoader(size = 18.dp, color = colors.onAccent)
                                Spacer(Modifier.width(8.dp))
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
                            colors = ButtonDefaults.buttonColors(
                                containerColor = colors.accent,
                                contentColor = colors.onAccent,
                                disabledContainerColor = colors.accent.copy(alpha = 0.5f),
                                disabledContentColor = colors.onAccent
                            ),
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
                    OrchMenuItem(
                        glyph = Symbols.Check,
                        title = "Allow once",
                        detail = "Only this command, this time",
                        modifier = Modifier.width(300.dp),
                        onClick = {
                            menuOpen = false
                            onApprove(interaction.id, ApprovalDecision.ALLOW_ONCE)
                        }
                    )
                    OrchMenuItem(
                        glyph = Symbols.Terminal,
                        title = "Always allow this command",
                        detail = interaction.command.lineSequence().firstOrNull()?.trim().orEmpty(),
                        monoDetail = true,
                        modifier = Modifier.width(300.dp),
                        onClick = {
                            menuOpen = false
                            onApprove(interaction.id, ApprovalDecision.ALWAYS_ALLOW_COMMAND)
                        }
                    )
                    OrchMenuItem(
                        glyph = Symbols.DeployedCode,
                        title = "Always allow in $workspaceName",
                        detail = "Any command in this workspace",
                        modifier = Modifier.width(300.dp),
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
    val keyboard = LocalSoftwareKeyboardController.current
    val hasOptions = interaction.options.isNotEmpty()
    val allowCustom = interaction.allowFreeText || !hasOptions
    var selected by rememberSaveable(interaction.id) { mutableStateOf<String?>(null) }
    var custom by rememberSaveable(interaction.id) { mutableStateOf(!hasOptions) }
    val answerState = key(interaction.id) { rememberTextFieldState() }
    val answer = if (custom) answerState.text.toString().trim() else selected.orEmpty()
    val canSend = !submitting && answer.isNotEmpty()

    fun send() {
        if (!canSend) return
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
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.padding(start = 2.dp, end = 2.dp, top = 8.dp, bottom = 8.dp)
        )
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
        if (allowCustom) {
            if (hasOptions) {
                OptionRow(
                    selected = custom,
                    enabled = !submitting,
                    onClick = { custom = true },
                    glyph = Symbols.Edit
                ) {
                    Text(
                        text = "Something else…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (custom) colors.text else colors.textSecondary
                    )
                }
            }
            AnimatedVisibility(visible = custom) {
                BasicTextField(
                    state = answerState,
                    enabled = !submitting,
                    lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 1, maxHeightInLines = 4),
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = colors.text),
                    cursorBrush = SolidColor(colors.accent),
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = ImeAction.Send
                    ),
                    onKeyboardAction = KeyboardActionHandler { send() },
                    decorator = { inner ->
                        Box(
                            contentAlignment = Alignment.CenterStart,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .clip(RoundedCornerShape(16.dp))
                                .background(colors.containerHigh)
                                .padding(horizontal = 14.dp, vertical = 12.dp)
                        ) {
                            if (answerState.text.isEmpty()) {
                                Text(
                                    text = "Type your answer",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.textTertiary
                                )
                            }
                            inner()
                        }
                    },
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
    val colors = OrchTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 46.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(if (selected) colors.containerHigh else Color.Transparent)
            .clickable(enabled = enabled, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp)
    ) {
        Symbol(
            glyph = glyph ?: if (selected) Symbols.RadioButtonChecked else Symbols.RadioButtonUnchecked,
            contentDescription = null,
            size = 20.dp,
            tint = if (selected) colors.accent else colors.textTertiary
        )
        Box(modifier = Modifier.weight(1f)) { content() }
    }
}
