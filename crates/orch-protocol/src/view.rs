use crate::constants::{
    AUDIO_EXTENSIONS, BINARY_EXTENSIONS, IMAGE_VIEWER_EXTENSIONS, MARKDOWN_EXTENSIONS,
    PDF_EXTENSIONS, VIDEO_EXTENSIONS, is_text_extension,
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
