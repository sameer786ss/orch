import org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.kotlin.serialization)
  alias(libs.plugins.sentry.gradle)
}

kotlin {
  jvmToolchain(21)
  compilerOptions {
    jvmDefault.set(JvmDefaultMode.NO_COMPATIBILITY)
    freeCompilerArgs.addAll(
      "-Xlambdas=indy",
    )
  }
}

android {
  namespace = "com.orch.app"
  compileSdk { version = release(37) }

  defaultConfig {
    applicationId = "com.orch.app"
    minSdk = 31
    targetSdk = 37
    versionCode = providers.environmentVariable("VERSION_CODE").orNull?.toIntOrNull() ?: 1_001_000
    versionName = providers.environmentVariable("VERSION_NAME").orNull ?: "1.1.0"

    val sentryDsn = providers.environmentVariable("SENTRY_DSN").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("SENTRY_DSN is not set")
    buildConfigField("String", "SENTRY_DSN", "\"${sentryDsn.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    val firebaseApiKey = providers.environmentVariable("FIREBASE_API_KEY").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("FIREBASE_API_KEY is not set")
    val firebaseProjectId = providers.environmentVariable("FIREBASE_PROJECT_ID").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("FIREBASE_PROJECT_ID is not set")
    val firebaseAppId = providers.environmentVariable("FIREBASE_APP_ID").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("FIREBASE_APP_ID is not set")
    val firebaseMessagingSenderId = providers.environmentVariable("FIREBASE_MESSAGING_SENDER_ID").orNull?.trim()?.takeIf { it.isNotEmpty() }
      ?: error("FIREBASE_MESSAGING_SENDER_ID is not set")
    buildConfigField("String", "FIREBASE_API_KEY", "\"${firebaseApiKey.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    buildConfigField("String", "FIREBASE_PROJECT_ID", "\"${firebaseProjectId.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    buildConfigField("String", "FIREBASE_APP_ID", "\"${firebaseAppId.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    buildConfigField("String", "FIREBASE_MESSAGING_SENDER_ID", "\"${firebaseMessagingSenderId.replace("\\", "\\\\").replace("\"", "\\\"")}\"")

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

sentry {
  val hasSentryAuth = providers.environmentVariable("SENTRY_AUTH_TOKEN").orNull?.isNotBlank() == true
  ignoredBuildTypes.set(setOf("debug"))
  org.set(providers.environmentVariable("SENTRY_ORG"))
  projectName.set(providers.environmentVariable("SENTRY_PROJECT"))
  authToken.set(providers.environmentVariable("SENTRY_AUTH_TOKEN"))
  uploadNativeSymbols.set(hasSentryAuth)
  includeSourceContext.set(hasSentryAuth)
  includeDependenciesReport.set(true)
  autoInstallation {
    enabled.set(false)
  }
  tracingInstrumentation {
    enabled.set(false)
  }
  telemetry.set(false)
}

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.sentry.bom))
  implementation(libs.sentry.android)
  implementation(libs.sentry.okhttp)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.fragment)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.material3.adaptive)
  implementation(libs.androidx.window.core)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.androidx.navigation.compose)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.okhttp)
  implementation(libs.coil.compose)
  implementation(libs.coil.svg)
  implementation(libs.coil.network.okhttp)
  implementation(libs.telephoto.zoomable.image.coil3)
  implementation(libs.markdown.renderer.m3)
  implementation(libs.connectbot.termlib)
  implementation(platform(libs.firebase.bom))
  implementation(libs.firebase.auth)
  implementation(libs.firebase.messaging)
  implementation(libs.jna) {
    artifact {
      type = "aar"
    }
  }
  debugImplementation(libs.androidx.compose.ui.tooling)
}
