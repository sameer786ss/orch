package com.orch.app.ui.components

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.KeyboardActionHandler
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols

@Composable
fun RequestInitialFocus(requester: FocusRequester, enabled: Boolean = true) {
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val active = enabled &&
        lifecycleState.isAtLeast(Lifecycle.State.RESUMED) &&
        LocalWindowInfo.current.isWindowFocused
    var requested by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(active, requester) {
        if (active && !requested) requested = requester.requestFocus()
    }
}

@Composable
fun OrchSearchField(
    state: TextFieldState,
    placeholder: String,
    modifier: Modifier = Modifier,
    focusRequester: FocusRequester? = null,
    onSubmit: (() -> Unit)? = null
) {
    val isEmpty by remember(state) { derivedStateOf { state.text.isEmpty() } }
    OrchField(
        state = state,
        placeholder = placeholder,
        leading = { Symbol(Symbols.Search, contentDescription = null, size = 20.dp) },
        trailing = if (!isEmpty) {
            {
                OrchIconButton(
                    glyph = Symbols.Close,
                    contentDescription = stringResource(R.string.clear_search),
                    onClick = { state.clearText() },
                    tone = IconTone.Standard
                )
            }
        } else null,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        onSubmit = onSubmit,
        modifier = if (focusRequester != null) modifier.focusRequester(focusRequester) else modifier
    )
}

@Composable
fun OrchField(
    state: TextFieldState,
    placeholder: String,
    keyboardOptions: KeyboardOptions,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    label: String? = null,
    errorText: String? = null,
    lineLimits: TextFieldLineLimits = TextFieldLineLimits.SingleLine,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    onSubmit: (() -> Unit)? = null
) {
    TextField(
        state = state,
        enabled = enabled,
        lineLimits = lineLimits,
        label = if (label != null) { { Text(label) } } else null,
        placeholder = { Text(placeholder, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = leading,
        trailingIcon = trailing,
        isError = errorText != null,
        supportingText = if (errorText != null) { { Text(errorText) } } else null,
        keyboardOptions = keyboardOptions,
        onKeyboardAction = if (onSubmit != null) KeyboardActionHandler { onSubmit() } else null,
        shape = TextFieldDefaults.roundedShape,
        colors = TextFieldDefaults.tonalColors(),
        modifier = modifier.fillMaxWidth()
    )
}
