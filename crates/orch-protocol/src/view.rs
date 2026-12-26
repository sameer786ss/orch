use crate::constants::{
    AUDIO_EXTENSIONS, BINARY_EXTENSIONS, CLOUD_WORKSPACE_PREFIX, CLOUD_WORKSPACE_ROOT,
    IMAGE_VIEWER_EXTENSIONS, MARKDOWN_EXTENSIONS, PDF_EXTENSIONS, VIDEO_EXTENSIONS, code_mime_type,
    is_text_extension,
};
use crate::schemas::ViewerKind;

#[must_use]
pub fn basename_of_path(file_path: &str) -> String {
    let normalized = file_path.replace('\\', "/");
    let clean = normalized.trim_end_matches('/');
    match clean.rfind('/') {
        Some(idx) => clean[idx + 1..].to_string(),
        None => clean.to_string(),
    }
}

#[must_use]
pub fn file_ext(file_path: &str) -> String {
    let name = basename_of_path(file_path);
    match name.rfind('.') {
        Some(dot) if dot > 0 && dot < name.len() - 1 => name[dot + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

#[must_use]
pub fn classify_viewer_kind(file_path: &str, mime: Option<&str>, is_binary: bool) -> ViewerKind {
    let ext = file_ext(file_path);
    let ext_str = ext.as_str();
    let lower_mime = mime.unwrap_or_default().to_ascii_lowercase();

    if is_binary {
        if PDF_EXTENSIONS.contains(&ext_str) || lower_mime == "application/pdf" {
            return ViewerKind::Pdf;
        }
        if IMAGE_VIEWER_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("image/") {
            return ViewerKind::Image;
        }
        if VIDEO_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("video/") {
            return ViewerKind::Video;
        }
        if AUDIO_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("audio/") {
            return ViewerKind::Audio;
        }
        return ViewerKind::Binary;
    }

    if MARKDOWN_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("text/markdown") {
        return ViewerKind::Markdown;
    }
    if is_text_extension(ext_str) {
        return ViewerKind::Text;
    }
    if PDF_EXTENSIONS.contains(&ext_str) || lower_mime == "application/pdf" {
        return ViewerKind::Pdf;
    }
    if IMAGE_VIEWER_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("image/") {
        return ViewerKind::Image;
    }
    if VIDEO_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("video/") {
        return ViewerKind::Video;
    }
    if AUDIO_EXTENSIONS.contains(&ext_str) || lower_mime.starts_with("audio/") {
        return ViewerKind::Audio;
    }
    if BINARY_EXTENSIONS.contains(&ext_str) {
        return ViewerKind::Binary;
    }
    ViewerKind::Text
}

#[must_use]
pub fn normalize_workspace_path(workspace_root: Option<&str>, raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    if let Some(root) = workspace_root {
        let clean_root = format!("{}/", root.replace('\\', "/").trim_end_matches('/'));
        if let Some(stripped) = normalized.strip_prefix(&clean_root) {
            return stripped.to_string();
        }
    }
    normalized.trim_start_matches("./").to_string()
}

fn clean_normalized_path(raw: &str) -> String {
    let slash = raw.trim().replace('\\', "/");
    if slash.len() > 1 {
        slash.trim_end_matches('/').to_string()
    } else {
        slash
    }
}

#[must_use]
pub fn to_relative_workspace_path(file_path: &str, workspace_root: Option<&str>) -> String {
    let trimmed = file_path.trim();
    let without_scheme = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let clean = clean_normalized_path(without_scheme);
    let Some(root) = workspace_root.map(str::trim).filter(|s| !s.is_empty()) else {
        return clean;
    };
    let base = if root.starts_with(CLOUD_WORKSPACE_PREFIX) {
        CLOUD_WORKSPACE_ROOT.to_string()
    } else {
        clean_normalized_path(root)
    };
    if base.is_empty() {
        return clean;
    }
    if clean == base {
        return String::new();
    }
    let prefix = if base.ends_with('/') {
        base
    } else {
        format!("{base}/")
    };
    clean.strip_prefix(&prefix).unwrap_or(&clean).to_string()
}

#[must_use]
pub fn resolve_file_mime(file_path: &str, override_mime: Option<&str>) -> String {
    let ext = file_ext(file_path);
    if let Some(code_mime) = code_mime_type(&ext) {
        return code_mime.to_string();
    }
    if let Some(ov) = override_mime
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let normalized = ov.to_ascii_lowercase();
        if normalized != "application/octet-stream" && normalized != "binary/octet-stream" {
            return match normalized.as_str() {
                "image/jpg" => "image/jpeg".to_string(),
                _ => normalized,
            };
        }
    }
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp4" | "m4v" => "video/mp4",
        "mpeg" | "mpg" => "video/mpeg",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "opus" => "audio/opus",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        "wasm" => "application/wasm",
        _ if MARKDOWN_EXTENSIONS.contains(&ext.as_str()) => "text/markdown",
        _ if is_text_extension(&ext) => "text/plain",
        _ => "application/octet-stream",
    }
    .to_string()
}
