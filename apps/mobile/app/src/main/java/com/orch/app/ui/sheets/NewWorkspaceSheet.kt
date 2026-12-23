package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.core.net.toUri
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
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
    workspaceBusy: Boolean,
    workspaceError: String?,
    onCreateWorkspace: (label: String, repoUrl: String?, initGit: Boolean) -> Unit,
    onClearError: () -> Unit,
    onDismiss: () -> Unit
) {
    val workspaceLabelState = rememberTextFieldState()
    val repoUrlState = rememberTextFieldState()
    val workspaceLabel = workspaceLabelState.text.toString()
    val repoUrl = repoUrlState.text.toString()
    var initGit by rememberSaveable { mutableStateOf(false) }
    var attemptedSubmit by rememberSaveable { mutableStateOf(false) }
    val latestOnClearError by rememberUpdatedState(onClearError)

    LaunchedEffect(workspaceLabelState, repoUrlState) {
        snapshotFlow { workspaceLabelState.text.toString() to repoUrlState.text.toString() }
            .distinctUntilChanged()
            .drop(1)
            .collect { latestOnClearError() }
    }

    val labelError = attemptedSubmit && workspaceLabel.isBlank()
    val urlError = repoUrl.isNotBlank() && !isValidRepoUrl(repoUrl)

    val submit = {
        attemptedSubmit = true
        if (workspaceLabel.isNotBlank() && !urlError && !workspaceBusy) {
            onCreateWorkspace(
                workspaceLabel.trim(),
                repoUrl.trim().takeIf { it.isNotEmpty() },
                repoUrl.isBlank() && initGit,
            )
        }
    }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "New workspace",
            subtitle = "Create a cloud sandbox workspace",
            onClose = onDismiss
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(OrchDimens.SectionGap),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(OrchDimens.ScreenPadding)
        ) {
            workspaceError?.let { err ->
                OrchBanner(
                    text = err,
                    isError = true,
                    actionLabel = "Dismiss",
                    onAction = onClearError
                )
            }

            OutlinedTextField(
                state = workspaceLabelState,
                label = { Text("Workspace name") },
                enabled = !workspaceBusy,
                isError = labelError,
                lineLimits = TextFieldLineLimits.SingleLine,
                placeholder = { Text("e.g. my-app") },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Next
                ),
                modifier = Modifier.fillMaxWidth()
            )
            if (labelError) {
                Text(
                    text = "Enter a workspace name.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error
                )
            }

            OutlinedTextField(
                state = repoUrlState,
                label = { Text("Git repository URL (optional)") },
                enabled = !workspaceBusy,
                isError = urlError,
                lineLimits = TextFieldLineLimits.SingleLine,
                placeholder = { Text("https://github.com/org/repo") },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done
                ),
                onKeyboardAction = KeyboardActionHandler { submit() },
                modifier = Modifier.fillMaxWidth()
            )
            if (urlError) {
                Text(
                    text = "Enter a valid http or https URL.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error
                )
            }

            if (repoUrl.isBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                    modifier = Modifier
                        .fillMaxWidth()
                        .toggleable(
                            value = initGit,
                            enabled = !workspaceBusy,
                            role = Role.Switch,
                            onValueChange = { initGit = it }
                        )
                ) {
                    Text(
                        text = "Initialize empty Git repository",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f)
                    )
                    Switch(
                        checked = initGit,
                        enabled = !workspaceBusy,
                        onCheckedChange = null,
                    )
                }
            }

            Spacer(Modifier.height(OrchDimens.TightGap))

            OrchPrimaryButton(
                text = if (workspaceBusy) "Creating…" else "Create workspace",
                onClick = submit,
                enabled = workspaceLabel.isNotBlank() && !urlError,
                loading = workspaceBusy,
                icon = Codicons.Add,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
