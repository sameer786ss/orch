import org.jetbrains.kotlin.compose.compiler.gradle.ComposeFeatureFlag
import org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.kotlin.serialization)
}

kotlin {
  jvmToolchain(21)
  compilerOptions {
    jvmDefault.set(JvmDefaultMode.NO_COMPATIBILITY)
    freeCompilerArgs.addAll(
      "-Xlambdas=indy",
      "-Xbackend-threads=0",
    )
  }
}

@Suppress("DEPRECATION")
composeCompiler {
  featureFlags.addAll(
    ComposeFeatureFlag.OptimizeNonSkippingGroups,
    ComposeFeatureFlag.PausableComposition,
  )
}

android {
  namespace = "com.orch.app"
  compileSdk { version = release(37) }

  defaultConfig {
    applicationId = "com.orch.app"
    minSdk = 24
    targetSdk = 36
    versionCode = providers.environmentVariable("VERSION_CODE").orNull?.toIntOrNull() ?: 1_000_000
    versionName = providers.environmentVariable("VERSION_NAME").orNull ?: "1.0.1"

    val gcpFunctionsUrl = providers.environmentVariable("GCP_FUNCTIONS_URL").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("GCP_FUNCTIONS_URL is not set")
    buildConfigField("String", "GCP_FUNCTIONS_URL", "\"${gcpFunctionsUrl.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    buildConfigField("String", "ORCH_WEB_BASE_URL", "\"https://orch.live\"")
    buildConfigField("String", "ORCH_UPDATE_REPO", "\"sameer786ss/orch\"")
    buildConfigField("String", "ORCH_TERMS_URL", "\"https://orch.live/terms\"")
    buildConfigField("String", "ORCH_PRIVACY_URL", "\"https://orch.live/privacy\"")
    val sentryDsn = providers.environmentVariable("SENTRY_DSN_MOB").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("SENTRY_DSN_MOB is not set")
    buildConfigField("String", "SENTRY_DSN", "\"${sentryDsn.replace("\\", "\\\\").replace("\"", "\\\"")}\"")

    ndk {
      abiFilters += "arm64-v8a"
    }
  }

  signingConfigs {
    create("release") {
      providers.environmentVariable("KEYSTORE_PATH").orNull?.let { path ->
        storeFile = file(path)
        storePassword = providers.environmentVariable("STORE_PASSWORD").orNull
        keyAlias = providers.environmentVariable("KEY_ALIAS").orNull
        keyPassword = providers.environmentVariable("KEY_PASSWORD").orNull
      }
    }
  }

  buildTypes {
    release {
      isCrunchPngs = false
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      signingConfig = signingConfigs.getByName("release")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
}


dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.sentry.bom))
  implementation(libs.sentry.android)
  implementation(libs.sentry.compose.android)
  implementation(libs.sentry.okhttp)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.profileinstaller)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.material3)
  implementation(libs.composables.icons.codicons.android)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.okhttp)
  implementation(libs.jna) { artifact { type = "aar" } }
  implementation(libs.coil.compose)
  implementation(libs.coil.svg)
  implementation(libs.coil.network.okhttp)
  implementation(libs.markdown.renderer.m3)
  debugImplementation(libs.androidx.compose.ui.tooling)
}
