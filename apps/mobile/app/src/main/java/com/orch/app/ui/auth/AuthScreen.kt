package com.orch.app.ui.auth

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import com.orch.app.BuildConfig
import com.orch.app.R
import com.orch.app.data.OrchSentry
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.icons.CodiconLoading
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.obsidianAmbientBackdrop
import com.orch.app.ui.theme.obsidianGlass
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import java.util.Locale

@Composable
fun AuthScreen(
    isLoading: Boolean,
    errorMessage: String?,
    onSignIn: () -> Unit
) {
    val haptics = LocalHapticFeedback.current
    val uriHandler = LocalUriHandler.current
    val termsUrl = BuildConfig.ORCH_TERMS_URL
    val privacyUrl = BuildConfig.ORCH_PRIVACY_URL
    val hazeState = rememberHazeState()
    var lastError by remember { mutableStateOf("") }
    if (!errorMessage.isNullOrBlank()) {
        lastError = errorMessage
    }

    Box(modifier = Modifier.fillMaxSize()) {
        val glassHighlight = OrchTheme.colors.glassHighlight
        Box(
            modifier = Modifier
                .fillMaxSize()
                .hazeSource(state = hazeState)
                .obsidianAmbientBackdrop(intensity = 0.75f)
                .drawWithCache {
                    val w = size.width
                    val h = size.height
                    val focalCenter = Offset(x = w * 0.50f, y = h * 0.34f)
                    val fadeRadius = size.maxDimension * 0.58f
                    val step = 36.dp.toPx()
                    val dotRadius = 1.dp.toPx()
                    val dots = ArrayList<Pair<Offset, Color>>()
                    var y = step * 0.5f
                    while (y < h) {
                        var x = step * 0.5f
                        while (x < w) {
                            val dist = Offset(x - focalCenter.x, y - focalCenter.y).getDistance()
                            val proximity = (1f - (dist / fadeRadius)).coerceIn(0f, 1f)
                            if (proximity > 0.05f) {
                                dots.add(Offset(x, y) to glassHighlight.copy(alpha = 0.06f * proximity))
                            }
                            x += step
                        }
                        y += step
                    }
                    onDrawBehind {
                        for ((center, color) in dots) {
                            drawCircle(color = color, radius = dotRadius, center = center)
                        }
                    }
                }
        )

        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = maxHeight)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp, vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.SpaceBetween
            ) {
                Spacer(modifier = Modifier.height(OrchDimens.SectionGap))

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .widthIn(max = 420.dp)
                        .padding(vertical = 24.dp)
                ) {
                    Image(
                        painter = painterResource(id = R.drawable.ic_orch_logo),
                        contentDescription = stringResource(R.string.app_name),
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.size(OrchDimens.BrandLogoSize)
                    )

                    Spacer(modifier = Modifier.height(26.dp))

                    Text(
                        text = stringResource(R.string.app_name),
                        style = MaterialTheme.typography.displaySmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        textAlign = TextAlign.Center
                    )

                    Spacer(modifier = Modifier.height(10.dp))

                    Text(
                        text = "Your cloud coding workspace, everywhere.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .widthIn(max = 420.dp)
                        .fillMaxWidth()
                ) {
                    AnimatedVisibility(
                        visible = !errorMessage.isNullOrBlank(),
                        enter = OrchMotion.DisclosureEnter,
                        exit = OrchMotion.DisclosureExit
                    ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            if (lastError.isNotBlank()) {
                                OrchBanner(text = lastError, isError = true)
                                Spacer(modifier = Modifier.height(OrchDimens.ScreenPadding))
                            }
                        }
                    }

                    val interactionSource = remember { MutableInteractionSource() }
                    val pressed by interactionSource.collectIsPressedAsState()
                    val scale by animateFloatAsState(
                        targetValue = if (pressed && !isLoading) 0.975f else 1f,
                        animationSpec = OrchMotion.SnappyFloat,
                        label = "signInScale"
                    )
                    val buttonTextStyle = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)

                    Surface(
                        onClick = {
                            haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                            onSignIn()
                        },
                        enabled = !isLoading,
                        interactionSource = interactionSource,
                        shape = CircleShape,
                        color = Color.Transparent,
                        modifier = Modifier
                            .fillMaxWidth()
                            .scale(scale)
                            .height(OrchDimens.ButtonHeight)
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                tintAlpha = 0.16f,
                                strongBorder = true
                            )
                            .semantics {
                                if (isLoading) stateDescription = "Signing in"
                            }
                            .testTag("google_sign_in_button")
                    ) {
                        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                            AnimatedContent(
                                targetState = isLoading,
                                transitionSpec = {
                                    fadeIn(tween(180)) togetherWith fadeOut(tween(140))
                                },
                                label = "signInContent"
                            ) { loading ->
                                if (loading) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.Center
                                    ) {
                                        CodiconLoading(
                                            size = 18.dp,
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                        Spacer(modifier = Modifier.width(10.dp))
                                        Text(
                                            text = "Signing in…",
                                            style = buttonTextStyle,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                } else {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.Center
                                    ) {
                                        Image(
                                            painter = painterResource(id = R.drawable.ic_google_logo),
                                            contentDescription = null,
                                            modifier = Modifier.size(20.dp)
                                        )
                                        Spacer(modifier = Modifier.width(12.dp))
                                        Text(
                                            text = stringResource(R.string.sign_in_with_google),
                                            style = buttonTextStyle,
                                            color = MaterialTheme.colorScheme.onSurface
                                        )
                                    }
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(20.dp))

                    val primaryColor = MaterialTheme.colorScheme.primary
                    val linkStyles = remember(primaryColor) {
                        TextLinkStyles(
                            style = SpanStyle(
                                color = primaryColor,
                                textDecoration = TextDecoration.Underline,
                                fontWeight = FontWeight.Medium
                            )
                        )
                    }
                    val annotatedConsent = remember(termsUrl, privacyUrl, linkStyles, uriHandler) {
                        val openUrl: (String) -> Unit = { url ->
                            val scheme = runCatching { url.toUri().scheme?.lowercase(Locale.ROOT) }.getOrNull()
                            if (scheme == "https" || scheme == "http") {
                                runCatching { uriHandler.openUri(url) }.onFailure { err ->
                                    OrchSentry.captureError(err, area = "auth", action = "open_legal_url")
                                }
                            }
                        }
                        buildAnnotatedString {
                            append("By continuing, you agree to Orch's ")
                            withLink(LinkAnnotation.Url(url = termsUrl, styles = linkStyles, linkInteractionListener = { openUrl(termsUrl) })) {
                                append("Terms of Service")
                            }
                            append(" and ")
                            withLink(LinkAnnotation.Url(url = privacyUrl, styles = linkStyles, linkInteractionListener = { openUrl(privacyUrl) })) {
                                append("Privacy Policy")
                            }
                            append(".")
                        }
                    }

                    Text(
                        text = annotatedConsent,
                        style = MaterialTheme.typography.bodySmall.copy(
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("legal_consent_text")
                    )
                }
            }
        }
    }
}
