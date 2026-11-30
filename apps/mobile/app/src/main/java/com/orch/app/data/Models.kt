package com.orch.app.data

import androidx.compose.runtime.Immutable

@Immutable
data class ModelInfo(
    val id: String,
    val name: String,
    val provider: String = "",
    val contextWindow: Long = 0,
    val maxTokens: Long = 0,
    val capabilities: List<String> = emptyList(),
    val badge: String? = null,
    val thinkingEfforts: List<String> = emptyList()
) {
    val defaultThinkingEffort: String get() = thinkingEfforts.firstOrNull() ?: "low"
}

@Immutable
data class ClientLimits(
    val maxAttachmentTotalBytes: Long,
    val maxAttachmentFileBytes: Long,
    val imageExtensions: Set<String>,
    val documentExtensions: Set<String>
)

@Immutable
data class Budget(
    val costUsd: Double = 0.0,
    val limitUsd: Double = 0.0,
    val remaining: Double = 0.0,
    val period: String = "",
    val resetsOn: String = "",
    val allowed: Boolean = true
)

@Immutable
data class SessionSummary(
    val id: String,
    val title: String? = null,
    val workspacePath: String? = null,
    val updatedAt: Long = 0,
    val contextTokens: Long = 0,
    val inputTokens: Long = 0,
    val outputTokens: Long = 0,
    val cachedTokens: Long = 0,
    val reasoningTokens: Long = 0,
    val running: Boolean = false
)

@Immutable
data class GithubAccount(
    val id: String,
    val login: String,
    val name: String = "",
    val avatarUrl: String = "",
    val email: String = "",
    val updatedAt: Long = 0
)

@Immutable
data class GithubRepo(
    val id: String,
    val fullName: String,
    val owner: String,
    val name: String,
    val description: String = "",
    val private: Boolean = false,
    val url: String,
    val updatedAt: String = "",
    val accountLogin: String
)

@Immutable
data class CloudProject(
    val id: String,
    val name: String,
    val workspace: String,
    val repoUrl: String,
    val repoDir: String = "",
    val accountLogin: String = "",
    val isPrivate: Boolean = false,
    val accountConnected: Boolean = true,
    val updatedAt: Long = 0
)

@Immutable
data class BootstrapData(
    val models: List<ModelInfo>,
    val limits: ClientLimits,
    val budget: Budget,
    val githubAccount: GithubAccount?,
    val projects: List<CloudProject>
)

enum class ToolIcon { File, Folder, Terminal, Search, Globe, Book, Cpu, ZapOff }

@Immutable
data class ToolDisplay(
    val label: String = "",
    val activeLabel: String = "",
    val filename: String? = null,
    val fullPath: String? = null,
    val lineRange: String? = null,
    val addedLines: Int? = null,
    val removedLines: Int? = null,
    val targetText: String? = null,
    val icon: ToolIcon = ToolIcon.File,
    val opensArtifact: Boolean = false,
    val connector: String? = null
)

@Immutable
data class FileEntry(val path: String, val name: String)

@Immutable
data class TreeEntry(val name: String, val path: String, val isDir: Boolean = false)

data class DirListing(val entries: List<TreeEntry> = emptyList(), val truncated: Boolean = false)

data class FileContent(val path: String = "", val content: String, val truncated: Boolean = false)

@Immutable
data class ConnectorAccount(val id: String, val toolkit: String, val status: String = "")

@Immutable
data class ConnectorDefinition(
    val id: String,
    val name: String,
    val description: String,
    val category: String,
    val iconUrl: String? = null,
    val toolCount: Int = 0
)

@Immutable
data class BlobRef(
    val blobId: String,
    val sha256: String,
    val mimeType: String,
    val sizeBytes: Long,
    val name: String,
    val width: Int? = null,
    val height: Int? = null
)

@Immutable
data class SessionPage(
    val items: List<SessionSummary>,
    val nextCursor: String? = null
)

@Immutable
data class GithubReposPage(
    val repos: List<GithubRepo>,
    val nextCursor: String? = null
)
