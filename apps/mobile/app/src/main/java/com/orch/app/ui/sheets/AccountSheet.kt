package com.orch.app.ui.sheets

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import android.content.Intent
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.BuildConfig
import com.orch.app.protocol.OrchNetwork
import com.orch.app.ui.BudgetUi
import com.orch.app.ui.chat.label
import com.orch.app.ui.components.ConfirmContent
import com.orch.app.ui.components.OrchAvatar
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchWavyProgress
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.ThemeMode
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
fun AccountSheet(
    name: String?,
    email: String?,
    photoUrl: String?,
    budgetUi: BudgetUi,
    themeMode: ThemeMode,
    connectedConnectors: Int,
    onRetryBudget: () -> Unit,
    onOpenConnectors: () -> Unit,
    onThemeModeChange: (ThemeMode) -> Unit,
    onSignOut: () -> Unit,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    var appearance by rememberSaveable { mutableStateOf(false) }
    val scroll = rememberScrollState()
    val displayName = name?.trim()?.takeIf { it.isNotEmpty() } ?: "Signed in"
    val displayEmail = email?.trim()?.takeIf { it.isNotEmpty() }
    val webBase = OrchNetwork.webAppBaseUrl

    OrchSheet(onDismiss = onDismiss, dismissible = !confirmSignOut) { actions ->
        if (confirmSignOut) {
            BackHandler { confirmSignOut = false }
            ConfirmContent(
                title = "Sign out?",
                body = "You'll need to sign in again to see your workspaces and runs.",
                confirmLabel = stringResource(R.string.sign_out),
                glyph = Symbols.Logout,
                onConfirm = onSignOut,
                onDismiss = { confirmSignOut = false }
            )
            return@OrchSheet
        }
        if (appearance) {
            AppearanceContent(themeMode, onThemeModeChange, actions.close)
            return@OrchSheet
        }
        OrchSheetHeader(
            title = displayName,
            subtitle = displayEmail,
            onClose = actions.close,
            leading = {
                OrchAvatar(photoUrl = photoUrl, fallbackLabel = name ?: displayEmail, size = 56.dp)
            }
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(scroll)
        ) {
            Surface(
                shape = MaterialTheme.shapes.largeIncreased,
                color = MaterialTheme.colorScheme.surfaceContainer,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = OrchDimens.GroupGutter)
            ) {
                UsageBlock(budgetUi = budgetUi, onRetry = onRetryBudget)
            }
            Spacer(Modifier.height(12.dp))
            Column(
                verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = OrchDimens.GroupGutter)
            ) {
                val entries = listOf(
                    AccountAction(Symbols.Extension, "Connectors", if (connectedConnectors > 0) "$connectedConnectors on" else null) {
                        actions.finish(onOpenConnectors)
                    },
                    AccountAction(Symbols.Notifications, "Notifications", "Approvals, live progress") {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        )
                    },
                    AccountAction(Symbols.Palette, "Appearance", themeMode.label) { appearance = true },
                    AccountAction(Symbols.Logout, "Sign out", destructive = true) { confirmSignOut = true }
                )
                entries.forEachIndexed { index, entry -> AccountRow(entry, index, entries.size) }
            }
            Row(
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 10.dp, bottom = 8.dp)
            ) {
                Text(
                    text = "Orch ${BuildConfig.VERSION_NAME}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                FooterLink(label = "Terms", onClick = { openExternalUri(uriHandler, "$webBase/terms", area = "account", action = "open_terms") })
                FooterLink(label = "Privacy", onClick = { openExternalUri(uriHandler, "$webBase/privacy", area = "account", action = "open_privacy") })
            }
        }
    }
}

private data class AccountAction(
    val glyph: String,
    val title: String,
    val value: String? = null,
    val destructive: Boolean = false,
    val onClick: () -> Unit
)

@Composable
private fun AccountRow(entry: AccountAction, index: Int, count: Int) {
    val (glyph, title, value, destructive, onClick) = entry
    val showChevron = !destructive
    val scheme = MaterialTheme.colorScheme
    val tint = if (destructive) scheme.error else scheme.onSurfaceVariant
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index, count),
        leadingContent = {
            Symbol(glyph = glyph, contentDescription = null, size = 22.dp, tint = tint)
        },
        trailingContent = if (value != null || showChevron) {
            {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (value != null) {
                        Text(
                            text = value,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    if (showChevron) {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant, autoMirror = true)
                    }
                }
            }
        } else {
            null
        },
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            color = if (destructive) scheme.error else scheme.onSurface
        )
    }
}

@Composable
private fun FooterLink(label: String, onClick: () -> Unit) {
    Text(
        text = "  ·  $label",
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 6.dp)
    )
}

private fun resetDateLabel(monthStart: String): String? = runCatching {
    LocalDate.parse(monthStart.take(10))
        .plusMonths(1)
        .format(DateTimeFormatter.ofPattern("MMM d", Locale.getDefault()))
}.getOrNull()

@Composable
private fun UsageBlock(budgetUi: BudgetUi, onRetry: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val budget = budgetUi.budget
    Column(modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)) {
        if (budgetUi.error != null) {
            OrchNotice(text = budgetUi.error, isError = true, actionLabel = stringResource(R.string.retry), onAction = onRetry)
            Spacer(Modifier.height(8.dp))
        }
        Text(
            text = if (budgetUi.loading && budget != null) "Refreshing usage…" else "Usage this month",
            style = OrchTextStyles.SectionLabel,
            color = scheme.onSurfaceVariant
        )
        if (budget == null) {
            if (budgetUi.loading) {
                Box(contentAlignment = Alignment.CenterStart, modifier = Modifier.height(64.dp)) {
                    OrchLoader(size = 28.dp, color = scheme.primary)
                }
            }
            return@Column
        }
        val spent = budget.spentUsd.coerceAtLeast(0.0)
        val limit = budget.limitUsd.coerceAtLeast(0.0)
        val ratio = if (limit > 0) (spent / limit).toFloat().coerceIn(0f, 1f) else 0f
        val nearLimit = budget.exceeded || (limit > 0 && ratio > 0.9f)
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(top = 4.dp, bottom = 12.dp)
        ) {
            Text(
                text = String.format(Locale.US, "$%.2f", spent),
                style = MaterialTheme.typography.displayMedium,
                color = if (nearLimit) scheme.error else scheme.onSurface
            )
            if (limit > 0) {
                Text(
                    text = String.format(Locale.US, "of $%.2f", limit),
                    style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Normal),
                    color = scheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 6.dp)
                )
            }
        }
        if (limit > 0) {
            OrchWavyProgress(progress = ratio, color = if (nearLimit) scheme.error else scheme.primary)
        }
        Row(
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 12.dp)
        ) {
            Text(
                text = if (limit > 0) String.format(Locale.US, "$%.2f left", budget.remainingUsd.coerceAtLeast(0.0)) else "No monthly limit",
                style = MaterialTheme.typography.bodySmall,
                color = if (nearLimit) scheme.error else scheme.onSurfaceVariant
            )
            resetDateLabel(budget.monthStart)?.let { reset ->
                Text(text = "Resets $reset", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (budget.exceeded) {
            Spacer(Modifier.height(10.dp))
            OrchNotice(text = "Monthly usage limit reached. New runs start next period.", isError = true)
        }
    }
}

@Composable
private fun AppearanceContent(
    mode: ThemeMode,
    onSelect: (ThemeMode) -> Unit,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val entries = ThemeMode.entries
    OrchSheetHeader(title = "Appearance", onClose = onDismiss)
    Column(
        verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
        modifier = Modifier
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OrchDimens.GroupGutter)
            .selectableGroup()
    ) {
        entries.forEachIndexed { index, option ->
            val isSelected = option == mode
            SegmentedListItem(
                selected = isSelected,
                onClick = { onSelect(option) },
                shapes = ListItemDefaults.segmentedShapes(index, entries.size),
                supportingContent = if (option == ThemeMode.System) {
                    { Text(text = "Match your device", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant) }
                } else {
                    null
                },
                leadingContent = {
                    Symbol(
                        glyph = when (option) {
                            ThemeMode.System -> Symbols.Contrast
                            ThemeMode.Light -> Symbols.LightMode
                            ThemeMode.Dark -> Symbols.DarkMode
                        },
                        contentDescription = null,
                        size = 22.dp,
                        tint = scheme.onSurfaceVariant
                    )
                },
                trailingContent = {
                    RadioButton(selected = isSelected, onClick = null)
                },
            ) {
                Text(
                    text = option.label,
                    style = OrchTextStyles.RowTitle,
                    color = scheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
    Spacer(Modifier.height(8.dp))
}
