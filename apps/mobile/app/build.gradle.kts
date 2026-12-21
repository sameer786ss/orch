import org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.kotlin.compose)
  alias(libs.plugins.kotlin.serialization)
  alias(libs.plugins.openapi.generator)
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
    targetSdk = 36
    versionCode = providers.environmentVariable("VERSION_CODE").orNull?.toIntOrNull() ?: 1_001_000
    versionName = providers.environmentVariable("VERSION_NAME").orNull ?: "1.1.0"

    buildConfigField("String", "CLOUD_API_URL", "\"https://api.orch.live\"")
    buildConfigField("String", "ORCH_WEB_BASE_URL", "\"https://orch.live\"")
    buildConfigField("String", "ORCH_TERMS_URL", "\"https://orch.live/terms\"")
    buildConfigField("String", "ORCH_PRIVACY_URL", "\"https://orch.live/privacy\"")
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
  sourceSets {
    named("main") {
      kotlin.directories.add("${layout.buildDirectory.get().asFile}/generated/openapi/src/main/kotlin")
    }
  }
  dependenciesInfo {
    includeInApk = false
    includeInBundle = true
  }
}

sentry {
  ignoredBuildTypes.set(setOf("debug"))
  org.set(providers.environmentVariable("SENTRY_ORG"))
  projectName.set(providers.environmentVariable("SENTRY_PROJECT"))
  authToken.set(providers.environmentVariable("SENTRY_AUTH_TOKEN"))
  includeProguardMapping.set(true)
  autoUploadProguardMapping.set(
    providers.environmentVariable("SENTRY_AUTH_TOKEN").map { it.isNotBlank() }.orElse(false)
  )
  uploadNativeSymbols.set(false)
  includeSourceContext.set(false)
  includeDependenciesReport.set(false)
  autoInstallation {
    enabled.set(false)
  }
  tracingInstrumentation {
    enabled.set(false)
  }
  telemetry.set(false)
}

openApiGenerate {
  generatorName.set("kotlin")
  library.set("jvm-ktor")
  inputSpec.set("${rootProject.projectDir}/../../packages/protocol/openapi.json")
  outputDir.set("${layout.buildDirectory.get().asFile}/generated/openapi")
  cleanupOutput.set(true)
  packageName.set("com.orch.app.protocol")
  modelPackage.set("com.orch.app.protocol.model")
  generateApiTests.set(false)
  generateModelTests.set(false)
  generateApiDocumentation.set(false)
  generateModelDocumentation.set(false)
  globalProperties.set(
    mapOf(
      "models" to "",
      "modelDocs" to "false",
      "modelTests" to "false"
    )
  )
  configOptions.set(
    mapOf(
      "serializationLibrary" to "kotlinx_serialization",
      "enumPropertyNaming" to "UPPERCASE",
      "omitGradleWrapper" to "true",
      "dateLibrary" to "string"
    )
  )
  typeMappings.putAll(
    mapOf(
      "integer" to "kotlin.Long",
      "number" to "kotlin.Double",
      "decimal" to "kotlin.Double",
      "URI" to "kotlin.String",
      "uri" to "kotlin.String",
      "AnyType" to "JsonElement",
      "object" to "JsonElement"
    )
  )
  importMappings.putAll(
    mapOf(
      "JsonElement" to "kotlinx.serialization.json.JsonElement"
    )
  )
  schemaMappings.putAll(
    mapOf(
      "UserEvent" to "com.orch.app.protocol.UserEvent",
      "TimelineBlock" to "com.orch.app.protocol.TimelineBlock",
      "WorkedItem" to "com.orch.app.protocol.WorkedItem",
      "Interaction" to "com.orch.app.protocol.Interaction",
      "TerminalClientFrame" to "com.orch.app.protocol.TerminalClientFrame",
      "TerminalServerFrame" to "com.orch.app.protocol.TerminalServerFrame"
    )
  )
}

tasks.configureEach {
  if (name == "preBuild") {
    dependsOn("openApiGenerate")
  }
}

tasks.withType<KotlinCompile>().configureEach {
  dependsOn("openApiGenerate")
}


dependencies {
  implementation(platform(libs.androidx.compose.bom))
  implementation(platform(libs.sentry.bom))
  implementation(libs.sentry.android)
  implementation(libs.sentry.okhttp)
  implementation(libs.sentry.compose.android)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.fragment)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.material3.adaptive)
  implementation(libs.androidx.window.core)
  implementation(libs.androidx.pdf.compose)
  implementation(libs.androidx.pdf.viewer)
  implementation(libs.androidx.pdf.document.service)
  implementation(libs.androidx.datastore.preferences)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)
  implementation(libs.kotlinx.coroutines.android)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.ktor.client.core)
  implementation(libs.ktor.client.okhttp)
  implementation(libs.ktor.client.auth)
  implementation(libs.ktor.client.content.negotiation)
  implementation(libs.ktor.serialization.kotlinx.json)
  implementation(libs.ktor.client.websockets)
  implementation(libs.okhttp)
  implementation(libs.coil.compose)
  implementation(libs.coil.gif)
  implementation(libs.coil.svg)
  implementation(libs.coil.network.okhttp)
  implementation(libs.telephoto.zoomable.image.coil3)
  implementation(libs.markdown.renderer.m3)
  implementation(libs.connectbot.termlib)
  implementation(platform(libs.firebase.bom))
  implementation(libs.firebase.auth)
  implementation(libs.firebase.messaging)
  implementation(libs.haze)
  implementation(libs.haze.blur)
  implementation(libs.haze.glass)
  debugImplementation(libs.androidx.compose.ui.tooling)
}
