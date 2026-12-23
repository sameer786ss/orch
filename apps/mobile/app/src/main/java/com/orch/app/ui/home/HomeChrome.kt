package com.orch.app.ui.home

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.orch.app.R
import com.orch.app.ui.components.OrchAvatar
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.orchTopBarFade
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.delay

enum class HomeTab(val label: String, val glyph: String) {
    Runs("Runs", Symbols.Stacks),
    Workspaces("Workspaces", Symbols.DeployedCode),
    Connectors("Connectors", Symbols.Extension)
}

enum class LaunchAction { Type, Attach, Dictate }

@Immutable
data class UserIdentity(
    val name: String?,
    val email: String?,
    val photoUrl: String?
) {
    val label: String?
        get() = name?.trim()?.takeIf { it.isNotEmpty() } ?: email?.trim()?.takeIf { it.isNotEmpty() }
}

@Composable
fun rememberNowMillis(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                now = System.currentTimeMillis()
                delay(60_000L)
            }
        }
    }
    return now
}

@Composable
fun HomeTopBar(
    user: UserIdentity,
    onAccount: () -> Unit,
    modifier: Modifier = Modifier,
    leading: @Composable RowScope.() -> Unit = {},
    actions: @Composable RowScope.() -> Unit = {}
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .fillMaxWidth()
            .orchTopBarFade(OrchTheme.colors.background)
            .statusBarsPadding()
            .height(OrchDimens.BarHeight)
            .padding(horizontal = 14.dp)
    ) {
        Image(
            painter = painterResource(R.drawable.ic_orch_logo),
            contentDescription = stringResource(R.string.app_name),
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .padding(start = 6.dp, end = 4.dp)
                .size(30.dp)
        )
        leading()
        Spacer(Modifier.weight(1f))
        actions()
        OrchAvatar(
            photoUrl = user.photoUrl,
            fallbackLabel = user.label,
            modifier = Modifier
                .clip(CircleShape)
                .clickable(onClickLabel = "Account", role = Role.Button, onClick = onAccount)
                .semantics(mergeDescendants = true) { contentDescription = "Account" }
        )
    }
}

@Composable
fun LargeTitle(
    title: String,
    subtitle: AnnotatedString?,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 22.dp, end = 22.dp, top = 4.dp, bottom = 12.dp)
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.headlineMedium,
            color = colors.text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        if (subtitle != null) {
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = MaterialTheme.typography.labelLarge.fontSize),
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 3.dp)
            )
        }
    }
}

@Composable
fun BottomPill(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    onClickLabel: String? = null,
    content: @Composable RowScope.() -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp)
            .height(56.dp)
            .clip(CircleShape)
            .background(OrchTheme.colors.container)
            .then(
                if (onClick != null) {
                    Modifier.clickable(onClickLabel = onClickLabel, role = Role.Button, onClick = onClick)
                } else {
                    Modifier
                }
            )
            .padding(horizontal = 8.dp),
        content = content
    )
}

@Composable
fun LauncherPill(
    placeholder: String,
    onLaunch: (LaunchAction) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = OrchTheme.colors
    BottomPill(
        onClick = { onLaunch(LaunchAction.Type) },
        onClickLabel = "Start a run",
        modifier = modifier
    ) {
        OrchIconButton(
            glyph = Symbols.Add,
            contentDescription = "Add to run",
            onClick = { onLaunch(LaunchAction.Attach) },
            size = 40.dp,
            containerColor = Color.Transparent,
            contentColor = colors.textSecondary
        )
        Text(
            text = placeholder,
            style = MaterialTheme.typography.bodyLarge,
            color = colors.textTertiary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 4.dp)
        )
        OrchIconButton(
            glyph = Symbols.Mic,
            contentDescription = "Dictate a run",
            onClick = { onLaunch(LaunchAction.Dictate) },
            size = 40.dp,
            containerColor = Color.Transparent,
            contentColor = colors.textSecondary
        )
    }
}

@Composable
fun OrchTabBar(
    selected: HomeTab,
    onSelect: (HomeTab) -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        horizontalArrangement = Arrangement.SpaceAround,
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .height(58.dp)
            .padding(horizontal = 30.dp)
            .selectableGroup()
    ) {
        HomeTab.entries.forEach { tab ->
            TabItem(tab = tab, selected = tab == selected, onClick = { onSelect(tab) })
        }
    }
}

@Composable
private fun TabItem(tab: HomeTab, selected: Boolean, onClick: () -> Unit) {
    val colors = OrchTheme.colors
    val motion = MaterialTheme.motionScheme
    val background by animateColorAsState(
        targetValue = if (selected) colors.container else Color.Transparent,
        animationSpec = motion.fastEffectsSpec(),
        label = "tabBackground"
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .height(40.dp)
            .clip(CircleShape)
            .background(background)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = tab.label }
            .padding(horizontal = 13.dp)
    ) {
        Symbol(
            glyph = tab.glyph,
            contentDescription = null,
            size = 22.dp,
            tint = if (selected) colors.text else colors.textSecondary,
            filled = selected
        )
        AnimatedVisibility(
            visible = selected,
            enter = fadeIn(motion.fastEffectsSpec()) + expandHorizontally(motion.fastSpatialSpec()),
            exit = fadeOut(motion.fastEffectsSpec()) + shrinkHorizontally(motion.fastSpatialSpec())
        ) {
            Text(
                text = tab.label,
                style = MaterialTheme.typography.labelLarge.copy(fontSize = MaterialTheme.typography.labelMedium.fontSize),
                color = colors.text,
                maxLines = 1,
                modifier = Modifier.padding(start = 8.dp)
            )
        }
    }
}
