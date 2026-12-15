@file:OptIn(ExperimentalSerializationApi::class)

package com.orch.app.protocol

import com.orch.app.protocol.model.HealthStatus
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.ViewerKind
import com.orch.app.protocol.model.WebSearchTopic
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.contextual

object OrchConstants {
    const val DEFAULT_CLOUD_API_URL = "https://api.orch.live"
    const val DEFAULT_WEB_APP_URL = "https://orch.live"
    const val ORCH_AGENT_CONTROLLER_ID = "orch"
    const val CLOUD_SCRATCH_WORKSPACE = "cloud://scratch"
    const val LOCAL_SCRATCH_WORKSPACE = "local://scratch"
    const val MAX_ATTACHMENT_SOURCE_BYTES = 20971520L
    const val MAX_TEXT_FILE_BYTES = 2097152L
    const val MAX_ATTACHMENT_TOTAL_BYTES = 26214400L
    const val OM_OBSERVATION_TOKENS = 24000L
    const val OM_REFLECTION_TOKENS = 40000L
    const val DEFAULT_MODEL_ID = "nvidia/nemotron-3.5-super-vl-120b-a12b"
    val DEFAULT_THINKING_LEVEL: ThinkingLevel = ThinkingLevel.MEDIUM
    val RASTER_EXTENSIONS: Set<String> = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff")
    val IMAGE_VIEWER_EXTENSIONS: Set<String> = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff", "heic", "heif", "avif", "svg")
    val VIDEO_EXTENSIONS: Set<String> = setOf("mp4", "webm", "mov", "avi", "mkv", "m4v")
    val AUDIO_EXTENSIONS: Set<String> = setOf("mp3", "wav", "flac", "aac", "m4a", "opus")
    val MARKDOWN_EXTENSIONS: Set<String> = setOf("md", "markdown", "mdown", "mkdn", "mdx")
    val PDF_EXTENSIONS: Set<String> = setOf("pdf")
    val BINARY_EXTENSIONS: Set<String> = setOf("zip", "tar", "gz", "bz2", "7z", "rar", "wasm", "ttf", "otf", "woff", "woff2", "db", "sqlite", "sqlite3", "bin", "exe", "dll", "so", "dylib", "docx", "xlsx", "pptx")
}

val OrchJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
    serializersModule = SerializersModule {
        contextual(ThinkingLevel.serializer())
        contextual(ViewerKind.serializer())
        contextual(HealthStatus.serializer())
        contextual(WebSearchTopic.serializer())
        contextual(JsonElement.serializer())
    }
}
