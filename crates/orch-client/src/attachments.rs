use std::collections::HashSet;

use orch_protocol::{
    ClientLimitsDto, MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_SOURCE_BYTES,
    MAX_ATTACHMENT_TOTAL_BYTES, basename_of_path, file_ext, resolve_file_mime,
};

use crate::models::{ClientAttachmentCandidate, ClientAttachmentValidation};

fn is_image_attachment(name: &str, mime: &str, limits: &ClientLimitsDto) -> bool {
    let ext = file_ext(name);
    let lower_mime = mime.to_ascii_lowercase();
    lower_mime.starts_with("image/")
        || (!ext.is_empty()
            && limits
                .image_extensions
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(&ext)))
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn validate_attachments(
    existing_paths: Vec<String>,
    existing_total_bytes: i64,
    candidates: Vec<ClientAttachmentCandidate>,
    limits: ClientLimitsDto,
    supports_vision: bool,
) -> ClientAttachmentValidation {
    let max_count = if limits.max_attachment_count > 0 {
        limits.max_attachment_count as usize
    } else {
        MAX_ATTACHMENT_COUNT
    };
    let max_file = if limits.max_attachment_file_bytes > 0 {
        limits.max_attachment_file_bytes
    } else {
        MAX_ATTACHMENT_SOURCE_BYTES as i64
    };
    let max_total = if limits.max_attachment_total_bytes > 0 {
        limits.max_attachment_total_bytes
    } else {
        MAX_ATTACHMENT_TOTAL_BYTES as i64
    };

    let mut seen: HashSet<String> = existing_paths.into_iter().collect();
    let mut current_count = seen.len();
    let mut accepted_ids = Vec::new();
    let mut rejected_ids = Vec::new();
    let mut errors = Vec::new();
    let mut total_bytes = existing_total_bytes.max(0);
    let mut vision_rejected = false;
    let mut size_rejected = false;
    let mut total_rejected = false;
    let mut count_rejected = false;

    for item in candidates {
        let key = if item.path.is_empty() {
            item.name.clone()
        } else {
            item.path.clone()
        };
        if seen.contains(&key) {
            rejected_ids.push(item.id);
            continue;
        }
        let mime =
            resolve_file_mime(&item.name, (!item.mime.is_empty()).then_some(item.mime.as_str()));
        if !supports_vision && is_image_attachment(&item.name, &mime, &limits) {
            vision_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        if item.size_bytes > max_file {
            size_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        if current_count >= max_count {
            count_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        let size = item.size_bytes.max(0);
        if total_bytes.saturating_add(size) > max_total {
            total_rejected = true;
            rejected_ids.push(item.id);
            continue;
        }
        seen.insert(key);
        current_count += 1;
        total_bytes = total_bytes.saturating_add(size);
        accepted_ids.push(item.id);
    }

    if vision_rejected {
        errors.push("The selected model does not support images.".to_string());
    }
    if count_rejected {
        errors.push(format!("Maximum {max_count} attachments allowed."));
    }
    if size_rejected {
        let max_mb = max_file / (1024 * 1024);
        errors.push(format!("Files must be smaller than {max_mb}MB."));
    }
    if total_rejected {
        let max_mb = max_total / (1024 * 1024);
        errors.push(format!("Total attachment size must stay under {max_mb}MB."));
    }

    ClientAttachmentValidation {
        accepted_ids,
        rejected_ids,
        error_message: (!errors.is_empty()).then(|| errors.join(" ")),
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn normalize_attachment_name(path: &str, display_name: Option<String>) -> String {
    match display_name.map(|s| s.trim().to_string()) {
        Some(name) if !name.is_empty() => name,
        _ => {
            let base = basename_of_path(path);
            if base.is_empty() {
                "file".to_string()
            } else {
                base
            }
        }
    }
}
