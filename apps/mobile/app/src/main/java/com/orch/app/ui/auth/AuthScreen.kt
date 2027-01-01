package com.orch.app.ui.auth

import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.model.clientConstants
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens

private data class Feature(val glyph: String, val text: String)

private val Features = listOf(
    Feature(Symbols.Checklist, "Follow every step of a thread as it happens"),
    Feature(Symbols.Shield, "Approve commands and answer questions from a notification"),
    Feature(Symbols.Terminal, "Open files and a terminal in any cloud workspace")
)

@Composable
fun AuthScreen(
    isLoading: Boolean,
    errorMessage: String?,
    onSignIn: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val uriHandler = LocalUriHandler.current
    val webBase = clientConstants.defaultWebAppUrl.trimEnd('/')
    val linkStyles = remember(scheme.onSurfaceVariant) {
        TextLinkStyles(style = SpanStyle(color = scheme.onSurfaceVariant, textDecoration = TextDecoration.Underline))
    }
    val consent = remember(webBase, linkStyles, uriHandler) {
        val terms = "$webBase/terms"
        val privacy = "$webBase/privacy"
        buildAnnotatedString {
            append("By continuing you agree to Orch's ")
            withLink(
                LinkAnnotation.Url(url = terms, styles = linkStyles) {
                    openExternalUri(uriHandler, terms, area = "auth", action = "open_legal_url")
                }
            ) { append("Terms of Service") }
            append(" and ")
            withLink(
                LinkAnnotation.Url(url = privacy, styles = linkStyles) {
                    openExternalUri(uriHandler, privacy, area = "auth", action = "open_legal_url")
                }
            ) { append("Privacy Policy") }
            append(".")
        }
    }

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 28.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.padding(top = 18.dp)
            ) {
                Image(
                    painter = painterResource(R.drawable.ic_orch_logo),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(34.dp)
                )
                Text(
                    text = stringResource(R.string.app_name),
                    style = MaterialTheme.typography.headlineSmall,
                    color = scheme.onSurface
                )
            }
            Spacer(Modifier.height(70.dp))
            Text(
                text = "Your cloud coding workspace, everywhere.",
                style = MaterialTheme.typography.displayMedium,
                color = scheme.onSurface
            )
            Text(
                text = "Start a conversation, approve commands and read the result from your phone. Agents keep working while you're away.",
                style = MaterialTheme.typography.bodyLarge,
                color = scheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 14.dp)
            )
            Column(
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.padding(top = 36.dp, bottom = 24.dp)
            ) {
                Features.forEach { feature ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Symbol(glyph = feature.glyph, contentDescription = null, size = 20.dp, tint = scheme.onPrimaryContainer)
                        Text(text = feature.text, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                    }
                }
            }
        }
        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, bottom = 16.dp)
        ) {
            val activeError = errorMessage?.takeIf { it.isNotBlank() }
            AnimatedVisibility(
                visible = activeError != null,
                enter = fadeIn(MaterialTheme.motionScheme.fastEffectsSpec()),
                exit = fadeOut(MaterialTheme.motionScheme.fastEffectsSpec())
            ) {
                if (activeError != null) {
                    OrchNotice(
                        text = activeError,
                        isError = true,
                        modifier = Modifier.padding(start = 4.dp, end = 4.dp, bottom = 12.dp)
                    )
                }
            }
            OrchButton(
                text = if (isLoading) "Signing in…" else "Continue with Google",
                onClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    onSignIn()
                },
                style = OrchButtonStyle.Inverse,
                loading = isLoading,
                leadingIcon = {
                    Image(
                        painter = painterResource(R.drawable.ic_google_logo),
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { if (isLoading) stateDescription = "Signing in" }
            )
            Text(
                text = consent,
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 14.dp)
            )
        }
    }
}
