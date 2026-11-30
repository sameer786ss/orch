plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.kotlin.serialization)
  alias(libs.plugins.google.services)
}

kotlin {
  jvmToolchain(21)
}

android {
  namespace = "com.orch.app"
  compileSdk { version = release(36) { minorApiLevel = 1 } }

  defaultConfig {
    applicationId = "com.orch.app"
    minSdk = 24
    targetSdk = 36
    versionCode = providers.environmentVariable("VERSION_CODE").orNull?.toIntOrNull() ?: 1_000_000
    versionName = providers.environmentVariable("VERSION_NAME").orNull ?: "1.0.0"

    buildConfigField("String", "ORCH_API_BASE_URL", "\"https://orchapi.duckdns.org\"")
    buildConfigField("String", "ORCH_UPDATE_REPO", "\"sameer786ss/orch\"")
    buildConfigField("String", "ORCH_TERMS_URL", "\"https://orch.live/terms\"")
    buildConfigField("String", "ORCH_PRIVACY_URL", "\"https://orch.live/privacy\"")
    val sentryDsn = providers.environmentVariable("SENTRY_DSN_MOB").orNull?.trim().orEmpty()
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

val rustlsVerifierVersion = providers.fileContents(layout.projectDirectory.file("../../../Cargo.lock"))
  .asText.map { lockfile ->
    val version = Regex("(?m)^name = \"rustls-platform-verifier-android\"\\r?\\nversion = \"([^\"]+)\"")
    version.find(lockfile)?.groupValues?.get(1)
      ?: error("rustls-platform-verifier-android is missing from Cargo.lock")
  }

dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.firebase.bom))
  implementation(platform(libs.sentry.bom))
  implementation(libs.sentry.android)
  implementation(libs.sentry.okhttp)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.material.icons.core)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.coroutines.play.services)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.okhttp)
  implementation(libs.jna) { artifact { type = "aar" } }
  implementation(rustlsVerifierVersion.map { "org.rustls:rustls-platform-verifier:$it" })
  implementation(libs.coil.compose)
  implementation(libs.coil.svg)
  implementation(libs.coil.network.okhttp)
  implementation(libs.markdown.renderer.m3)
  implementation(libs.firebase.auth)
  implementation(libs.androidx.credentials)
  implementation(libs.androidx.credentials.play.services)
  implementation(libs.googleid)
  debugImplementation(libs.androidx.compose.ui.tooling)
}
