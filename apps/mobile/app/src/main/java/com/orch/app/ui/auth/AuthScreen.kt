package com.orch.app.ui.auth

import android.content.Context
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import com.orch.app.BuildConfig
import com.orch.app.R
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchBackground
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchIceSubtle
import com.orch.app.ui.theme.OrchIceTint
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchObsidianGlow
import com.orch.app.ui.theme.OrchRunningPulse
import com.orch.app.ui.theme.obsidianGlass
import dev.chrisbanes.haze.glass.hazeGlassContainer
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

@Composable
fun AuthScreen(
    isLoading: Boolean,
    errorMessage: String?,
    onSignIn: (Context) -> Unit
) {
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val termsUrl = BuildConfig.ORCH_TERMS_URL
    val privacyUrl = BuildConfig.ORCH_PRIVACY_URL
    val hazeState = rememberHazeState()

    var showBrand by remember { mutableStateOf(false) }
    var showPills by remember { mutableStateOf(false) }
    var showAction by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        showBrand = true
        delay(110)
        showPills = true
        delay(110)
        showAction = true
    }

    val ambient = rememberInfiniteTransition(label = "authAmbient")
    val orbitPhase by ambient.animateFloat(
        initialValue = 0f,
        targetValue = (2.0 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 14_000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "orbitPhase"
    )
    val haloBreath by ambient.animateFloat(
        initialValue = 0.88f,
        targetValue = 1.08f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 4_200, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "haloBreath"
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(OrchBackground)
    ) {
        // Living obsidian + cool silver-ice aurora field as real Haze glass source
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .hazeSource(state = hazeState)
        ) {
            drawRect(color = OrchBackground)

            val w = size.width
            val h = size.height
            val primaryCenter = Offset(
                x = w * (0.50f + 0.16f * cos(orbitPhase)),
                y = h * (0.28f + 0.06f * sin(orbitPhase))
            )
            val primaryRadius = size.maxDimension * 0.62f * haloBreath
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        OrchIceSubtle.copy(alpha = 0.22f),
                        OrchObsidianGlow.copy(alpha = 0.42f),
                        Color.Transparent
                    ),
                    center = primaryCenter,
                    radius = primaryRadius
                ),
                radius = primaryRadius,
                center = primaryCenter
            )

            val secondaryCenter = Offset(
                x = w * (0.48f - 0.22f * sin(orbitPhase * 0.7f)),
                y = h * (0.74f + 0.05f * cos(orbitPhase))
            )
            val secondaryRadius = size.maxDimension * 0.52f
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        OrchRunningPulse.copy(alpha = 0.11f),
                        OrchObsidianGlow.copy(alpha = 0.28f),
                        Color.Transparent
                    ),
                    center = secondaryCenter,
                    radius = secondaryRadius
                ),
                radius = secondaryRadius,
                center = secondaryCenter
            )

            // Subtle architectural specular dot matrix
            val step = 36.dp.toPx()
            val dotRadius = 1.dp.toPx()
            var y = step * 0.5f
            while (y < h) {
                var x = step * 0.5f
                while (x < w) {
                    val dist = Offset(x - primaryCenter.x, y - primaryCenter.y).getDistance()
                    val proximity = (1f - (dist / (size.maxDimension * 0.55f))).coerceIn(0f, 1f)
                    if (proximity > 0.05f) {
                        drawCircle(
                            color = OrchIceTint.copy(alpha = 0.06f * proximity),
                            radius = dotRadius,
                            center = Offset(x, y)
                        )
                    }
                    x += step
                }
                y += step
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 24.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween
        ) {
            Spacer(modifier = Modifier.height(16.dp))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.widthIn(max = 420.dp)
            ) {
                AnimatedVisibility(
                    visible = showBrand,
                    enter = fadeIn(tween(420, easing = FastOutSlowInEasing)) +
                        scaleIn(initialScale = 0.88f, animationSpec = OrchMotion.GentleFloat)
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(contentAlignment = Alignment.Center) {
                            Box(
                                modifier = Modifier
                                    .size(124.dp)
                                    .scale(haloBreath)
                                    .background(
                                        brush = Brush.radialGradient(
                                            colors = listOf(
                                                OrchIceTint.copy(alpha = 0.16f),
                                                Color.Transparent
                                            )
                                        ),
                                        shape = CircleShape
                                    )
                            )
                            Box(
                                contentAlignment = Alignment.Center,
                                modifier = Modifier
                                    .size(88.dp)
                                    .obsidianGlass(
                                        hazeState = hazeState,
                                        shape = RoundedCornerShape(26.dp),
                                        tintAlpha = 0.14f,
                                        borderTopAlpha = 0.34f
                                    )
                            ) {
                                Image(
                                    painter = painterResource(id = R.drawable.ic_orch_logo),
                                    contentDescription = stringResource(R.string.app_name),
                                    contentScale = ContentScale.Fit,
                                    modifier = Modifier.size(52.dp)
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(26.dp))

                        Text(
                            text = stringResource(R.string.app_name),
                            style = MaterialTheme.typography.displaySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            fontWeight = FontWeight.SemiBold,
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
                }

                Spacer(modifier = Modifier.height(24.dp))

                AnimatedVisibility(
                    visible = showPills,
                    enter = fadeIn(tween(380, easing = FastOutSlowInEasing)) +
                        slideInVertically(animationSpec = OrchMotion.GentleOffset) { it / 3 }
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.hazeGlassContainer(mergeDistance = 12.dp)
                    ) {
                        FeatureGlassPill(hazeState = hazeState, icon = Codicons.Terminal, label = "Cloud Shell")
                        FeatureGlassPill(hazeState = hazeState, icon = Codicons.Diff, label = "Live Diffs")
                        FeatureGlassPill(hazeState = hazeState, icon = Codicons.Extensions, label = "Connectors")
                    }
                }
            }

            AnimatedVisibility(
                visible = showAction,
                enter = fadeIn(tween(420, easing = FastOutSlowInEasing)) +
                    slideInVertically(animationSpec = OrchMotion.GentleOffset) { it / 4 }
            ) {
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
                            errorMessage?.let { message ->
                                OrchBanner(text = message, isError = true)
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

                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .scale(scale)
                            .height(54.dp)
                            .minimumInteractiveComponentSize()
                            .obsidianGlass(
                                hazeState = hazeState,
                                shape = CircleShape,
                                tintAlpha = 0.16f,
                                borderTopAlpha = 0.36f
                            )
                            .clickable(
                                interactionSource = interactionSource,
                                indication = null,
                                enabled = !isLoading
                            ) {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                onSignIn(context)
                            }
                            .testTag("google_sign_in_button")
                    ) {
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
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(18.dp),
                                        color = MaterialTheme.colorScheme.primary,
                                        strokeWidth = 2.dp
                                    )
                                    Text(
                                        text = "Signing in…",
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.onSurface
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
                                        style = MaterialTheme.typography.titleMedium,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(20.dp))

                    val linkStyles = TextLinkStyles(
                        style = SpanStyle(
                            color = MaterialTheme.colorScheme.primary,
                            textDecoration = TextDecoration.Underline,
                            fontWeight = FontWeight.Medium
                        )
                    )
                    val annotatedConsent = buildAnnotatedString {
                        append("By continuing, you agree to Orch's ")
                        withLink(LinkAnnotation.Url(url = termsUrl, styles = linkStyles)) {
                            append("Terms of Service")
                        }
                        append(" and ")
                        withLink(LinkAnnotation.Url(url = privacyUrl, styles = linkStyles)) {
                            append("Privacy Policy")
                        }
                        append(".")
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

@Composable
private fun FeatureGlassPill(
    hazeState: dev.chrisbanes.haze.HazeState,
    icon: String,
    label: String
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        modifier = Modifier
            .obsidianGlass(
                hazeState = hazeState,
                shape = CircleShape,
                clear = true,
                tintAlpha = 0.08f,
                borderTopAlpha = 0.22f
            )
            .padding(horizontal = 10.dp, vertical = 6.dp)
    ) {
        Codicon(
            glyph = icon,
            contentDescription = null,
            tint = OrchIceTint.copy(alpha = 0.85f),
            size = 13.dp
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
