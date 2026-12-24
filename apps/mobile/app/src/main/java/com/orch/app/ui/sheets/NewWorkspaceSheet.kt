package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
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
import com.orch.app.ui.components.orchTextFieldColors
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.workspaces.isGitHubRepo
import com.orch.app.ui.workspaces.repoNameFromUrl
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import java.util.Locale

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
    val scheme = MaterialTheme.colorScheme
    val prefilledUrl = initialRepoUrl?.trim().orEmpty()
    val labelState = rememberTextFieldState(initialText = repoNameFromUrl(prefilledUrl).orEmpty())
    val repoUrlState = rememberTextFieldState(initialText = prefilledUrl)
    val labelValid by remember(labelState) { derivedStateOf { labelState.text.isNotBlank() } }
    val urlError by remember(repoUrlState) {
        derivedStateOf {
            val raw = repoUrlState.text.toString()
            raw.isNotBlank() && !isValidRepoUrl(raw)
        }
    }
    val canInitGit by remember(repoUrlState) { derivedStateOf { repoUrlState.text.isBlank() } }
    val isGitHub by remember(repoUrlState) { derivedStateOf { isGitHubRepo(repoUrlState.text.toString()) } }
    var initGit by rememberSaveable { mutableStateOf(false) }
    var attemptedSubmit by rememberSaveable { mutableStateOf(false) }
    val latestOnClearError by rememberUpdatedState(onClearError)
    val labelFocus = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        withFrameNanos {}
        labelFocus.requestFocus()
    }

    LaunchedEffect(labelState, repoUrlState) {
        snapshotFlow { labelState.text.toString() to repoUrlState.text.toString() }
            .distinctUntilChanged()
            .drop(1)
            .collect { latestOnClearError() }
    }

    val labelError = attemptedSubmit && !labelValid

    val submit = {
        attemptedSubmit = true
        val labelText = labelState.text.toString().trim()
        val repoText = repoUrlState.text.toString().trim()
        if (labelText.isNotEmpty() && isValidRepoUrl(repoText) && !workspaceBusy) {
            onCreateWorkspace(
                labelText,
                repoText.takeIf { it.isNotEmpty() },
                repoText.isEmpty() && initGit,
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
                    if (isGitHub) {
                        Icon(
                            painter = painterResource(R.drawable.ic_github),
                            contentDescription = null,
                            tint = scheme.onSurfaceVariant,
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
            ListItem(
                headlineContent = {
                    Text(
                        text = "Start with an empty Git repo",
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (canInitGit) scheme.onSurface else colors.textTertiary
                    )
                },
                supportingContent = {
                    Text(
                        text = "Only when no repository is set",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textTertiary
                    )
                },
                trailingContent = {
                    Switch(
                        checked = canInitGit && initGit,
                        onCheckedChange = null,
                        enabled = canInitGit && !workspaceBusy
                    )
                },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier
                    .fillMaxWidth()
                    .toggleable(
                        value = canInitGit && initGit,
                        enabled = canInitGit && !workspaceBusy,
                        role = Role.Switch,
                        onValueChange = { initGit = it }
                    )
            )
            if (workspaceError != null) {
                OrchNotice(text = workspaceError, isError = true)
            }
            Spacer(Modifier.height(2.dp))
            OrchButton(
                text = if (workspaceBusy) "Creating…" else "Create workspace",
                onClick = submit,
                enabled = labelValid && !urlError,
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
    TextField(
        state = state,
        enabled = enabled,
        lineLimits = TextFieldLineLimits.SingleLine,
        textStyle = MaterialTheme.typography.bodyLarge,
        label = { Text(text = label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        placeholder = {
            Text(
                text = placeholder,
                style = MaterialTheme.typography.bodyLarge,
                color = colors.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        leadingIcon = leading,
        isError = errorText != null,
        supportingText = if (errorText != null) {
            { Text(text = errorText) }
        } else {
            null
        },
        keyboardOptions = keyboardOptions,
        onKeyboardAction = if (onSubmit != null) KeyboardActionHandler { onSubmit() } else null,
        shape = MaterialTheme.shapes.large,
        colors = orchTextFieldColors(colors.sheetContainer),
        modifier = modifier.fillMaxWidth()
    )
}
