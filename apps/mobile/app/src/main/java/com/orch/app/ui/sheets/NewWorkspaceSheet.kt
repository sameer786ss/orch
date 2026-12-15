package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchTextField
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens

@Composable
fun NewWorkspaceSheet(
    workspaceBusy: Boolean,
    workspaceError: String?,
    onCreateWorkspace: (label: String, repoUrl: String?, initGit: Boolean) -> Unit,
    onClearError: () -> Unit,
    onDismiss: () -> Unit
) {
    var workspaceLabel by rememberSaveable { mutableStateOf("") }
    var repoUrl by rememberSaveable { mutableStateOf("") }
    var initGit by rememberSaveable { mutableStateOf(false) }

    val submit = {
        if (workspaceLabel.isNotBlank() && !workspaceBusy) {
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
                OrchBanner(text = err, isError = true)
            }

            OrchTextField(
                label = "Workspace name",
                value = workspaceLabel,
                onValueChange = {
                    workspaceLabel = it
                    onClearError()
                },
                placeholder = "e.g. my-app",
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Next
                )
            )

            OrchTextField(
                label = "Git repository URL (optional)",
                value = repoUrl,
                onValueChange = {
                    repoUrl = it
                    onClearError()
                },
                placeholder = "https://github.com/org/repo",
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Done
                ),
                keyboardActions = KeyboardActions(onDone = { submit() })
            )

            if (repoUrl.isBlank()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "Initialize empty Git repository",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Switch(
                        checked = initGit,
                        onCheckedChange = { initGit = it },
                    )
                }
            }

            Spacer(Modifier.height(4.dp))

            OrchPrimaryButton(
                text = "Create workspace",
                onClick = submit,
                enabled = workspaceLabel.isNotBlank(),
                loading = workspaceBusy,
                icon = Codicons.Add,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
