package com.orch.app.ui.sheets

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.orch.app.R
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.workspaces.isGitHubRepo
import com.orch.app.ui.workspaces.repoNameFromUrl
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import java.util.Locale

private val FieldShape = RoundedCornerShape(18.dp)

private fun isValidRepoUrl(raw: String): Boolean {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return true
    val uri = runCatching { trimmed.toUri() }.getOrNull() ?: return false
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    return (scheme == "https" || scheme == "http") && !uri.host.isNullOrBlank()
}

@Composable
fun NewWorkspaceSheet(
    initialRepoUrl: String?,
    workspaceBusy: Boolean,
    workspaceError: String?,
    onCreateWorkspace: (label: String, repoUrl: String?, initGit: Boolean) -> Unit,
    onClearError: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val prefilledUrl = initialRepoUrl?.trim().orEmpty()
    val labelState = rememberTextFieldState(initialText = repoNameFromUrl(prefilledUrl).orEmpty())
    val repoUrlState = rememberTextFieldState(initialText = prefilledUrl)
    val label = labelState.text.toString()
    val repoUrl = repoUrlState.text.toString()
    var initGit by rememberSaveable { mutableStateOf(false) }
    var attemptedSubmit by rememberSaveable { mutableStateOf(false) }
    val latestOnClearError by rememberUpdatedState(onClearError)
    val labelFocus = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        labelFocus.requestFocus()
    }

    LaunchedEffect(labelState, repoUrlState) {
        snapshotFlow { labelState.text.toString() to repoUrlState.text.toString() }
            .distinctUntilChanged()
            .drop(1)
            .collect { latestOnClearError() }
    }

    val labelError = attemptedSubmit && label.isBlank()
    val urlError = repoUrl.isNotBlank() && !isValidRepoUrl(repoUrl)
    val canInitGit = repoUrl.isBlank()

    val submit = {
        attemptedSubmit = true
        if (label.isNotBlank() && !urlError && !workspaceBusy) {
            onCreateWorkspace(
                label.trim(),
                repoUrl.trim().takeIf { it.isNotEmpty() },
                canInitGit && initGit,
            )
        }
    }

    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "New workspace",
            subtitle = "A cloud sandbox for your code",
            onClose = onDismiss
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 8.dp)
        ) {
            FilledField(
                state = labelState,
                label = "Name",
                placeholder = "my-app",
                enabled = !workspaceBusy,
                errorText = if (labelError) "Enter a workspace name." else null,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    imeAction = ImeAction.Next
                ),
                modifier = Modifier.focusRequester(labelFocus)
            )
            FilledField(
                state = repoUrlState,
                label = "Git repository · optional",
                placeholder = "https://github.com/org/repo",
                enabled = !workspaceBusy,
                errorText = if (urlError) "Enter a valid http or https URL." else null,
                leading = {
                    if (isGitHubRepo(repoUrl)) {
                        Icon(
                            painter = painterResource(R.drawable.ic_github),
                            contentDescription = null,
                            tint = colors.textSecondary,
                            modifier = Modifier.size(16.dp)
                        )
                    } else {
                        Symbol(Symbols.Link, contentDescription = null, size = 18.dp, tint = colors.textTertiary)
                    }
                },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done
                ),
                onSubmit = submit
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .toggleable(
                        value = canInitGit && initGit,
                        enabled = canInitGit && !workspaceBusy,
                        role = Role.Switch,
                        onValueChange = { initGit = it }
                    )
                    .padding(horizontal = 4.dp, vertical = 8.dp)
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Start with an empty Git repo",
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (canInitGit) colors.text else colors.textTertiary
                    )
                    Text(
                        text = "Only when no repository is set",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textTertiary
                    )
                }
                Switch(
                    checked = canInitGit && initGit,
                    onCheckedChange = null,
                    enabled = canInitGit && !workspaceBusy,
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = colors.onAccent,
                        checkedTrackColor = colors.accent,
                        checkedBorderColor = Color.Transparent,
                        uncheckedThumbColor = colors.textTertiary,
                        uncheckedTrackColor = colors.containerHighest,
                        uncheckedBorderColor = Color.Transparent,
                        disabledUncheckedThumbColor = colors.textTertiary.copy(alpha = 0.5f),
                        disabledUncheckedTrackColor = colors.containerHigh,
                        disabledUncheckedBorderColor = Color.Transparent
                    )
                )
            }
            if (workspaceError != null) {
                OrchNotice(text = workspaceError, isError = true)
            }
            Spacer(Modifier.height(2.dp))
            OrchButton(
                text = if (workspaceBusy) "Creating…" else "Create workspace",
                onClick = submit,
                enabled = label.isNotBlank() && !urlError,
                loading = workspaceBusy,
                glyph = Symbols.Add,
                height = 56.dp,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@Composable
private fun FilledField(
    state: TextFieldState,
    label: String,
    placeholder: String,
    enabled: Boolean,
    errorText: String?,
    keyboardOptions: KeyboardOptions,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
    onSubmit: (() -> Unit)? = null
) {
    val colors = OrchTheme.colors
    val interactionSource = remember { MutableInteractionSource() }
    val focused by interactionSource.collectIsFocusedAsState()
    val isError = errorText != null
    val ring by animateColorAsState(
        targetValue = when {
            isError -> colors.error
            focused -> colors.accent
            else -> Color.Transparent
        },
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "fieldRing"
    )
    val labelColor = when {
        isError -> colors.error
        focused -> colors.accentInk
        else -> colors.textSecondary
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        BasicTextField(
            state = state,
            enabled = enabled,
            lineLimits = TextFieldLineLimits.SingleLine,
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.text),
            cursorBrush = SolidColor(colors.accent),
            keyboardOptions = keyboardOptions,
            onKeyboardAction = if (onSubmit != null) KeyboardActionHandler { onSubmit() } else null,
            interactionSource = interactionSource,
            decorator = { inner ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.sheetContainer, FieldShape)
                        .border(2.dp, ring, FieldShape)
                        .padding(start = 16.dp, end = 16.dp, top = 9.dp, bottom = 11.dp)
                ) {
                    Text(text = label, style = MaterialTheme.typography.labelSmall, color = labelColor)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(top = 2.dp)
                    ) {
                        leading?.invoke()
                        Box(contentAlignment = Alignment.CenterStart, modifier = Modifier.weight(1f)) {
                            if (state.text.isEmpty()) {
                                Text(
                                    text = placeholder,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = colors.textTertiary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            inner()
                        }
                    }
                }
            },
            modifier = modifier
                .fillMaxWidth()
                .semantics { if (errorText != null) error(errorText) }
        )
        if (errorText != null) {
            Text(
                text = errorText,
                style = MaterialTheme.typography.labelSmall,
                color = colors.error,
                modifier = Modifier.padding(start = 16.dp)
            )
        }
    }
}
