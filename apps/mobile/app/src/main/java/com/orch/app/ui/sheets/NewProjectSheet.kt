package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchTextField
import com.orch.app.ui.theme.OrchDimens

@Composable
fun NewProjectSheet(
    projectBusy: Boolean,
    projectError: String?,
    onCreateProject: (name: String, path: String?, repoUrl: String?) -> Unit,
    onClearError: () -> Unit,
    onDismiss: () -> Unit
) {
    var projectName by rememberSaveable { mutableStateOf("") }
    var folderPath by rememberSaveable { mutableStateOf("") }
    var repoUrl by rememberSaveable { mutableStateOf("") }

    val submit = {
        if (projectName.isNotBlank() && !projectBusy) {
            onCreateProject(
                projectName.trim(),
                folderPath.trim().takeIf { it.isNotEmpty() },
                repoUrl.trim().takeIf { it.isNotEmpty() }
            )
        }
    }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "New project",
            subtitle = "Create a cloud workspace folder",
            onClose = onDismiss
        )

        Column(
            verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OrchDimens.ScreenPadding)
                .padding(top = OrchDimens.ItemGap, bottom = OrchDimens.ScreenPadding)
        ) {
            projectError?.let { err ->
                OrchBanner(text = err, isError = true)
            }

            OrchTextField(
                value = projectName,
                onValueChange = {
                    projectName = it
                    onClearError()
                },
                placeholder = "Project name (e.g. my-app)",
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Next
                )
            )

            OrchTextField(
                value = folderPath,
                onValueChange = { folderPath = it },
                placeholder = "Folder path in cloud sandbox (optional)",
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Next
                )
            )

            OrchTextField(
                value = repoUrl,
                onValueChange = { repoUrl = it },
                placeholder = "Git repository URL to clone or link (optional)",
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    imeAction = ImeAction.Done
                ),
                keyboardActions = KeyboardActions(onDone = { submit() })
            )

            Spacer(Modifier.height(4.dp))

            OrchPrimaryButton(
                text = "Create project",
                onClick = submit,
                enabled = projectName.isNotBlank(),
                loading = projectBusy,
                icon = Icons.Outlined.Add,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}
